import type { IpcHandleListener, IpcHandleRegistrar } from '../ipc/lazy-ipc-handle-group'
import { errorMessage } from '../../shared/errors/error-message'
import {
  TRIAD_GROUP_IPC_CHANNELS,
  type TriadGroupIpcHandleChannel
} from '../../shared/triad-studio/triad-group-contract'
import { isRecord, triadFail } from '../../shared/triad-studio/triad-guards'
import {
  assertTriadTrustedSender,
  TriadUnauthorizedSenderError
} from '../../shared/triad-studio/triad-ipc-guard'
import type { TriadGuardResult } from '../../shared/triad-studio/triad-types'
import type { TriadGroupOrchestrator } from './triad-group-orchestrator'
import type { TriadGroupStore } from './triad-group-store'
import { resolveTriadFolderWorkspacePath } from './triad-project-worktree-target'

type TriadGroupIpcEvent = Parameters<IpcHandleListener>[0]

export type TriadGroupIpcOptions = {
  store: TriadGroupStore
  orchestrator: TriadGroupOrchestrator
  isTrustedSender: (sender: TriadGroupIpcEvent['sender']) => boolean
}

export async function abortTriadRunSessions(
  runId: string,
  liveBus: {
    getBoundSessionIdsForRun: (runId: string) => string[]
    unbindSession: (sessionId: string) => void
  },
  adapter: { stopSession: (sessionId: string) => Promise<TriadGuardResult> }
): Promise<TriadGuardResult> {
  const sessionIds = liveBus.getBoundSessionIdsForRun(runId)
  const errors: string[] = []
  for (const sid of sessionIds) {
    const stopped = await adapter.stopSession(sid)
    if (stopped.ok) {
      liveBus.unbindSession(sid)
    } else {
      errors.push(`${sid}: ${stopped.message}`)
    }
  }
  return errors.length > 0 ? triadFail('group_cancel_stop_failed', errors.join('; ')) : { ok: true }
}

const badPayload = (message: string) => ({ ok: false as const, code: 'invalid_payload', message })

function readNonEmpty(raw: unknown, key: string): string | null {
  if (!isRecord(raw) || typeof raw[key] !== 'string') {
    return null
  }
  const trimmed = raw[key].trim()
  return trimmed.length > 0 ? trimmed : null
}

function toFailure(caught: unknown) {
  if (caught instanceof TriadUnauthorizedSenderError) {
    throw caught
  }
  return { ok: false as const, code: 'triad_group_ipc_error', message: errorMessage(caught) }
}

export function registerTriadGroupIpcHandlers(
  ipc: IpcHandleRegistrar,
  options: TriadGroupIpcOptions
): void {
  const register = (
    channel: TriadGroupIpcHandleChannel,
    handler: (payload: unknown) => Promise<unknown>
  ): void => {
    ipc.handle(channel, async (event, payload) => {
      assertTriadTrustedSender(options.isTrustedSender(event.sender), channel)
      try {
        return await handler(payload)
      } catch (caught) {
        return toFailure(caught)
      }
    })
  }

  ipc.handle(TRIAD_GROUP_IPC_CHANNELS.listGroups, async (event, raw) => {
    const channel = TRIAD_GROUP_IPC_CHANNELS.listGroups
    assertTriadTrustedSender(options.isTrustedSender(event.sender), channel)
    try {
      if (
        raw !== undefined &&
        (!isRecord(raw) || (raw.projectId !== undefined && typeof raw.projectId !== 'string'))
      ) {
        return { ok: false, groups: [], warnings: ['Invalid listGroups payload.'] }
      }
      const projectId =
        isRecord(raw) && typeof raw.projectId === 'string' ? raw.projectId : undefined
      return await options.store.loadGroups(projectId)
    } catch (caught) {
      return { ok: false, groups: [], warnings: [errorMessage(caught)] }
    }
  })

  register(TRIAD_GROUP_IPC_CHANNELS.saveGroup, async (raw) => {
    if (!isRecord(raw) || !isRecord(raw.group)) {
      return badPayload('Invalid saveGroup payload.')
    }
    return options.store.saveGroup(raw.group)
  })

  register(TRIAD_GROUP_IPC_CHANNELS.deleteGroup, async (raw) => {
    const groupId = readNonEmpty(raw, 'groupId')
    return groupId ? options.store.deleteGroup(groupId) : badPayload('Invalid deleteGroup payload.')
  })

  register(TRIAD_GROUP_IPC_CHANNELS.startGroup, async (raw) => {
    const groupId = readNonEmpty(raw, 'groupId')
    if (!groupId || !isRecord(raw)) {
      return badPayload('Invalid startGroup payload.')
    }
    if (raw.concurrencyCap !== undefined && typeof raw.concurrencyCap !== 'number') {
      return badPayload('Invalid startGroup concurrencyCap.')
    }
    const cap = typeof raw.concurrencyCap === 'number' ? raw.concurrencyCap : undefined
    return options.orchestrator.startGroup({
      groupId,
      ...(cap === undefined ? {} : { concurrencyCap: cap })
    })
  })

  register(TRIAD_GROUP_IPC_CHANNELS.cancelGroup, async (raw) => {
    const groupId = readNonEmpty(raw, 'groupId')
    return groupId
      ? options.orchestrator.cancelGroup(groupId)
      : badPayload('Invalid cancelGroup payload.')
  })

  register(TRIAD_GROUP_IPC_CHANNELS.auditGroupScope, async (raw) => {
    const groupId = readNonEmpty(raw, 'groupId')
    return groupId
      ? options.orchestrator.auditGroupScope(groupId)
      : badPayload('Invalid auditGroupScope payload.')
  })

  ipc.handle(TRIAD_GROUP_IPC_CHANNELS.listGroupDiffs, async (event, raw) => {
    const channel = TRIAD_GROUP_IPC_CHANNELS.listGroupDiffs
    assertTriadTrustedSender(options.isTrustedSender(event.sender), channel)
    const projectId = readNonEmpty(raw, 'projectId')
    if (!projectId) {
      return { ok: false, diffs: {}, error: 'Invalid listGroupDiffs payload.' }
    }
    try {
      return await options.orchestrator.listGroupDiffs(projectId)
    } catch (caught) {
      return { ok: false, diffs: {}, error: errorMessage(caught) }
    }
  })
}

export async function registerDefaultTriadGroupIpcHandlers(ipc: IpcHandleRegistrar): Promise<void> {
  const [
    { app },
    path,
    { mainProcessState },
    { isFullTrustRendererSender },
    { getStatus },
    { getStructuredAgentSessionHost },
    { listInstalledWorkspaceAgents },
    { createTriadConfigStore },
    { createTriadThreadStore },
    { createTriadPhase2DefaultRuntime },
    { createTriadRuntimeAdapter },
    { getSharedTriadGroupStore },
    { createTriadGroupOrchestrator }
  ] = await Promise.all([
    import('electron'),
    import('node:path'),
    import('../startup/main-process-state'),
    import('../ipc/renderer-requests/main-renderer-sender-trust'),
    import('../git/source-control/status/status-read'),
    import('../native-chat/agent-session-wire/host/structured-agent-session-registry'),
    import('../runtime/rpc/methods/preflight/installed-agents'),
    import('./triad-config-store'),
    import('./triad-thread-store'),
    import('./triad-phase2-default-runtime'),
    import('./triad-runtime-adapter'),
    import('./triad-group-store'),
    import('./triad-group-orchestrator')
  ])
  const userData = app.getPath('userData')
  const sharedStore = getSharedTriadGroupStore(path.join(userData, 'triad-groups.json'))
  const configStore = createTriadConfigStore(path.join(userData, 'triad-studio-config.json'))
  const getRoles = async () => (await configStore.load()).config.roles
  const phase2Runtime = await createTriadPhase2DefaultRuntime({
    threadStore: createTriadThreadStore(path.join(userData, 'triad-threads')),
    getRoles
  })
  const adapter = createTriadRuntimeAdapter({
    getRuntime: () => mainProcessState.core.runtime,
    getSessionHost: () => getStructuredAgentSessionHost(),
    listInstalledAgents: async () => {
      const runtime = mainProcessState.core.runtime
      return runtime ? listInstalledWorkspaceAgents(runtime, {}) : []
    }
  })
  const orchestrator = createTriadGroupOrchestrator({
    store: sharedStore,
    isFolderProject: async (projectId) => {
      const runtime = mainProcessState.core.runtime
      return runtime ? runtime.listFolderWorkspaces().some((f) => f.id === projectId) : false
    },
    provisionWorktree: async ({ projectId, groupId, name, agent }) => {
      const res = await adapter.provisionWorktree({
        projectId,
        name,
        competitorId: groupId,
        slot: 1,
        agent
      })
      return res.ok
        ? {
            ok: true,
            value: {
              worktreeId: res.value.worktreeId,
              ...(res.value.branch ? { branch: res.value.branch } : {})
            }
          }
        : res
    },
    resolveWorktreePath: async (worktreeId) => {
      const runtime = mainProcessState.core.runtime
      if (!runtime) {
        return null
      }
      const listed = await runtime.listManagedWorktrees(undefined, Number.MAX_SAFE_INTEGER)
      const hit = listed.worktrees.find((w) => w.id === worktreeId)
      return hit
        ? hit.path
        : resolveTriadFolderWorkspacePath(worktreeId, runtime.listFolderWorkspaces())
    },
    listWorktreePaths: async () => {
      const runtime = mainProcessState.core.runtime
      const map = new Map<string, string>()
      if (!runtime) {
        return map
      }
      const listed = await runtime.listManagedWorktrees(undefined, Number.MAX_SAFE_INTEGER)
      for (const wt of listed.worktrees) {
        map.set(wt.id, wt.path)
      }
      const folders = runtime.listFolderWorkspaces()
      for (const folder of folders) {
        const key = `folder:${folder.id}`
        const folderPath = resolveTriadFolderWorkspacePath(key, folders)
        if (folderPath) {
          map.set(key, folderPath)
        }
      }
      return map
    },
    readGitStatus: (wtPath) => getStatus(wtPath, { includeLineStats: true }),
    getRoles,
    runDagNode: phase2Runtime.runDagNode,
    abortRunSessions: (runId) => abortTriadRunSessions(runId, phase2Runtime.liveBus, adapter),
    registerRunTemplate: phase2Runtime.liveBus.registerRunTemplate
  })
  phase2Runtime.liveBus.subscribeDagNodeUpdates((frame) => {
    void orchestrator.syncGroupFromNodeEvent(frame).catch((caught) => {
      console.warn('[triad-groups] node event sync failed:', errorMessage(caught))
    })
  })
  registerTriadGroupIpcHandlers(ipc, {
    store: sharedStore,
    orchestrator,
    isTrustedSender: isFullTrustRendererSender
  })
}
