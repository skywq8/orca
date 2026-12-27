import type { IpcHandleListener, IpcHandleRegistrar } from '../ipc/lazy-ipc-handle-group'
import { errorMessage } from '../../shared/errors/error-message'
import {
  assertTriadTrustedSender,
  TriadUnauthorizedSenderError
} from '../../shared/triad-studio/triad-ipc-guard'
import {
  TRIAD_MERGE_IPC_CHANNELS,
  validateTriadMergeGroupIds,
  type TriadMergeIpcHandleChannel
} from '../../shared/triad-studio/triad-merge-contract'
import type { TriadGroupMergeOrchestrator } from './triad-group-merge-orchestrator'

type TriadMergeIpcEvent = Parameters<IpcHandleListener>[0]
export type TriadMergeIpcOptions = {
  orchestrator: TriadGroupMergeOrchestrator
  isTrustedSender: (sender: TriadMergeIpcEvent['sender']) => boolean
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v)
const badPayload = (message: string) => ({ ok: false as const, code: 'invalid_payload', message })
const readNonEmpty = (raw: unknown, key: string): string | null =>
  isRecord(raw) && typeof raw[key] === 'string' && raw[key].trim().length > 0
    ? raw[key].trim()
    : null
const readOptStr = (raw: Record<string, unknown>, key: string): string | undefined | null =>
  raw[key] === undefined ? undefined : typeof raw[key] === 'string' ? raw[key] : null
const readStrArr = (raw: Record<string, unknown>, key: string): string[] | null =>
  Array.isArray(raw[key]) && raw[key].every((item) => typeof item === 'string') ? raw[key] : null

function parseGroupTarget(raw: unknown, label: string) {
  if (!isRecord(raw)) {
    return { err: badPayload(`Invalid ${label} payload.`) }
  }
  const projectId = readNonEmpty(raw, 'projectId')
  const ids = validateTriadMergeGroupIds(raw.groupIds)
  const baseRef = readOptStr(raw, 'baseRef')
  if (!projectId || !ids.ok || baseRef === null) {
    return { err: badPayload(ids.ok ? `Invalid ${label} payload.` : ids.message) }
  }
  return { raw, projectId, groupIds: ids.value, baseRef }
}

export function registerTriadMergeIpcHandlers(
  ipc: IpcHandleRegistrar,
  options: TriadMergeIpcOptions
): void {
  const register = (
    channel: TriadMergeIpcHandleChannel,
    handler: (payload: unknown) => Promise<unknown>
  ): void => {
    ipc.handle(channel, async (event, payload) => {
      assertTriadTrustedSender(options.isTrustedSender(event.sender), channel)
      try {
        return await handler(payload)
      } catch (caught) {
        if (caught instanceof TriadUnauthorizedSenderError) {
          throw caught
        }
        return { ok: false as const, code: 'triad_merge_ipc_error', message: errorMessage(caught) }
      }
    })
  }

  register(TRIAD_MERGE_IPC_CHANNELS.previewBigMerge, async (raw) => {
    const parsed = parseGroupTarget(raw, 'previewBigMerge')
    if ('err' in parsed) {
      return parsed.err
    }
    return options.orchestrator.previewBigMerge({
      projectId: parsed.projectId,
      groupIds: parsed.groupIds,
      ...(parsed.baseRef ? { baseRef: parsed.baseRef } : {})
    })
  })

  register(TRIAD_MERGE_IPC_CHANNELS.executeBigMerge, async (raw) => {
    const parsed = parseGroupTarget(raw, 'executeBigMerge')
    if ('err' in parsed) {
      return parsed.err
    }
    const snap = parsed.raw.snapshotDirtyGroups
    if (snap !== undefined && typeof snap !== 'boolean') {
      return badPayload('Invalid executeBigMerge payload.')
    }
    return options.orchestrator.executeBigMerge({
      projectId: parsed.projectId,
      groupIds: parsed.groupIds,
      ...(parsed.baseRef ? { baseRef: parsed.baseRef } : {}),
      ...(typeof snap === 'boolean' ? { snapshotDirtyGroups: snap } : {})
    })
  })

  register(TRIAD_MERGE_IPC_CHANNELS.completeBigMerge, async (raw) => {
    if (!isRecord(raw)) {
      return badPayload('Invalid completeBigMerge payload.')
    }
    const projectId = readNonEmpty(raw, 'projectId')
    const integrationWorktreeId = readNonEmpty(raw, 'integrationWorktreeId')
    const integrationWorktreePath = readNonEmpty(raw, 'integrationWorktreePath')
    const integrationBranch = readNonEmpty(raw, 'integrationBranch')
    const baseRef = readNonEmpty(raw, 'baseRef')
    const mergedGroupIds = readStrArr(raw, 'mergedGroupIds')
    const remainingGroupIds = readStrArr(raw, 'remainingGroupIds')
    const conflictedGroupId = readOptStr(raw, 'conflictedGroupId')
    if (
      !projectId ||
      !integrationWorktreeId ||
      !integrationWorktreePath ||
      !integrationBranch ||
      !baseRef ||
      !mergedGroupIds ||
      !remainingGroupIds ||
      conflictedGroupId === null
    ) {
      return badPayload('Invalid completeBigMerge payload.')
    }
    return options.orchestrator.completeBigMerge({
      projectId,
      integrationWorktreeId,
      integrationWorktreePath,
      integrationBranch,
      baseRef,
      mergedGroupIds,
      remainingGroupIds,
      ...(conflictedGroupId ? { conflictedGroupId } : {})
    })
  })

  register(TRIAD_MERGE_IPC_CHANNELS.abortBigMerge, async (raw) => {
    if (!isRecord(raw)) {
      return badPayload('Invalid abortBigMerge payload.')
    }
    const integrationWorktreeId = readNonEmpty(raw, 'integrationWorktreeId')
    const integrationWorktreePath = readNonEmpty(raw, 'integrationWorktreePath')
    const removeWorktree = raw.removeWorktree
    if (
      !integrationWorktreeId ||
      !integrationWorktreePath ||
      (removeWorktree !== undefined && typeof removeWorktree !== 'boolean')
    ) {
      return badPayload('Invalid abortBigMerge payload.')
    }
    return options.orchestrator.abortBigMerge({
      integrationWorktreeId,
      integrationWorktreePath,
      ...(typeof removeWorktree === 'boolean' ? { removeWorktree } : {})
    })
  })
}

export async function registerDefaultTriadMergeIpcHandlers(ipc: IpcHandleRegistrar): Promise<void> {
  const [
    { app },
    path,
    { mainProcessState },
    { isFullTrustRendererSender },
    { getSharedTriadGroupStore },
    { createTriadMergeGitOps },
    { createTriadGroupMergeOrchestrator }
  ] = await Promise.all([
    import('electron'),
    import('node:path'),
    import('../startup/main-process-state'),
    import('../ipc/renderer-requests/main-renderer-sender-trust'),
    import('./triad-group-store'),
    import('./triad-merge-git-ops'),
    import('./triad-group-merge-orchestrator')
  ])
  const store = getSharedTriadGroupStore(path.join(app.getPath('userData'), 'triad-groups.json'))
  const orchestrator = createTriadGroupMergeOrchestrator({
    store,
    git: createTriadMergeGitOps(),
    isFolderProject: async (projectId) =>
      mainProcessState.core.runtime?.listFolderWorkspaces().some((f) => f.id === projectId) ??
      false,
    resolveRepoPath: async (projectId) =>
      mainProcessState.core.runtime?.listRepos().find((r) => r.id === projectId)?.path ?? null,
    resolveWorktreePath: async (worktreeId) => {
      const runtime = mainProcessState.core.runtime
      if (!runtime) {
        return null
      }
      const listed = await runtime.listManagedWorktrees(undefined, Number.MAX_SAFE_INTEGER)
      return listed.worktrees.find((w) => w.id === worktreeId)?.path ?? null
    },
    createIntegrationWorktree: async ({ projectId, name, baseBranch }) => {
      const runtime = mainProcessState.core.runtime
      if (!runtime) {
        return { ok: false, code: 'runtime_unavailable', message: 'Orca runtime is not ready.' }
      }
      try {
        const res = await runtime.createManagedWorktree({
          repoSelector: `id:${projectId}`,
          name,
          baseBranch,
          nameWasGenerated: true,
          wslUserAct: true
        })
        return {
          ok: true,
          value: {
            worktreeId: res.worktree.id,
            worktreePath: res.worktree.path,
            branch: res.worktree.branch || name
          }
        }
      } catch (error) {
        return { ok: false, code: 'integration_worktree_failed', message: errorMessage(error) }
      }
    },
    removeIntegrationWorktree: async (worktreeId) => {
      const runtime = mainProcessState.core.runtime
      if (!runtime) {
        return { ok: false, code: 'runtime_unavailable', message: 'Orca runtime is not ready.' }
      }
      try {
        await runtime.removeManagedWorktree(`id:${worktreeId}`, {
          force: true,
          waitForBackgroundRemoval: true
        })
        return { ok: true }
      } catch (error) {
        return { ok: false, code: 'remove_worktree_failed', message: errorMessage(error) }
      }
    }
  })
  registerTriadMergeIpcHandlers(ipc, { orchestrator, isTrustedSender: isFullTrustRendererSender })
}
