import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { TRIAD_IPC_HANDLE_CHANNELS } from '../../shared/triad-studio/triad-channels'
import { createDefaultTriadConfig } from '../../shared/triad-studio/triad-config-codec'
import { TriadUnauthorizedSenderError } from '../../shared/triad-studio/triad-ipc-guard'
import type { TriadEventFrame, TriadPersistedConfig } from '../../shared/triad-studio/triad-types'
import { runtimeRepoSelectorText } from '../runtime/workspaces/catalog/runtime-repo-selector'
import { createTriadConfigStore } from './triad-config-store'
import { registerTriadIpcHandlers } from './triad-ipc-handlers'
import { createTriadOrchestrationFacade } from './triad-orchestration-facade'
import {
  createTriadRuntimeAdapter,
  rollbackTriadProvisionedCompetitors,
  type TriadOrchestrationAdapter,
  type TriadRuntimeSurface
} from './triad-runtime-adapter'

const tempDirs: string[] = []
async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'triad-facade-test-'))
  tempDirs.push(dir)
  return dir
}
afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      await rm(dir, { recursive: true, force: true })
    }
  }
})

function makeConfigWithRoles(agents: string[]): TriadPersistedConfig {
  const base = createDefaultTriadConfig()
  return {
    ...base,
    confirmedByUser: true,
    roles: {
      coordinator: { agent: agents[0] ?? '', enabled: Boolean(agents[0]) },
      executor: { agent: agents[1] ?? '', enabled: Boolean(agents[1]) },
      advisor: { agent: agents[2] ?? '', enabled: Boolean(agents[2]) }
    }
  }
}

function makeFakeAdapter(overrides: Partial<TriadOrchestrationAdapter> = {}) {
  let seq = 0
  const calls: { removed: string[]; stopped: string[]; opened: string[] } = {
    removed: [],
    stopped: [],
    opened: []
  }
  const adapter: TriadOrchestrationAdapter = {
    provisionWorktree: async (input) => {
      seq += 1
      return {
        ok: true,
        value: {
          competitorId: input.competitorId,
          worktreeId: `wt-${seq}`,
          sessionId: `sess-${seq}`
        }
      }
    },
    removeWorktree: async (id) => {
      calls.removed.push(id)
      return { ok: true }
    },
    stopSession: async (id) => {
      calls.stopped.push(id)
      return { ok: true }
    },
    openInOrca: async (id) => {
      calls.opened.push(id)
      return { ok: true }
    },
    detectAgents: async () => ['antigravity', 'claude', 'codex'],
    now: () => 1000,
    ...overrides
  }
  return { adapter, calls }
}

function makeRecordingRuntime(calls: string[]): TriadRuntimeSurface {
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: structural fake only inspects worktree id/branch.
    createManagedWorktree: (async (args) => {
      calls.push(`create:${runtimeRepoSelectorText(args.repoSelector)}:${String(args.wslUserAct)}`)
      return { worktree: { id: 'wt-9', branch: 'feat/triad' } }
    }) as TriadRuntimeSurface['createManagedWorktree'],
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: structural fake records removal selector.
    removeManagedWorktree: (async (selector) => {
      calls.push(`remove:${selector}`)
      return { ok: true }
    }) as TriadRuntimeSurface['removeManagedWorktree'],
    activateManagedWorktree: async (selector) => {
      calls.push(`activate:${selector}`)
      return {
        repoId: 'p1',
        worktreeId: 'wt-9',
        activated: true,
        sleepingAgentWake: 'not-applicable' as const
      }
    }
  }
}

describe('createTriadConfigStore', () => {
  it('returns default config when missing, round-trips saves, and serializes concurrent writes', async () => {
    const dir = await makeTempDir()
    const filePath = join(dir, 'nested', 'triad-studio-config.json')
    const store = createTriadConfigStore(filePath)
    const missing = await store.load()
    expect(missing.ok).toBe(true)
    expect(missing.warnings).toEqual([])
    expect(missing.config.version).toBe(1)

    const a = makeConfigWithRoles(['antigravity', 'claude', 'codex'])
    const b = { ...makeConfigWithRoles(['claude', 'codex', 'dsh']), flowMode: 'full-auto' as const }
    await Promise.all([store.save(a), store.save(b)])
    const files = await readdir(join(dir, 'nested'))
    expect(files.filter((f) => f.endsWith('.tmp'))).toEqual([])
    const reloaded = await store.load()
    expect(reloaded.ok).toBe(true)
    expect(reloaded.config.flowMode).toBe('full-auto')
    expect(reloaded.config.roles.coordinator.agent).toBe('claude')

    const invalid: TriadPersistedConfig = JSON.parse(JSON.stringify({ ...a, version: 99 }))
    await expect(store.save(invalid)).rejects.toThrow(/Invalid Triad persisted config/)
    const afterInvalid = JSON.parse(await readFile(filePath, 'utf8'))
    expect(afterInvalid.version).toBe(1)
  })
})

describe('createTriadOrchestrationFacade', () => {
  it('rejects empty projectId/prompt on startPipeline and broadcasts run-upserted', async () => {
    const dir = await makeTempDir()
    const events: TriadEventFrame[] = []
    const { adapter } = makeFakeAdapter()
    const facade = createTriadOrchestrationFacade({
      configStore: createTriadConfigStore(join(dir, 'config.json')),
      adapter,
      emitEvent: (frame) => events.push(frame)
    })
    await facade.saveConfig(makeConfigWithRoles(['antigravity', 'claude', 'codex']))
    const badProj = await facade.startPipeline({
      projectId: '  ',
      workspaceKind: 'git',
      prompt: 'hi'
    })
    expect(badProj).toEqual(expect.objectContaining({ ok: false, code: 'empty_project_id' }))
    const badPrompt = await facade.startPipeline({
      projectId: 'p1',
      workspaceKind: 'git',
      prompt: ' '
    })
    expect(badPrompt).toEqual(expect.objectContaining({ ok: false, code: 'empty_prompt' }))
    const created = await facade.startPipeline({
      projectId: ' p1 ',
      workspaceKind: 'git',
      prompt: ' ship '
    })
    expect(created.ok).toBe(true)
    expect(events.at(-1)?.kind).toBe('run-upserted')
    expect(events.at(-1)?.seq).toBe(2)
  })

  it('provisions arena worktrees serially, trims IDs, and rolls back on failure', async () => {
    const dir = await makeTempDir()
    let active = 0
    let peak = 0
    let step = 0
    const { adapter, calls } = makeFakeAdapter({
      provisionWorktree: async (input) => {
        step += 1
        active += 1
        peak = Math.max(peak, active)
        await Promise.resolve()
        active -= 1
        if (step === 2) {
          throw new Error('boom')
        }
        return {
          ok: true,
          value: { competitorId: ` ${input.competitorId} `, worktreeId: ' wt-first ' }
        }
      }
    })
    const facade = createTriadOrchestrationFacade({
      configStore: createTriadConfigStore(join(dir, 'config.json')),
      adapter,
      emitEvent: () => {}
    })
    const failed = await facade.startArena({
      projectId: 'p1',
      workspaceKind: 'git',
      prompt: 'race',
      competitors: [{ agent: 'antigravity' }, { agent: 'claude' }]
    })
    expect(failed).toEqual(
      expect.objectContaining({ ok: false, code: 'worktree_provision_failed' })
    )
    expect(peak).toBe(1)
    expect(calls.removed).toEqual(['wt-first'])
  })

  it('stops running losers before completing winner, blocks re-picking, and guards cleanup', async () => {
    const dir = await makeTempDir()
    const { adapter, calls } = makeFakeAdapter()
    const facade = createTriadOrchestrationFacade({
      configStore: createTriadConfigStore(join(dir, 'config.json')),
      adapter,
      emitEvent: () => {}
    })
    const started = await facade.startArena({
      projectId: 'p1',
      workspaceKind: 'git',
      prompt: 'race',
      competitors: [{ agent: 'antigravity' }, { agent: 'claude' }]
    })
    if (!started.ok || !started.value.competitors) {
      throw new Error('expected arena run')
    }
    expect(started.value.competitors.map((c) => c.sessionId)).toEqual(['sess-1', 'sess-2'])
    const [winner, loser] = started.value.competitors
    const badCleanup = await facade.cleanupArenaWorktrees({
      runId: started.value.id,
      worktreeIds: [loser.worktreeId],
      confirmedBySecurityDialog: true
    })
    expect(badCleanup).toEqual(expect.objectContaining({ ok: false, code: 'winner_not_selected' }))
    const picked = await facade.selectArenaWinner({
      runId: started.value.id,
      competitorId: winner.id
    })
    expect(picked.ok).toBe(true)
    expect(calls.stopped).toEqual([loser.sessionId])
    const repick = await facade.selectArenaWinner({
      runId: started.value.id,
      competitorId: loser.id
    })
    expect(repick).toEqual(expect.objectContaining({ ok: false, code: 'run_already_completed' }))
    const spoofed = await facade.cleanupArenaWorktrees({
      runId: started.value.id,
      worktreeIds: ['foreign-wt'],
      confirmedBySecurityDialog: true
    })
    expect(spoofed).toEqual(expect.objectContaining({ ok: false, code: 'worktree_not_in_run' }))
    expect(calls.removed).toEqual([])
    const cleaned = await facade.cleanupArenaWorktrees({
      runId: started.value.id,
      worktreeIds: [` ${loser.worktreeId} `],
      confirmedBySecurityDialog: true
    })
    expect(cleaned).toEqual({ ok: true, removedWorktreeIds: [loser.worktreeId] })
    expect(calls.removed).toEqual([loser.worktreeId])
  })

  it('reports config load failures and refuses to overwrite the damaged file', async () => {
    const dir = await makeTempDir()
    const configPath = join(dir, 'config.json')
    await writeFile(configPath, '{ not valid triad json', 'utf8')
    const before = await readFile(configPath)
    const events: TriadEventFrame[] = []
    const { adapter } = makeFakeAdapter()
    const facade = createTriadOrchestrationFacade({
      configStore: createTriadConfigStore(configPath),
      adapter,
      emitEvent: (frame) => events.push(frame)
    })

    const snapshot = await facade.getSnapshot()
    expect(snapshot.configDiagnostics.loadFailed).toBe(true)
    expect(snapshot.configDiagnostics.warnings.length).toBeGreaterThan(0)

    const saved = await facade.saveConfig(makeConfigWithRoles(['antigravity', 'claude', 'codex']))
    expect(saved).toEqual(expect.objectContaining({ ok: false, code: 'config_load_failed' }))
    const after = await readFile(configPath)
    expect(after.equals(before)).toBe(true)
    expect(events.filter((event) => event.kind === 'config-updated')).toEqual([])
  })

  it('reports partially removed worktrees and records them when cleanup fails halfway', async () => {
    const dir = await makeTempDir()
    const events: TriadEventFrame[] = []
    const removed: string[] = []
    const { adapter } = makeFakeAdapter({
      removeWorktree: async (worktreeId) => {
        removed.push(worktreeId)
        if (removed.length === 2) {
          return { ok: false, code: 'worktree_remove_failed', message: 'disk error' }
        }
        return { ok: true }
      }
    })
    const facade = createTriadOrchestrationFacade({
      configStore: createTriadConfigStore(join(dir, 'config.json')),
      adapter,
      emitEvent: (frame) => events.push(frame)
    })
    const started = await facade.startArena({
      projectId: 'p1',
      workspaceKind: 'git',
      prompt: 'race',
      competitors: [{ agent: 'antigravity' }, { agent: 'claude' }, { agent: 'codex' }]
    })
    if (!started.ok || !started.value.competitors) {
      throw new Error('expected arena run')
    }
    const runId = started.value.id
    const [winner, firstLoser, secondLoser] = started.value.competitors
    const picked = await facade.selectArenaWinner({ runId, competitorId: winner.id })
    expect(picked.ok).toBe(true)
    const beforeCleanup = (await facade.getSnapshot()).runs.find((r) => r.id === runId)
    expect(beforeCleanup?.competitors?.map((c) => c.cleanupEligible)).toEqual([false, true, true])
    const eventsBefore = events.length

    const partial = await facade.cleanupArenaWorktrees({
      runId,
      worktreeIds: [firstLoser.worktreeId, secondLoser.worktreeId],
      confirmedBySecurityDialog: true
    })
    expect(partial).toEqual({
      ok: false,
      code: 'worktree_remove_failed',
      message: 'disk error',
      removedWorktreeIds: [firstLoser.worktreeId]
    })
    expect(removed).toEqual([firstLoser.worktreeId, secondLoser.worktreeId])
    const afterFailure = (await facade.getSnapshot()).runs.find((r) => r.id === runId)
    expect(afterFailure?.competitors?.map((c) => c.cleanupEligible)).toEqual([false, false, true])
    expect(afterFailure?.updatedAt).toBe(1000)
    expect(events.length).toBe(eventsBefore + 1)
    const lastEvent = events.at(-1)
    expect(lastEvent?.kind).toBe('run-upserted')
    if (lastEvent?.kind !== 'run-upserted') {
      throw new Error('expected run-upserted event')
    }
    expect(lastEvent.run.competitors?.map((c) => c.cleanupEligible)).toEqual([false, false, true])

    const retried = await facade.cleanupArenaWorktrees({
      runId,
      worktreeIds: [secondLoser.worktreeId],
      confirmedBySecurityDialog: true
    })
    expect(retried).toEqual({ ok: true, removedWorktreeIds: [secondLoser.worktreeId] })
    const afterRetry = (await facade.getSnapshot()).runs.find((r) => r.id === runId)
    expect(afterRetry?.competitors?.map((c) => c.cleanupEligible)).toEqual([false, false, false])
  })

  it('keeps a run live when cancellation cannot stop every session', async () => {
    const dir = await makeTempDir()
    const events: TriadEventFrame[] = []
    const stopped: string[] = []
    let stopFails = true
    const { adapter } = makeFakeAdapter({
      stopSession: async (sessionId) => {
        stopped.push(sessionId)
        return stopFails
          ? { ok: false, code: 'session_stop_failed', message: 'nope' }
          : { ok: true }
      }
    })
    const facade = createTriadOrchestrationFacade({
      configStore: createTriadConfigStore(join(dir, 'config.json')),
      adapter,
      emitEvent: (frame) => events.push(frame)
    })
    const started = await facade.startArena({
      projectId: 'p1',
      workspaceKind: 'git',
      prompt: 'race',
      competitors: [{ agent: 'antigravity' }, { agent: 'claude' }]
    })
    if (!started.ok) {
      throw new Error('expected arena run')
    }
    const runId = started.value.id
    const eventsBefore = events.length

    const failed = await facade.cancelRun(runId)
    expect(failed).toEqual({ ok: false, code: 'session_stop_failed', message: 'nope' })
    const afterFailure = (await facade.getSnapshot()).runs.find((r) => r.id === runId)
    expect(afterFailure?.status).toBe('running')
    expect(events.length).toBe(eventsBefore)
    expect(stopped).toEqual(['sess-1'])

    stopFails = false
    const cancelled = await facade.cancelRun(runId)
    expect(cancelled.ok).toBe(true)
    if (!cancelled.ok) {
      throw new Error('expected cancellation to commit')
    }
    expect(cancelled.value.status).toBe('cancelled')
    expect((await facade.getSnapshot()).runs.find((r) => r.id === runId)?.status).toBe('cancelled')
    expect(events.length).toBe(eventsBefore + 1)
    expect(events.at(-1)?.kind).toBe('run-upserted')
    expect(stopped).toEqual(['sess-1', 'sess-1', 'sess-2'])
  })

  it('never invents a session id when provisioning returns none', async () => {
    const dir = await makeTempDir()
    const { adapter } = makeFakeAdapter({
      provisionWorktree: async (input) => ({
        ok: true,
        value: { competitorId: input.competitorId, worktreeId: `wt-${input.slot}` }
      })
    })
    const facade = createTriadOrchestrationFacade({
      configStore: createTriadConfigStore(join(dir, 'config.json')),
      adapter,
      emitEvent: () => {}
    })
    const started = await facade.startArena({
      projectId: 'p1',
      workspaceKind: 'git',
      prompt: 'race',
      competitors: [{ agent: 'antigravity' }, { agent: 'claude' }]
    })
    if (!started.ok || !started.value.competitors) {
      throw new Error('expected arena run')
    }
    for (const competitor of started.value.competitors) {
      expect(competitor.sessionId).toBeUndefined()
    }
  })

  it('stops session ids in reverse order and removes their worktrees when a later slot fails', async () => {
    const dir = await makeTempDir()
    const timeline: string[] = []
    const { adapter } = makeFakeAdapter({
      provisionWorktree: async (input) => {
        timeline.push(`provision:${String(input.slot)}`)
        if (input.slot === 2) {
          throw new Error('slot two failed')
        }
        return {
          ok: true,
          value: { competitorId: input.competitorId, worktreeId: 'wt-1', sessionId: 'sess-1' }
        }
      },
      stopSession: async (sessionId) => {
        timeline.push(`stop:${sessionId}`)
        return { ok: true }
      },
      removeWorktree: async (worktreeId) => {
        timeline.push(`remove:${worktreeId}`)
        return { ok: true }
      }
    })
    const facade = createTriadOrchestrationFacade({
      configStore: createTriadConfigStore(join(dir, 'config.json')),
      adapter,
      emitEvent: () => {}
    })
    const failed = await facade.startArena({
      projectId: 'p1',
      workspaceKind: 'git',
      prompt: 'race',
      competitors: [{ agent: 'antigravity' }, { agent: 'claude' }]
    })
    expect(failed).toEqual(
      expect.objectContaining({ ok: false, code: 'worktree_provision_failed' })
    )
    expect(timeline).toEqual(['provision:1', 'provision:2', 'stop:sess-1', 'remove:wt-1'])
    expect((await facade.getSnapshot()).runs).toEqual([])
  })

  it('releases duplicated worktrees and every attached session in reverse order', async () => {
    const dir = await makeTempDir()
    const timeline: string[] = []
    const { adapter } = makeFakeAdapter({
      provisionWorktree: async (input) => ({
        ok: true,
        value: {
          competitorId: input.competitorId,
          worktreeId: 'wt-1',
          sessionId: `sess-${String(input.slot)}`
        }
      }),
      stopSession: async (sessionId) => {
        timeline.push(`stop:${sessionId}`)
        return { ok: true }
      },
      removeWorktree: async (worktreeId) => {
        timeline.push(`remove:${worktreeId}`)
        return { ok: true }
      }
    })
    const facade = createTriadOrchestrationFacade({
      configStore: createTriadConfigStore(join(dir, 'config.json')),
      adapter,
      emitEvent: () => {}
    })
    const failed = await facade.startArena({
      projectId: 'p1',
      workspaceKind: 'git',
      prompt: 'race',
      competitors: [{ agent: 'antigravity' }, { agent: 'claude' }]
    })
    expect(failed).toEqual(expect.objectContaining({ ok: false, code: 'duplicate_worktree_slot' }))
    expect(timeline).toEqual(['stop:sess-2', 'stop:sess-1', 'remove:wt-1'])
    expect((await facade.getSnapshot()).runs).toEqual([])
  })

  it('reloads a damaged config in the same facade after the file is repaired', async () => {
    const dir = await makeTempDir()
    const configPath = join(dir, 'config.json')
    const damaged = '{ not valid triad json'
    await writeFile(configPath, damaged, 'utf8')
    const events: TriadEventFrame[] = []
    const { adapter } = makeFakeAdapter()
    const facade = createTriadOrchestrationFacade({
      configStore: createTriadConfigStore(configPath),
      adapter,
      emitEvent: (frame) => events.push(frame)
    })
    const valid = makeConfigWithRoles(['antigravity', 'claude', 'codex'])
    const broken = await facade.getSnapshot()
    expect(broken.configDiagnostics.loadFailed).toBe(true)
    expect(broken.configDiagnostics.warnings.length).toBeGreaterThan(0)
    const refused = await facade.saveConfig(valid)
    expect(refused).toEqual(expect.objectContaining({ ok: false, code: 'config_load_failed' }))
    expect(await readFile(configPath, 'utf8')).toBe(damaged)
    expect(events.filter((event) => event.kind === 'config-updated')).toEqual([])

    await writeFile(configPath, JSON.stringify(valid, null, 2), 'utf8')
    const recovered = await facade.getSnapshot()
    expect(recovered.configDiagnostics).toEqual({ loadFailed: false, warnings: [] })
    const saved = await facade.saveConfig(valid)
    expect(saved.ok).toBe(true)
    const updated = events.find((event) => event.kind === 'config-updated')
    if (!updated || updated.kind !== 'config-updated') {
      throw new Error('expected config-updated event')
    }
    expect(updated.configDiagnostics).toEqual({ loadFailed: false, warnings: [] })
    const after = await facade.getSnapshot()
    expect(after.configDiagnostics).toEqual({ loadFailed: false, warnings: [] })
  })

  it('shares one in-flight config load across concurrent snapshots', async () => {
    const dir = await makeTempDir()
    const store = createTriadConfigStore(join(dir, 'config.json'))
    let loads = 0
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const facade = createTriadOrchestrationFacade({
      configStore: {
        load: async () => {
          loads += 1
          await gate
          return store.load()
        },
        save: store.save
      },
      adapter: makeFakeAdapter().adapter,
      emitEvent: () => {}
    })
    const first = facade.getSnapshot()
    const second = facade.getSnapshot()
    expect(loads).toBe(1)
    release?.()
    const [a, b] = await Promise.all([first, second])
    expect(loads).toBe(1)
    expect(a.config.version).toBe(1)
    expect(b.configDiagnostics).toEqual({ loadFailed: false, warnings: [] })
  })

  it('rejects an overlapping cleanup for the same run and releases the lock', async () => {
    const dir = await makeTempDir()
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const { adapter } = makeFakeAdapter({
      removeWorktree: async () => {
        await gate
        return { ok: true }
      }
    })
    const facade = createTriadOrchestrationFacade({
      configStore: createTriadConfigStore(join(dir, 'config.json')),
      adapter,
      emitEvent: () => {}
    })
    const started = await facade.startArena({
      projectId: 'p1',
      workspaceKind: 'git',
      prompt: 'race',
      competitors: [{ agent: 'antigravity' }, { agent: 'claude' }]
    })
    if (!started.ok || !started.value.competitors) {
      throw new Error('expected arena run')
    }
    const [winner, loser] = started.value.competitors
    const runId = started.value.id
    await facade.selectArenaWinner({ runId, competitorId: winner.id })
    const input = {
      runId,
      worktreeIds: [loser.worktreeId],
      confirmedBySecurityDialog: true
    }
    const first = facade.cleanupArenaWorktrees(input)
    const overlapping = await facade.cleanupArenaWorktrees(input)
    expect(overlapping).toEqual({
      ok: false,
      code: 'cleanup_already_running',
      message: `Worktree cleanup is already running for run ${runId}.`
    })
    release?.()
    expect(await first).toEqual({ ok: true, removedWorktreeIds: [loser.worktreeId] })
    const after = (await facade.getSnapshot()).runs.find((r) => r.id === runId)
    expect(after?.competitors?.map((c) => c.cleanupEligible)).toEqual([false, false])
  })

  it('recovers after a damaged config file is deleted and keeps save warnings', async () => {
    const dir = await makeTempDir()
    const configPath = join(dir, 'config.json')
    await writeFile(configPath, '{ not valid triad json', 'utf8')
    const events: TriadEventFrame[] = []
    const facade = createTriadOrchestrationFacade({
      configStore: createTriadConfigStore(configPath),
      adapter: makeFakeAdapter().adapter,
      emitEvent: (frame) => events.push(frame)
    })
    expect((await facade.getSnapshot()).configDiagnostics.loadFailed).toBe(true)
    await rm(configPath)
    const recovered = await facade.getSnapshot()
    expect(recovered.configDiagnostics).toEqual({ loadFailed: false, warnings: [] })
    const overLimit = { ...makeConfigWithRoles(['claude', 'codex', 'dsh']), arenaMaxConcurrency: 7 }
    const saved = await facade.saveConfig(overLimit)
    if (!saved.ok) {
      throw new Error('expected save success')
    }
    expect(saved.value.arenaMaxConcurrency).toBe(3)
    expect((await facade.getSnapshot()).configDiagnostics).toEqual({
      loadFailed: false,
      warnings: ['arenaMaxConcurrency 7 clamped to maximum 3']
    })
    const updated = events.at(-1)
    if (updated?.kind !== 'config-updated') {
      throw new Error('expected config-updated event')
    }
    expect(updated.configDiagnostics).toEqual({
      loadFailed: false,
      warnings: ['arenaMaxConcurrency 7 clamped to maximum 3']
    })
  })
})

describe('createTriadRuntimeAdapter', () => {
  it('delegates to real runtime surface and reports runtime_unavailable when null', async () => {
    const calls: string[] = []
    const offline = createTriadRuntimeAdapter({
      getRuntime: () => null,
      getSessionHost: () => null,
      listInstalledAgents: async () => ['claude']
    })
    expect(
      await offline.provisionWorktree({
        projectId: 'p1',
        name: 'n',
        competitorId: 'c1',
        slot: 1,
        agent: 'claude'
      })
    ).toEqual(expect.objectContaining({ ok: false, code: 'runtime_unavailable' }))

    const fakeRuntime = makeRecordingRuntime(calls)
    const online = createTriadRuntimeAdapter({
      getRuntime: () => fakeRuntime,
      getSessionHost: () => ({
        close: async (sid, reason) => {
          calls.push(`close:${sid}:${reason}`)
        }
      }),
      listInstalledAgents: async () => ({ agents: ['antigravity', 'claude'] })
    })
    const prov = await online.provisionWorktree({
      projectId: 'p1',
      name: 'n',
      competitorId: 'c1',
      slot: 1,
      agent: 'claude'
    })
    expect(prov).toEqual({
      ok: true,
      value: { competitorId: 'c1', worktreeId: 'wt-9', branch: 'feat/triad' }
    })
    expect(await online.stopSession('s-1')).toEqual({ ok: true })
    expect(await online.openInOrca('wt-9')).toEqual({ ok: true })
    expect(await online.removeWorktree('wt-9')).toEqual({ ok: true })
    expect(await online.detectAgents()).toEqual(['antigravity', 'claude'])
    expect(calls).toEqual([
      'create:id:p1:true',
      'close:s-1:user-close',
      'activate:id:wt-9',
      'remove:id:wt-9'
    ])
  })

  it('reports worktree provisioning failures without touching any structured session', async () => {
    const calls: string[] = []
    const fakeRuntime = makeRecordingRuntime(calls)
    const failedCreate = createTriadRuntimeAdapter({
      getRuntime: () => ({
        ...fakeRuntime,
        createManagedWorktree: async () => {
          throw new Error('worktree explode')
        }
      }),
      getSessionHost: () => null,
      listInstalledAgents: async () => ({ agents: ['claude'] })
    })
    expect(
      await failedCreate.provisionWorktree({
        projectId: 'p1',
        name: 'n',
        competitorId: 'c1',
        slot: 1,
        agent: 'claude'
      })
    ).toEqual({ ok: false, code: 'worktree_provision_failed', message: 'worktree explode' })
    expect(calls).toEqual([])
  })

  it('fails closed when the structured session host is unavailable', async () => {
    const adapter = createTriadRuntimeAdapter({
      getRuntime: () => makeRecordingRuntime([]),
      getSessionHost: () => null,
      listInstalledAgents: async () => []
    })
    expect(await adapter.stopSession('s-1')).toEqual({
      ok: false,
      code: 'runtime_unavailable',
      message: 'Orca runtime is not ready.'
    })
  })
})

describe('rollbackTriadProvisionedCompetitors', () => {
  it('returns structured errors in stop-then-deduplicated-remove order when rollback fails', async () => {
    const timeline: string[] = []
    const { adapter } = makeFakeAdapter({
      stopSession: async (sessionId) => {
        timeline.push(`stop:${sessionId}`)
        if (sessionId === 'sess-2') {
          return { ok: false, code: 'session_stop_failed', message: 'stop denied' }
        }
        throw new Error('stop boom')
      },
      removeWorktree: async (worktreeId) => {
        timeline.push(`remove:${worktreeId}`)
        if (worktreeId === 'wt-1') {
          return { ok: false, code: 'worktree_remove_failed', message: 'remove denied' }
        }
        throw new Error('remove boom')
      }
    })
    const report = await rollbackTriadProvisionedCompetitors(adapter, [
      { worktreeId: 'wt-1', sessionId: 'sess-1' },
      { worktreeId: 'wt-2', sessionId: 'sess-2' },
      { worktreeId: 'wt-1', sessionId: 'sess-2' }
    ])
    expect(report).toEqual({
      ok: false,
      errors: [
        { stage: 'stop', target: 'sess-2', code: 'session_stop_failed', message: 'stop denied' },
        { stage: 'stop', target: 'sess-1', code: 'session_stop_failed', message: 'stop boom' },
        {
          stage: 'remove',
          target: 'wt-1',
          code: 'worktree_remove_failed',
          message: 'remove denied'
        },
        { stage: 'remove', target: 'wt-2', code: 'worktree_remove_failed', message: 'remove boom' }
      ]
    })
    expect(timeline).toEqual(['stop:sess-2', 'stop:sess-1', 'remove:wt-1', 'remove:wt-2'])
  })
})

describe('registerTriadIpcHandlers', () => {
  it('registers all 10 channels, rejects untrusted senders on every channel, and allows trusted reads', async () => {
    const dir = await makeTempDir()
    const { adapter } = makeFakeAdapter()
    const facade = createTriadOrchestrationFacade({
      configStore: createTriadConfigStore(join(dir, 'config.json')),
      adapter,
      emitEvent: () => {}
    })
    const handlers = new Map<string, (event: unknown, payload: unknown) => Promise<unknown>>()
    let trusted = false
    registerTriadIpcHandlers(
      {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub captures handle callbacks.
        handle: ((channel: string, fn: (event: unknown, payload: unknown) => Promise<unknown>) => {
          handlers.set(channel, fn)
        }) as Parameters<typeof registerTriadIpcHandlers>[0]['handle']
      },
      { facade, isTrustedSender: () => trusted }
    )
    expect(handlers.size).toBe(TRIAD_IPC_HANDLE_CHANNELS.length)
    expect(handlers.size).toBe(10)
    for (const channel of TRIAD_IPC_HANDLE_CHANNELS) {
      const fn = handlers.get(channel)
      if (!fn) {
        throw new Error(`Missing handler for ${channel}`)
      }
      await expect(fn({ sender: {} }, {})).rejects.toThrow(TriadUnauthorizedSenderError)
    }
    trusted = true
    expect(await handlers.get('triad:getCapabilities')?.({ sender: {} }, undefined)).toEqual({
      supported: true
    })
    const snap = await handlers.get('triad:getSnapshot')?.({ sender: {} }, undefined)
    expect(snap).toEqual(expect.objectContaining({ seq: 0, runs: [], activeRunId: null }))
  })
})
