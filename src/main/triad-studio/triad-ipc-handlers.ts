import type { IpcMain, IpcMainInvokeEvent, WebContents } from 'electron'
import { errorMessage } from '../../shared/errors/error-message'
import {
  TRIAD_EVENT_CHANNEL,
  TRIAD_IPC_CHANNELS,
  type TriadIpcHandleChannel
} from '../../shared/triad-studio/triad-channels'
import { parseTriadPersistedConfig } from '../../shared/triad-studio/triad-config-codec'
import {
  assertTriadTrustedSender,
  TriadUnauthorizedSenderError
} from '../../shared/triad-studio/triad-ipc-guard'
import type {
  TriadArenaCompetitorSpec,
  TriadFlowMode,
  TriadGuardResult,
  TriadRole,
  TriadRoleAssignment,
  TriadRoleMap,
  TriadWorkspaceKind
} from '../../shared/triad-studio/triad-types'
import { createTriadConfigStore } from './triad-config-store'
import {
  createTriadOrchestrationFacade,
  type TriadOrchestrationFacade
} from './triad-orchestration-facade'
import { createTriadRuntimeAdapter } from './triad-runtime-adapter'

export type TriadIpcHandlerDeps = {
  facade: TriadOrchestrationFacade
  isTrustedSender: (sender: WebContents) => boolean
}

let defaultFacade: TriadOrchestrationFacade | null = null

const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v)
const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const optStr = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)
const isRole = (v: unknown): v is TriadRole =>
  v === 'coordinator' || v === 'executor' || v === 'advisor'
const isWorkspaceKind = (v: unknown): v is TriadWorkspaceKind => v === 'git' || v === 'folder'
const isFlowMode = (v: unknown): v is TriadFlowMode => v === 'semi-auto' || v === 'full-auto'
const badPayload = (msg: string): TriadGuardResult<never> => ({
  ok: false,
  code: 'invalid_payload',
  message: msg
})

function parseCompetitors(raw: unknown): TriadArenaCompetitorSpec[] | null {
  if (!Array.isArray(raw)) {
    return null
  }
  const out: TriadArenaCompetitorSpec[] = []
  for (const item of raw) {
    if (!isRecord(item) || typeof item.agent !== 'string') {
      return null
    }
    const model = optStr(item.model)
    const reasoningEffort = optStr(item.reasoningEffort)
    out.push({
      agent: item.agent,
      ...(model !== undefined ? { model } : {}),
      ...(reasoningEffort !== undefined ? { reasoningEffort } : {})
    })
  }
  return out
}

function parseRolesOverride(raw: unknown): Partial<TriadRoleMap> | undefined {
  if (!isRecord(raw)) {
    return undefined
  }
  const out: Partial<TriadRoleMap> = {}
  const roles: readonly TriadRole[] = ['coordinator', 'executor', 'advisor']
  for (const role of roles) {
    const entry = raw[role]
    if (isRecord(entry) && typeof entry.agent === 'string' && typeof entry.enabled === 'boolean') {
      const model = optStr(entry.model)
      const reasoningEffort = optStr(entry.reasoningEffort)
      const assignment: TriadRoleAssignment = {
        agent: entry.agent,
        enabled: entry.enabled,
        ...(model !== undefined ? { model } : {}),
        ...(reasoningEffort !== undefined ? { reasoningEffort } : {})
      }
      out[role] = assignment
    }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function toGuardFailure(error: unknown): TriadGuardResult<never> {
  if (error instanceof TriadUnauthorizedSenderError) {
    throw error
  }
  return {
    ok: false,
    code: 'triad_ipc_error',
    message: errorMessage(error)
  }
}

export function registerTriadIpcHandlers(
  ipc: Pick<IpcMain, 'handle'>,
  deps: TriadIpcHandlerDeps
): void {
  const registerTrustedHandle = (
    channel: TriadIpcHandleChannel,
    handler: (event: IpcMainInvokeEvent, payload: unknown) => unknown
  ): void => {
    ipc.handle(channel, async (event: IpcMainInvokeEvent, payload: unknown) => {
      assertTriadTrustedSender(deps.isTrustedSender(event.sender), channel)
      try {
        return await handler(event, payload)
      } catch (error) {
        return toGuardFailure(error)
      }
    })
  }

  const { facade } = deps
  registerTrustedHandle(TRIAD_IPC_CHANNELS.getCapabilities, () => ({ supported: true }))
  registerTrustedHandle(TRIAD_IPC_CHANNELS.getSnapshot, () => facade.getSnapshot())
  registerTrustedHandle(TRIAD_IPC_CHANNELS.saveConfig, (_event, raw) => {
    const parsed = parseTriadPersistedConfig(raw)
    if (!parsed.ok) {
      return { ok: false, code: 'invalid_config', message: parsed.warnings.join('; ') }
    }
    return facade.saveConfig(parsed.config)
  })
  registerTrustedHandle(TRIAD_IPC_CHANNELS.startPipeline, (_event, raw) => {
    if (!isRecord(raw) || !isWorkspaceKind(raw.workspaceKind)) {
      return badPayload('Invalid startPipeline payload.')
    }
    const flowMode = isFlowMode(raw.flowMode) ? raw.flowMode : undefined
    const rolesOverride = parseRolesOverride(raw.rolesOverride)
    return facade.startPipeline({
      projectId: str(raw.projectId),
      workspaceKind: raw.workspaceKind,
      prompt: str(raw.prompt),
      ...(flowMode !== undefined ? { flowMode } : {}),
      ...(rolesOverride !== undefined ? { rolesOverride } : {})
    })
  })
  registerTrustedHandle(TRIAD_IPC_CHANNELS.approveGate, (_event, raw) => {
    if (!isRecord(raw) || !isRole(raw.role)) {
      return badPayload('Invalid approveGate payload.')
    }
    return facade.approveGate({ runId: str(raw.runId), role: raw.role })
  })
  registerTrustedHandle(TRIAD_IPC_CHANNELS.startArena, (_event, raw) => {
    if (!isRecord(raw) || !isWorkspaceKind(raw.workspaceKind)) {
      return badPayload('Invalid startArena payload.')
    }
    const competitors = parseCompetitors(raw.competitors)
    if (!competitors) {
      return badPayload('Invalid arena competitors list.')
    }
    return facade.startArena({
      projectId: str(raw.projectId),
      workspaceKind: raw.workspaceKind,
      prompt: str(raw.prompt),
      competitors
    })
  })
  registerTrustedHandle(TRIAD_IPC_CHANNELS.selectArenaWinner, (_event, raw) => {
    if (!isRecord(raw)) {
      return badPayload('Invalid selectArenaWinner payload.')
    }
    return facade.selectArenaWinner({
      runId: str(raw.runId),
      competitorId: str(raw.competitorId)
    })
  })
  registerTrustedHandle(TRIAD_IPC_CHANNELS.cleanupArenaWorktrees, (_event, raw) => {
    if (!isRecord(raw) || !Array.isArray(raw.worktreeIds)) {
      return badPayload('Invalid cleanupArenaWorktrees payload.')
    }
    const worktreeIds = raw.worktreeIds.filter((item): item is string => typeof item === 'string')
    if (worktreeIds.length !== raw.worktreeIds.length) {
      return badPayload('worktreeIds must contain only strings.')
    }
    return facade.cleanupArenaWorktrees({
      runId: str(raw.runId),
      worktreeIds,
      confirmedBySecurityDialog: raw.confirmedBySecurityDialog === true
    })
  })
  registerTrustedHandle(TRIAD_IPC_CHANNELS.cancelRun, (_event, runId) =>
    facade.cancelRun(typeof runId === 'string' ? runId : '')
  )
  registerTrustedHandle(TRIAD_IPC_CHANNELS.openInOrca, (_event, raw) => {
    if (!isRecord(raw)) {
      return badPayload('Invalid openInOrca payload.')
    }
    return facade.openInOrca({ worktreeId: str(raw.worktreeId) })
  })
}

export async function registerDefaultTriadIpcHandlers(ipc: Pick<IpcMain, 'handle'>): Promise<void> {
  const [
    { app },
    path,
    { mainProcessState },
    { isFullTrustRendererSender },
    { sendToAllFullWindows },
    { getStructuredAgentSessionHost },
    { listInstalledWorkspaceAgents }
  ] = await Promise.all([
    import('electron'),
    import('node:path'),
    import('../startup/main-process-state'),
    import('../ipc/renderer-requests/main-renderer-sender-trust'),
    import('../window/app-window-routing'),
    import('../native-chat/agent-session-wire/host/structured-agent-session-registry'),
    import('../runtime/rpc/methods/preflight/installed-agents')
  ])

  if (!defaultFacade) {
    const configStore = createTriadConfigStore(
      path.join(app.getPath('userData'), 'triad-studio-config.json')
    )
    const adapter = createTriadRuntimeAdapter({
      getRuntime: () => mainProcessState.core.runtime,
      getSessionHost: () => getStructuredAgentSessionHost(),
      listInstalledAgents: async () => {
        const runtime = mainProcessState.core.runtime
        return runtime ? listInstalledWorkspaceAgents(runtime, {}) : []
      }
    })
    defaultFacade = createTriadOrchestrationFacade({
      configStore,
      adapter,
      emitEvent: (frame) => {
        sendToAllFullWindows(TRIAD_EVENT_CHANNEL, frame)
      }
    })
  }

  registerTriadIpcHandlers(ipc, {
    facade: defaultFacade,
    isTrustedSender: isFullTrustRendererSender
  })
}
