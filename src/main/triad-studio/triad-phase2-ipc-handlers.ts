import type { IpcHandleListener, IpcHandleRegistrar } from '../ipc/lazy-ipc-handle-group'
import { errorMessage } from '../../shared/errors/error-message'
import {
  isTriadWorktreePolicy,
  TRIAD_DAG_SCHEMA_VERSION,
  validateTriadDagTemplate,
  type TriadDagNode,
  type TriadDagTemplate
} from '../../shared/triad-studio/triad-dag-contract'
import type { TriadDeliveryStatus } from '../../shared/triad-studio/triad-delivery-outcome'
import {
  assertTriadTrustedSender,
  TriadUnauthorizedSenderError
} from '../../shared/triad-studio/triad-ipc-guard'
import {
  TRIAD_PHASE2_IPC_CHANNELS,
  type TriadDagNodeRuntimePayload,
  type TriadPhase2IpcHandleChannel,
  type TriadSendThreadMentionPayload
} from '../../shared/triad-studio/triad-phase2-channels'
import type { TriadGuardResult, TriadRoleMap } from '../../shared/triad-studio/triad-types'
import {
  executeTriadDagStep,
  TRIAD_DAG_RUNTIME_STATUSES,
  type TriadDagNodeRunner
} from './triad-dag-engine'
import type { TriadDagStore } from './triad-dag-store'
import { dispatchTriadMentions, type TriadMentionDeliverToTarget } from './triad-mention-dispatcher'
import type { createTriadPhase2DefaultRuntime as createTriadPhase2DefaultRuntimeType } from './triad-phase2-default-runtime'
import { parseOptionalTriadProjectId } from './triad-project-worktree-target'
import type { TriadThreadStore } from './triad-thread-store'

type TriadPhase2IpcEvent = Parameters<IpcHandleListener>[0]

export type TriadPhase2IpcHandlerDeps = {
  dagStore: TriadDagStore
  threadStore: TriadThreadStore
  getRoles: () => Promise<TriadRoleMap>
  runDagNode: TriadDagNodeRunner
  deliverMentionTarget: TriadMentionDeliverToTarget
  registerRunTemplate?: (runId: string, template: TriadDagTemplate) => void
  isTrustedSender: (sender: TriadPhase2IpcEvent['sender']) => boolean
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v)
const badPayload = (message: string): TriadGuardResult<never> => {
  return { ok: false, code: 'invalid_payload', message }
}
const invalidMentionPayload = (persistenceError: string): TriadSendThreadMentionPayload => ({
  mentions: [],
  dispatches: [],
  message: null,
  persistenceError
})
const isStageStatus = (v: unknown): v is TriadDagNodeRuntimePayload['status'] =>
  TRIAD_DAG_RUNTIME_STATUSES.some((status) => status === v)
const DELIVERY_STATUS_LIST =
  'journaled queued handed-to-terminal pending-timeout not-delivered unconfirmed refused cancelled'
const DELIVERY_STATUSES: ReadonlySet<string> = new Set(DELIVERY_STATUS_LIST.split(' '))
const isDeliveryStatus = (v: unknown): v is TriadDeliveryStatus =>
  typeof v === 'string' && DELIVERY_STATUSES.has(v)

function parseStringArray(raw: unknown): string[] | null {
  if (raw === undefined) {
    return []
  }
  const ok = Array.isArray(raw) && raw.every((item): item is string => typeof item === 'string')
  return ok ? raw : null
}

const isDagNode = (raw: unknown): raw is TriadDagNode =>
  isRecord(raw) &&
  typeof raw.id === 'string' &&
  typeof raw.label === 'string' &&
  (raw.kind === 'agent' || raw.kind === 'gate') &&
  Array.isArray(raw.dependsOn) &&
  raw.dependsOn.every((item) => typeof item === 'string') &&
  (raw.agent === undefined || typeof raw.agent === 'string') &&
  (raw.model === undefined || typeof raw.model === 'string') &&
  (raw.reasoningEffort === undefined || typeof raw.reasoningEffort === 'string') &&
  (raw.promptTemplate === undefined || typeof raw.promptTemplate === 'string') &&
  (raw.roleLabel === undefined || typeof raw.roleLabel === 'string') &&
  (raw.position === undefined ||
    (isRecord(raw.position) &&
      typeof raw.position.x === 'number' &&
      Number.isFinite(raw.position.x) &&
      typeof raw.position.y === 'number' &&
      Number.isFinite(raw.position.y))) &&
  (raw.gateBefore === undefined || typeof raw.gateBefore === 'boolean') &&
  (raw.maxRetries === undefined || typeof raw.maxRetries === 'number') &&
  (raw.worktreePolicy === undefined || isTriadWorktreePolicy(raw.worktreePolicy))

const isDagTemplate = (raw: unknown): raw is TriadDagTemplate =>
  isRecord(raw) &&
  raw.version === TRIAD_DAG_SCHEMA_VERSION &&
  typeof raw.id === 'string' &&
  typeof raw.name === 'string' &&
  typeof raw.maxConcurrency === 'number' &&
  Array.isArray(raw.nodes) &&
  (raw.loopEdges === undefined || Array.isArray(raw.loopEdges)) &&
  raw.nodes.every(isDagNode)

const isRuntimeState = (raw: unknown): raw is TriadDagNodeRuntimePayload =>
  isRecord(raw) &&
  typeof raw.nodeId === 'string' &&
  isStageStatus(raw.status) &&
  typeof raw.attemptCount === 'number' &&
  (raw.deliveryStatus === undefined || isDeliveryStatus(raw.deliveryStatus)) &&
  (raw.operationId === undefined || typeof raw.operationId === 'string') &&
  (raw.reason === undefined || typeof raw.reason === 'string')

function parseRuntimeStates(raw: unknown): TriadDagNodeRuntimePayload[] | null {
  if (raw === undefined) {
    return []
  }
  if (!Array.isArray(raw) || !raw.every(isRuntimeState)) {
    return null
  }
  return raw
}

function toGuardFailure(error: unknown): TriadGuardResult<never> {
  if (error instanceof TriadUnauthorizedSenderError) {
    throw error
  }
  const message = errorMessage(error)
  return { ok: false, code: 'triad_ipc_error', message }
}

export function registerTriadPhase2IpcHandlers(
  ipc: IpcHandleRegistrar,
  deps: TriadPhase2IpcHandlerDeps
): void {
  const registerTrustedHandle = (
    channel: TriadPhase2IpcHandleChannel,
    handler: (event: TriadPhase2IpcEvent, payload: unknown) => unknown
  ): void => {
    ipc.handle(channel, async (event, payload) => {
      assertTriadTrustedSender(deps.isTrustedSender(event.sender), channel)
      return Promise.resolve()
        .then(() => handler(event, payload))
        .catch(toGuardFailure)
    })
  }
  registerTrustedHandle(TRIAD_PHASE2_IPC_CHANNELS.listDagTemplates, deps.dagStore.loadTemplates)
  registerTrustedHandle(TRIAD_PHASE2_IPC_CHANNELS.saveDagTemplate, async (_event, raw) => {
    if (!isDagTemplate(raw)) {
      return badPayload('Invalid saveDagTemplate payload.')
    }
    const checked = validateTriadDagTemplate(raw)
    if (!checked.ok) {
      return { ok: false, code: checked.code, message: checked.message }
    }
    return { ok: true, value: await deps.dagStore.saveTemplate(checked.value.template) }
  })
  registerTrustedHandle(TRIAD_PHASE2_IPC_CHANNELS.deleteDagTemplate, async (_event, raw) => {
    if (typeof raw !== 'string') {
      return badPayload('Invalid deleteDagTemplate payload.')
    }
    const result = await deps.dagStore.deleteTemplate(raw)
    return result.ok
      ? { ok: true }
      : { ok: false, code: 'dag_template_delete_failed', message: result.warnings.join('; ') }
  })
  registerTrustedHandle(TRIAD_PHASE2_IPC_CHANNELS.runDagStep, async (_event, raw) => {
    if (!isRecord(raw) || typeof raw.runId !== 'string') {
      return badPayload('Invalid runDagStep payload.')
    }
    const template = raw.template
    const states = parseRuntimeStates(raw.states)
    const approvedGateIds = parseStringArray(raw.approvedGateIds)
    const projectId = parseOptionalTriadProjectId(raw.projectId)
    const pinned = parseOptionalTriadProjectId(raw.pinnedWorktreeId)
    if (!isDagTemplate(template) || !states || !approvedGateIds || !projectId.ok || !pinned.ok) {
      return badPayload('Invalid runDagStep payload.')
    }
    const roles = await deps.getRoles()
    deps.registerRunTemplate?.(raw.runId, template)
    return executeTriadDagStep({
      template,
      runId: raw.runId,
      ...(projectId.projectId === undefined ? {} : { projectId: projectId.projectId }),
      ...(pinned.projectId === undefined ? {} : { pinnedWorktreeId: pinned.projectId }),
      roles,
      states,
      approvedGateIds,
      runner: deps.runDagNode
    })
  })
  registerTrustedHandle(TRIAD_PHASE2_IPC_CHANNELS.listThreads, (_event, raw) =>
    typeof raw === 'string'
      ? deps.threadStore.listThreads(raw)
      : badPayload('Invalid listThreads payload.')
  )
  registerTrustedHandle(TRIAD_PHASE2_IPC_CHANNELS.createThread, (_event, raw) => {
    if (
      !isRecord(raw) ||
      typeof raw.id !== 'string' ||
      typeof raw.projectId !== 'string' ||
      typeof raw.title !== 'string'
    ) {
      return badPayload('Invalid createThread payload.')
    }
    return deps.threadStore.createThread({
      id: raw.id,
      projectId: raw.projectId,
      title: raw.title,
      now: Date.now()
    })
  })
  registerTrustedHandle(TRIAD_PHASE2_IPC_CHANNELS.readThreadMessages, (_event, raw) =>
    typeof raw === 'string'
      ? deps.threadStore.readMessages(raw)
      : badPayload('Invalid readThreadMessages payload.')
  )
  registerTrustedHandle(TRIAD_PHASE2_IPC_CHANNELS.sendThreadMention, async (_event, raw) => {
    if (
      !isRecord(raw) ||
      typeof raw.threadId !== 'string' ||
      typeof raw.messageId !== 'string' ||
      typeof raw.content !== 'string'
    ) {
      return invalidMentionPayload('invalid_payload: Invalid sendThreadMention payload.')
    }
    const knownAgents = parseStringArray(raw.knownAgents)
    if (!knownAgents || (raw.author !== undefined && typeof raw.author !== 'string')) {
      return invalidMentionPayload('invalid_payload: Invalid sendThreadMention payload.')
    }
    const author = typeof raw.author === 'string' ? raw.author : undefined
    const dispatched = await dispatchTriadMentions({
      threadId: raw.threadId,
      messageId: raw.messageId,
      content: raw.content,
      knownAgents,
      deliverToTarget: deps.deliverMentionTarget,
      threadStore: deps.threadStore,
      ...(author === undefined ? {} : { author })
    })
    if (!dispatched.ok) {
      return invalidMentionPayload(`${dispatched.code}: ${dispatched.message}`)
    }
    const outcome = dispatched.value
    return {
      mentions: outcome.mentions,
      dispatches: outcome.dispatches,
      message: outcome.message,
      ...(outcome.persistenceError === undefined
        ? {}
        : { persistenceError: outcome.persistenceError })
    }
  })
  registerTrustedHandle(TRIAD_PHASE2_IPC_CHANNELS.deleteThread, (_event, raw) => {
    if (
      !isRecord(raw) ||
      typeof raw.threadId !== 'string' ||
      typeof raw.projectId !== 'string' ||
      typeof raw.confirmedBySecurityDialog !== 'boolean'
    ) {
      return badPayload('Invalid deleteThread payload.')
    }
    return deps.threadStore.deleteThread({
      threadId: raw.threadId,
      projectId: raw.projectId,
      confirmedBySecurityDialog: raw.confirmedBySecurityDialog
    })
  })
}

let defaultStores: Pick<TriadPhase2IpcHandlerDeps, 'dagStore' | 'threadStore' | 'getRoles'> | null =
  null

let defaultRuntime: Awaited<ReturnType<typeof createTriadPhase2DefaultRuntimeType>> | null = null

export async function registerDefaultTriadPhase2IpcHandlers(
  ipc: IpcHandleRegistrar
): Promise<void> {
  const { app } = await import('electron')
  const path = await import('node:path')
  const { isFullTrustRendererSender } =
    await import('../ipc/renderer-requests/main-renderer-sender-trust')
  const { createTriadDagStore } = await import('./triad-dag-store')
  const { createTriadThreadStore } = await import('./triad-thread-store')
  const { createTriadConfigStore } = await import('./triad-config-store')
  if (!defaultStores) {
    const userData = app.getPath('userData')
    const configStore = createTriadConfigStore(path.join(userData, 'triad-studio-config.json'))
    defaultStores = {
      dagStore: createTriadDagStore(path.join(userData, 'triad-dag-templates.json')),
      threadStore: createTriadThreadStore(path.join(userData, 'triad-threads')),
      getRoles: async () => (await configStore.load()).config.roles
    }
  }
  if (!defaultRuntime) {
    const { createTriadPhase2DefaultRuntime } = await import('./triad-phase2-default-runtime')
    defaultRuntime = await createTriadPhase2DefaultRuntime({
      threadStore: defaultStores.threadStore,
      getRoles: defaultStores.getRoles
    })
  }
  registerTriadPhase2IpcHandlers(ipc, {
    ...defaultStores,
    runDagNode: defaultRuntime.runDagNode,
    deliverMentionTarget: defaultRuntime.deliverMentionTarget,
    registerRunTemplate: defaultRuntime.liveBus.registerRunTemplate,
    isTrustedSender: isFullTrustRendererSender
  })
}
