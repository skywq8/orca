import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { IpcHandleListener, IpcHandleRegistrar } from '../ipc/lazy-ipc-handle-group'
import { createDefaultTriadDagTemplate } from '../../shared/triad-studio/triad-dag-contract'
import { TRIAD_DAG_RUN_IPC_CHANNELS } from '../../shared/triad-studio/triad-dag-run-channels'
import {
  TRIAD_DAG_RUN_HISTORY_VERSION,
  type TriadDagRunRecord
} from '../../shared/triad-studio/triad-dag-run-history'
import type { TriadDagNodeRuntimePayload } from '../../shared/triad-studio/triad-phase2-channels'
import { TriadUnauthorizedSenderError } from '../../shared/triad-studio/triad-ipc-guard'
import { registerTriadDagRunIpcHandlers, type TriadDagRunIpcOptions } from './triad-dag-run-ipc'
import { createTriadDagRunStore } from './triad-dag-run-store'

const EVENT: Parameters<IpcHandleListener>[0] = JSON.parse('{"sender":{}}')
const tempDirs: string[] = []
const template = createDefaultTriadDagTemplate()

type GitSummaryStatus = Awaited<ReturnType<TriadDagRunIpcOptions['readGitStatus']>>
const FOUND_STATUS: GitSummaryStatus = {
  entries: [
    { path: ' src/a.ts ', status: 'modified', area: 'unstaged', added: 3, removed: 1 },
    { path: 'src/b.ts', status: 'added', area: 'staged', added: 2, removed: 0 }
  ],
  didHitLimit: false,
  statusLength: 2
}
const ERROR_STATUS: GitSummaryStatus = {
  entries: [],
  readError: '  fatal: cannot read git status  ',
  didHitLimit: false,
  statusLength: 0
}

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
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

function makeRecord(runId: string, projectId?: string): TriadDagRunRecord {
  return {
    version: TRIAD_DAG_RUN_HISTORY_VERSION,
    runId,
    ...(projectId === undefined ? {} : { projectId }),
    templateId: template.id,
    templateName: template.name,
    templateSnapshot: template,
    runGoal: `Goal ${runId}`,
    status: 'paused',
    states: template.nodes.map((node): TriadDagNodeRuntimePayload => ({
      nodeId: node.id,
      status: 'pending',
      attemptCount: 0
    })),
    nodeSummaries: {},
    nodeWorktreeIds: {},
    nodeSessionIds: {},
    loopCounts: {},
    durationsMs: {},
    createdAt: 1000,
    updatedAt: 1000
  }
}

type RegisterOptions = {
  trusted?: boolean
  resolveWorktreePath?: TriadDagRunIpcOptions['resolveWorktreePath']
  readGitStatus?: TriadDagRunIpcOptions['readGitStatus']
}

function registerIpc(filePath: string, options: RegisterOptions = {}) {
  const store = createTriadDagRunStore(filePath)
  const resolveWorktreePath = options.resolveWorktreePath ?? vi.fn(async () => null)
  const readGitStatus =
    options.readGitStatus ??
    vi.fn(async () => ({ entries: [], didHitLimit: false, statusLength: 0 }))
  const handlers = new Map<string, IpcHandleListener>()
  const ipc: IpcHandleRegistrar = {
    handle: (channel, listener) => {
      handlers.set(channel, listener)
    }
  }
  registerTriadDagRunIpcHandlers(ipc, {
    store,
    isTrustedSender: () => options.trusted ?? true,
    resolveWorktreePath,
    readGitStatus
  })
  const invoke = async (channel: string, payload?: unknown): Promise<unknown> => {
    const listener = handlers.get(channel)
    if (!listener) {
      throw new Error(`No handler registered for channel: ${channel}`)
    }
    return await listener(EVENT, payload)
  }
  return { handlers, invoke, resolveWorktreePath, readGitStatus }
}

describe('registerTriadDagRunIpcHandlers', () => {
  it('registers every channel and rejects untrusted senders before touching state', async () => {
    const dir = await makeTempDir('triad-dag-ipc-')
    const untrusted = registerIpc(join(dir, 'runs.json'), { trusted: false })
    expect([...untrusted.handlers.keys()].sort()).toEqual(
      Object.values(TRIAD_DAG_RUN_IPC_CHANNELS).sort()
    )
    const payloads: [string, unknown][] = [
      [TRIAD_DAG_RUN_IPC_CHANNELS.listDagRuns, undefined],
      [TRIAD_DAG_RUN_IPC_CHANNELS.saveDagRun, { run: makeRecord('run-1') }],
      [TRIAD_DAG_RUN_IPC_CHANNELS.deleteDagRun, { runId: 'run-1' }],
      [TRIAD_DAG_RUN_IPC_CHANNELS.getWorktreeDiffSummary, { worktreeId: 'wt-1' }]
    ]
    for (const [channel, payload] of payloads) {
      await expect(untrusted.invoke(channel, payload)).rejects.toBeInstanceOf(
        TriadUnauthorizedSenderError
      )
    }
    expect(await readdir(dir)).toEqual([])
    expect(untrusted.resolveWorktreePath).not.toHaveBeenCalled()
  })

  it('rejects invalid payloads and routes save, list, and delete through the store', async () => {
    const dir = await makeTempDir('triad-dag-ipc-')
    const { invoke } = registerIpc(join(dir, 'runs.json'))
    const channels = TRIAD_DAG_RUN_IPC_CHANNELS
    expect(await invoke(channels.listDagRuns)).toEqual({ ok: true, runs: [], warnings: [] })
    expect(await invoke(channels.saveDagRun, null)).toEqual({
      ok: false,
      code: 'invalid_payload',
      message: 'Invalid saveDagRun payload.'
    })
    expect(await invoke(channels.saveDagRun, { run: 'bad' })).toMatchObject({
      ok: false,
      code: 'invalid_payload'
    })
    expect(await invoke(channels.deleteDagRun, {})).toEqual({
      ok: false,
      code: 'invalid_payload',
      message: 'Invalid deleteDagRun payload.'
    })
    expect(await invoke(channels.listDagRuns, 'bad')).toEqual({
      ok: false,
      runs: [],
      warnings: ['Invalid listDagRuns payload.']
    })
    expect(await invoke(channels.listDagRuns, { projectId: 7 })).toEqual({
      ok: false,
      runs: [],
      warnings: ['Invalid listDagRuns projectId.']
    })
    const record = makeRecord('run-1', 'proj-a')
    expect(await invoke(channels.saveDagRun, { run: record })).toMatchObject({
      ok: true,
      value: { runId: 'run-1', projectId: 'proj-a' }
    })
    expect(await invoke(channels.listDagRuns, { projectId: 'proj-a' })).toEqual({
      ok: true,
      runs: [record],
      warnings: []
    })
    expect(await invoke(channels.deleteDagRun, { runId: 'run-1' })).toEqual({
      ok: true,
      value: []
    })
    expect(await invoke(channels.listDagRuns)).toEqual({ ok: true, runs: [], warnings: [] })
  })

  it('summarizes worktree diffs for found, missing, error, and invalid inputs', async () => {
    const dir = await makeTempDir('triad-dag-ipc-')
    const resolveWorktreePath = vi.fn(async (worktreeId: string) =>
      worktreeId === 'wt-found'
        ? '/repo/wt-found'
        : worktreeId === 'wt-error'
          ? '/repo/wt-error'
          : null
    )
    const readGitStatus = vi.fn(async (worktreePath: string) =>
      worktreePath === '/repo/wt-error' ? ERROR_STATUS : FOUND_STATUS
    )
    const { invoke, readGitStatus: read } = registerIpc(join(dir, 'runs.json'), {
      resolveWorktreePath,
      readGitStatus
    })
    const channel = TRIAD_DAG_RUN_IPC_CHANNELS.getWorktreeDiffSummary
    expect(await invoke(channel, { worktreeId: 'wt-found' })).toEqual({
      worktreeId: 'wt-found',
      available: true,
      fileCount: 2,
      added: 5,
      removed: 1
    })
    expect(await invoke(channel, { worktreeId: 'wt-error' })).toEqual({
      worktreeId: 'wt-error',
      available: false,
      fileCount: 0,
      added: 0,
      removed: 0,
      error: 'fatal: cannot read git status'
    })
    expect(await invoke(channel, { worktreeId: 'wt-missing' })).toEqual({
      worktreeId: 'wt-missing',
      available: false,
      fileCount: 0,
      added: 0,
      removed: 0,
      error: 'Worktree was not found.'
    })
    expect(await invoke(channel, { worktreeId: '   ' })).toEqual({
      worktreeId: '',
      available: false,
      fileCount: 0,
      added: 0,
      removed: 0,
      error: 'Invalid getWorktreeDiffSummary payload.'
    })
    expect(read).toHaveBeenCalledWith('/repo/wt-found')
    expect(read).toHaveBeenCalledTimes(2)
  })
})
