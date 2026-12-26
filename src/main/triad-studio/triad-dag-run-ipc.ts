import type { IpcHandleListener, IpcHandleRegistrar } from '../ipc/lazy-ipc-handle-group'
import { errorMessage } from '../../shared/errors/error-message'
import type { GitStatusResult } from '../../shared/git/status/git-status-types'
import {
  summarizeGitStatusForTriadNode,
  TRIAD_DAG_RUN_IPC_CHANNELS,
  type TriadWorktreeDiffSummary
} from '../../shared/triad-studio/triad-dag-run-channels'
import { assertTriadTrustedSender } from '../../shared/triad-studio/triad-ipc-guard'
import type { TriadDagRunStore } from './triad-dag-run-store'
import { resolveTriadFolderWorkspacePath } from './triad-project-worktree-target'

type TriadDagRunIpcEvent = Parameters<IpcHandleListener>[0]
type GitStatusSummarySource = Pick<
  GitStatusResult,
  'entries' | 'readError' | 'didHitLimit' | 'statusLength'
>

export type TriadDagRunIpcOptions = {
  store: TriadDagRunStore
  isTrustedSender: (sender: TriadDagRunIpcEvent['sender']) => boolean
  resolveWorktreePath: (worktreeId: string) => Promise<string | null>
  readGitStatus: (worktreePath: string) => Promise<GitStatusSummarySource>
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v)

const unavailable = (worktreeId: string, error: string): TriadWorktreeDiffSummary => ({
  worktreeId,
  available: false,
  fileCount: 0,
  added: 0,
  removed: 0,
  error
})

const readWorktreeId = (raw: unknown): string | null => {
  if (!isRecord(raw) || typeof raw.worktreeId !== 'string') {
    return null
  }
  const id = raw.worktreeId.trim()
  return id.length > 0 ? id : null
}

export function registerTriadDagRunIpcHandlers(
  ipc: IpcHandleRegistrar,
  options: TriadDagRunIpcOptions
): void {
  ipc.handle(TRIAD_DAG_RUN_IPC_CHANNELS.listDagRuns, async (event, raw) => {
    const channel = TRIAD_DAG_RUN_IPC_CHANNELS.listDagRuns
    assertTriadTrustedSender(options.isTrustedSender(event.sender), channel)
    try {
      if (raw !== undefined) {
        if (!isRecord(raw)) {
          return { ok: false, runs: [], warnings: ['Invalid listDagRuns payload.'] }
        }
        if (raw.projectId !== undefined && typeof raw.projectId !== 'string') {
          return { ok: false, runs: [], warnings: ['Invalid listDagRuns projectId.'] }
        }
      }
      const projectId =
        isRecord(raw) && typeof raw.projectId === 'string' ? raw.projectId : undefined
      return await options.store.loadRuns(projectId)
    } catch (error) {
      return { ok: false, runs: [], warnings: [errorMessage(error)] }
    }
  })

  const registerGuard = (
    channel: string,
    handler: (payload: unknown) => Promise<unknown>
  ): void => {
    ipc.handle(channel, async (event, payload) => {
      assertTriadTrustedSender(options.isTrustedSender(event.sender), channel)
      try {
        return await handler(payload)
      } catch (error) {
        return { ok: false, code: 'triad_ipc_error', message: errorMessage(error) }
      }
    })
  }

  registerGuard(TRIAD_DAG_RUN_IPC_CHANNELS.saveDagRun, async (raw) => {
    if (!isRecord(raw) || !isRecord(raw.run)) {
      return { ok: false, code: 'invalid_payload', message: 'Invalid saveDagRun payload.' }
    }
    return options.store.saveRun(raw.run)
  })

  registerGuard(TRIAD_DAG_RUN_IPC_CHANNELS.deleteDagRun, async (raw) => {
    if (!isRecord(raw) || typeof raw.runId !== 'string') {
      return { ok: false, code: 'invalid_payload', message: 'Invalid deleteDagRun payload.' }
    }
    return options.store.deleteRun(raw.runId)
  })

  ipc.handle(TRIAD_DAG_RUN_IPC_CHANNELS.getWorktreeDiffSummary, async (event, raw) => {
    const channel = TRIAD_DAG_RUN_IPC_CHANNELS.getWorktreeDiffSummary
    assertTriadTrustedSender(options.isTrustedSender(event.sender), channel)
    const worktreeId = readWorktreeId(raw)
    if (worktreeId === null) {
      return unavailable('', 'Invalid getWorktreeDiffSummary payload.')
    }
    try {
      const worktreePath = await options.resolveWorktreePath(worktreeId)
      if (worktreePath === null || worktreePath.trim().length === 0) {
        return unavailable(worktreeId, 'Worktree was not found.')
      }
      const status = await options.readGitStatus(worktreePath)
      return summarizeGitStatusForTriadNode(worktreeId, status)
    } catch (error) {
      return unavailable(worktreeId, errorMessage(error))
    }
  })
}

let defaultStore: TriadDagRunStore | null = null

export async function registerDefaultTriadDagRunIpcHandlers(
  ipc: IpcHandleRegistrar
): Promise<void> {
  const [{ app }, path, { mainProcessState }, { isFullTrustRendererSender }, { getStatus }] =
    await Promise.all([
      import('electron'),
      import('node:path'),
      import('../startup/main-process-state'),
      import('../ipc/renderer-requests/main-renderer-sender-trust'),
      import('../git/source-control/status/status-read')
    ])
  if (defaultStore === null) {
    const { createTriadDagRunStore } = await import('./triad-dag-run-store')
    defaultStore = createTriadDagRunStore(path.join(app.getPath('userData'), 'triad-dag-runs.json'))
  }
  registerTriadDagRunIpcHandlers(ipc, {
    store: defaultStore,
    isTrustedSender: isFullTrustRendererSender,
    resolveWorktreePath: async (worktreeId) => {
      const runtime = mainProcessState.core.runtime
      if (runtime === null) {
        return null
      }
      const listed = await runtime.listManagedWorktrees(undefined, Number.MAX_SAFE_INTEGER)
      const match = listed.worktrees.find((worktree) => worktree.id === worktreeId)
      if (match !== undefined) {
        return match.path
      }
      return resolveTriadFolderWorkspacePath(worktreeId, runtime.listFolderWorkspaces())
    },
    readGitStatus: (worktreePath) => getStatus(worktreePath, { includeLineStats: true })
  })
}
