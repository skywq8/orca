import type { IpcMainInvokeEvent } from 'electron'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { IpcHandleListener, IpcHandleRegistrar } from '../ipc/lazy-ipc-handle-group'
import type { TriadDeliveryResolution } from '../../shared/triad-studio/triad-delivery-outcome'
import {
  TRIAD_GROUP_IPC_CHANNELS,
  TRIAD_GROUP_SCHEMA_VERSION,
  type TriadGroupRecord
} from '../../shared/triad-studio/triad-group-contract'
import { TriadUnauthorizedSenderError } from '../../shared/triad-studio/triad-ipc-guard'
import type { TriadRoleMap } from '../../shared/triad-studio/triad-types'
import type { TriadDagNodeExecution } from './triad-dag-engine'
import { registerTriadGroupIpcHandlers } from './triad-group-ipc'
import { createTriadGroupOrchestrator } from './triad-group-orchestrator'
import { createTriadGroupStore } from './triad-group-store'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only passed to mocked isTrustedSender; no event fields are accessed.
const EVENT = {} as IpcMainInvokeEvent
const ROLES: TriadRoleMap = {
  coordinator: { agent: 'claude', enabled: true },
  executor: { agent: 'codex', enabled: true },
  advisor: { agent: 'antigravity', enabled: true }
}
const QUEUED: TriadDeliveryResolution = {
  status: 'queued',
  source: 'structured-turn',
  retryable: false,
  neverResend: true,
  requiresManualAction: false
}

const tempDirs: string[] = []
afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function createTempFile(name = 'triad-groups.json'): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'triad-group-'))
  tempDirs.push(dir)
  return join(dir, name)
}

function makeGroup(id: string, overrides: Partial<TriadGroupRecord> = {}): TriadGroupRecord {
  return {
    version: TRIAD_GROUP_SCHEMA_VERSION,
    id,
    projectId: 'repo-1',
    title: `Group ${id}`,
    goal: `Deliver ${id}`,
    tier: 't1-duo',
    templateId: 't1-duo-flow',
    status: 'draft',
    runId: `run-${id}`,
    createdAt: 1_000,
    updatedAt: 1_000,
    ...overrides
  }
}

describe('createTriadGroupStore', () => {
  it('persists atomically, filters by projectId, skips corrupt rows, and deletes', async () => {
    const file = await createTempFile()
    const store = createTriadGroupStore(file)
    await store.saveGroup(makeGroup('g1', { projectId: 'repo-a', updatedAt: 10 }))
    await store.saveGroup(makeGroup('g2', { projectId: 'repo-b', updatedAt: 20 }))
    const onlyA = await store.loadGroups('repo-a')
    expect(onlyA.ok).toBe(true)
    expect(onlyA.groups.map((g) => g.id)).toEqual(['g1'])

    await writeFile(file, JSON.stringify([makeGroup('g1'), { bad: true }]), 'utf8')
    const mixed = await store.loadGroups()
    expect(mixed.ok).toBe(true)
    expect(mixed.groups).toHaveLength(1)
    expect(mixed.warnings.length).toBeGreaterThan(0)

    const del = await store.deleteGroup('g1')
    expect(del.ok).toBe(true)
    expect((await store.loadGroups()).groups).toEqual([])
  })
})

describe('createTriadGroupOrchestrator', () => {
  it('provisions isolated worktrees, enforces git concurrency cap, and audits secrets/scope', async () => {
    const store = createTriadGroupStore(await createTempFile())
    await store.saveGroup(makeGroup('g1', { allowedPaths: ['src/auth/**'] }))
    await store.saveGroup(makeGroup('g2'))
    await store.saveGroup(makeGroup('g3'))
    const executions: TriadDagNodeExecution[] = []
    let wtSeq = 0
    const provisionWorktree = vi.fn(async ({ groupId }: { groupId: string }) => {
      wtSeq += 1
      return {
        ok: true as const,
        value: { worktreeId: `wt-${wtSeq}`, branch: `triad/grp-${groupId}` }
      }
    })
    const orchestrator = createTriadGroupOrchestrator({
      store,
      isFolderProject: async () => false,
      provisionWorktree,
      resolveWorktreePath: async (id) => `/repo/${id}`,
      readGitStatus: async () => ({
        entries: [
          { path: 'src/auth/login.ts', status: 'modified', staged: false, area: 'unstaged' },
          { path: '.env.local', status: 'untracked', staged: false, area: 'untracked' },
          { path: 'src/billing/pay.ts', status: 'modified', staged: false, area: 'unstaged' }
        ]
      }),
      getRoles: async () => ROLES,
      runDagNode: async (exec) => {
        executions.push(exec)
        return QUEUED
      }
    })

    const r1 = await orchestrator.startGroup({ groupId: 'g1', concurrencyCap: 2 })
    const r2 = await orchestrator.startGroup({ groupId: 'g2', concurrencyCap: 2 })
    const r3 = await orchestrator.startGroup({ groupId: 'g3', concurrencyCap: 2 })
    expect(r1.ok).toBe(true)
    expect(r2.ok).toBe(true)
    expect(r3).toMatchObject({ ok: false, code: 'concurrency_limit_reached' })
    expect(provisionWorktree).toHaveBeenCalledTimes(2)
    expect(executions.map((e) => e.pinnedWorktreeId)).toEqual(['wt-1', 'wt-2'])

    const audit = await orchestrator.auditGroupScope('g1')
    expect(audit.ok).toBe(true)
    if (audit.ok) {
      expect(audit.value.ok).toBe(false)
      expect(audit.value.blockedSecrets).toEqual(['.env.local'])
      expect(audit.value.outOfScope).toEqual(['src/billing/pay.ts'])
      expect(audit.value.inScope).toEqual(['src/auth/login.ts'])
    }
  })

  it('locks folder workspaces strictly to 1 concurrent group with folder:<id> pin', async () => {
    const store = createTriadGroupStore(await createTempFile())
    await store.saveGroup(makeGroup('f1', { projectId: 'folder-9' }))
    await store.saveGroup(makeGroup('f2', { projectId: 'folder-9' }))
    const provisionWorktree = vi.fn(async () => ({
      ok: true as const,
      value: { worktreeId: 'should-not-run' }
    }))
    const seenPins: (string | undefined)[] = []
    const orchestrator = createTriadGroupOrchestrator({
      store,
      isFolderProject: async () => true,
      provisionWorktree,
      resolveWorktreePath: async () => null,
      readGitStatus: async () => ({ entries: [] }),
      getRoles: async () => ROLES,
      runDagNode: async (exec) => {
        seenPins.push(exec.pinnedWorktreeId)
        return QUEUED
      }
    })
    const first = await orchestrator.startGroup({ groupId: 'f1', concurrencyCap: 6 })
    const second = await orchestrator.startGroup({ groupId: 'f2', concurrencyCap: 6 })
    expect(first.ok).toBe(true)
    expect(second).toMatchObject({ ok: false, code: 'concurrency_limit_reached' })
    expect(provisionWorktree).not.toHaveBeenCalled()
    expect(seenPins).toEqual(['folder:folder-9'])
  })
})

describe('registerTriadGroupIpcHandlers', () => {
  it('enforces trusted sender and rejects malformed payloads', async () => {
    const store = createTriadGroupStore(await createTempFile())
    const orchestrator = createTriadGroupOrchestrator({
      store,
      isFolderProject: async () => false,
      provisionWorktree: async () => ({ ok: true, value: { worktreeId: 'wt-1' } }),
      resolveWorktreePath: async () => null,
      readGitStatus: async () => ({ entries: [] }),
      getRoles: async () => ROLES,
      runDagNode: async () => QUEUED
    })
    const handlers = new Map<string, IpcHandleListener>()
    const ipc: IpcHandleRegistrar = { handle: (ch, fn) => void handlers.set(ch, fn) }
    let trusted = false
    registerTriadGroupIpcHandlers(ipc, { store, orchestrator, isTrustedSender: () => trusted })

    const startHandler = handlers.get(TRIAD_GROUP_IPC_CHANNELS.startGroup)
    expect(startHandler).toBeDefined()
    await expect(startHandler?.(EVENT, { groupId: 'g1' })).rejects.toThrow(
      TriadUnauthorizedSenderError
    )
    trusted = true
    expect(await startHandler?.(EVENT, { groupId: '  ' })).toMatchObject({
      ok: false,
      code: 'invalid_payload'
    })
  })
})
