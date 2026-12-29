import type { IpcHandleListener, IpcHandleRegistrar } from '../ipc/lazy-ipc-handle-group'
import { errorMessage } from '../../shared/errors/error-message'
import { wslDistroForCommand } from '../../shared/file-access/wsl-paths'
import {
  assertTriadTrustedSender,
  TriadUnauthorizedSenderError
} from '../../shared/triad-studio/triad-ipc-guard'
import {
  isTriadIntegrationBranch,
  TRIAD_MERGE_IPC_CHANNELS,
  validateTriadMergeGroupIds,
  validateTriadMergeRef,
  type TriadMergeIpcHandleChannel
} from '../../shared/triad-studio/triad-merge-contract'
import type {
  TriadGroupMergeOrchestrator,
  TriadIntegrationWorktreeInfo
} from './triad-group-merge-orchestrator'

export function resolveManagedIntegrationWorktree(
  worktrees: readonly { id: string; repoId: string; path: string; branch: string }[],
  projectId: string,
  worktreeId: string
): TriadIntegrationWorktreeInfo | null {
  const hit = worktrees.find((w) => w.id === worktreeId && w.repoId === projectId)
  if (!hit || !isTriadIntegrationBranch(hit.branch)) {
    return null
  }
  return { worktreeId: hit.id, worktreePath: hit.path, branch: hit.branch }
}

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
  const rawBase = readOptStr(raw, 'baseRef')
  if (!projectId || !ids.ok || rawBase === null) {
    return { err: badPayload(ids.ok ? `Invalid ${label} payload.` : ids.message) }
  }
  if (rawBase && rawBase.trim().length > 0) {
    const validRef = validateTriadMergeRef(rawBase)
    if (!validRef.ok) {
      return { err: validRef }
    }
    return { raw, projectId, groupIds: ids.value, baseRef: validRef.value }
  }
  return { raw, projectId, groupIds: ids.value, baseRef: undefined }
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
    const integrationBranch = readNonEmpty(raw, 'integrationBranch')
    const baseRef = readNonEmpty(raw, 'baseRef')
    const mergedGroupIds = readStrArr(raw, 'mergedGroupIds')
    const remainingGroupIds = readStrArr(raw, 'remainingGroupIds')
    const conflictedGroupId = readOptStr(raw, 'conflictedGroupId')
    const snap = raw.snapshotDirtyGroups
    if (
      !projectId ||
      !integrationWorktreeId ||
      !integrationBranch ||
      !baseRef ||
      !mergedGroupIds ||
      !remainingGroupIds ||
      conflictedGroupId === null ||
      (snap !== undefined && typeof snap !== 'boolean')
    ) {
      return badPayload('Invalid completeBigMerge payload.')
    }
    const validRef = validateTriadMergeRef(baseRef)
    if (!validRef.ok) {
      return validRef
    }
    return options.orchestrator.completeBigMerge({
      projectId,
      integrationWorktreeId,
      integrationBranch,
      baseRef: validRef.value,
      mergedGroupIds,
      remainingGroupIds,
      ...(conflictedGroupId ? { conflictedGroupId } : {}),
      ...(typeof snap === 'boolean' ? { snapshotDirtyGroups: snap } : {})
    })
  })

  register(TRIAD_MERGE_IPC_CHANNELS.abortBigMerge, async (raw) => {
    if (!isRecord(raw)) {
      return badPayload('Invalid abortBigMerge payload.')
    }
    const projectId = readNonEmpty(raw, 'projectId')
    const integrationWorktreeId = readNonEmpty(raw, 'integrationWorktreeId')
    const removeWorktree = raw.removeWorktree
    if (
      !projectId ||
      !integrationWorktreeId ||
      (removeWorktree !== undefined && typeof removeWorktree !== 'boolean')
    ) {
      return badPayload('Invalid abortBigMerge payload.')
    }
    return options.orchestrator.abortBigMerge({
      projectId,
      integrationWorktreeId,
      ...(typeof removeWorktree === 'boolean' ? { removeWorktree } : {})
    })
  })
}

export async function createDefaultTriadMergeOrchestrator(): Promise<TriadGroupMergeOrchestrator> {
  const [
    { app },
    path,
    { mainProcessState },
    { getSharedTriadGroupStore },
    { createTriadMergeGitOps },
    { createTriadGroupMergeOrchestrator }
  ] = await Promise.all([
    import('electron'),
    import('node:path'),
    import('../startup/main-process-state'),
    import('./triad-group-store'),
    import('./triad-merge-git-ops'),
    import('./triad-group-merge-orchestrator')
  ])
  const store = getSharedTriadGroupStore(path.join(app.getPath('userData'), 'triad-groups.json'))
  const findRepoPath = (projectId: string): string | null =>
    mainProcessState.core.runtime?.listRepos().find((repo) => repo.id === projectId)?.path ?? null
  return createTriadGroupMergeOrchestrator({
    store,
    git: createTriadMergeGitOps(),
    isFolderProject: async (projectId) =>
      mainProcessState.core.runtime?.listFolderWorkspaces().some((f) => f.id === projectId) ??
      false,
    resolveRepoPath: async (projectId) => findRepoPath(projectId),
    resolveWslDistro: async (projectId) =>
      wslDistroForCommand(findRepoPath(projectId) ?? undefined) ?? undefined,
    resolveWorktreePath: async (worktreeId) => {
      const runtime = mainProcessState.core.runtime
      if (!runtime) {
        return null
      }
      const listed = await runtime.listManagedWorktrees(undefined, Number.MAX_SAFE_INTEGER)
      return listed.worktrees.find((w) => w.id === worktreeId)?.path ?? null
    },
    resolveIntegrationWorktree: async (projectId, worktreeId) => {
      const runtime = mainProcessState.core.runtime
      if (!runtime) {
        return null
      }
      const listed = await runtime.listManagedWorktrees(undefined, Number.MAX_SAFE_INTEGER)
      return resolveManagedIntegrationWorktree(listed.worktrees, projectId, worktreeId)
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
}

export async function registerDefaultTriadMergeIpcHandlers(ipc: IpcHandleRegistrar): Promise<void> {
  const [{ isFullTrustRendererSender }, orchestrator] = await Promise.all([
    import('../ipc/renderer-requests/main-renderer-sender-trust'),
    createDefaultTriadMergeOrchestrator()
  ])
  registerTriadMergeIpcHandlers(ipc, { orchestrator, isTrustedSender: isFullTrustRendererSender })
}
