import { isTuiAgent } from '../../shared/agent-launch/catalog/tui-agent-config'
import type { AgentLaunchSurfaceFactory } from '../agent-launch/agent-launch-surface-factories'
import type { StructuredAgentTurnHost } from '../runtime/orchestration/turn-delivery/send-agent-turn'
import {
  TRIAD_DEFAULT_WORKTREE_POLICY,
  type TriadDagTemplate
} from '../../shared/triad-studio/triad-dag-contract'
import type { TriadDeliveryResolution } from '../../shared/triad-studio/triad-delivery-outcome'
import { buildDownstreamDagPrompt } from '../../shared/triad-studio/triad-live-events'
import type { TriadDagNodeExecution, TriadDagNodeRunner } from './triad-dag-engine'
import {
  deliverTriadInitialTurn,
  sendTriadFollowUpTurn,
  type TriadDeliveryRuntime
} from './triad-dual-channel-delivery'
import type { TriadLiveSessionBridge } from './triad-live-event-bus'
import { resolveTriadNodeLaunchEnvelope } from './triad-launch-options'
import type {
  TriadMentionDeliverToTarget,
  TriadMentionTargetRequest
} from './triad-mention-dispatcher'
import type { TriadOrchestrationAdapter } from './triad-runtime-adapter'
import {
  createTriadWorktreeEnsurer,
  type TriadResolvedProjectTarget
} from './triad-project-worktree-target'
import type { TriadThreadStore } from './triad-thread-store'
import { toTriadHostOperationId } from './triad-host-operation-id'
import type { TriadRoleMap } from '../../shared/triad-studio/triad-types'

export type TriadFollowUpTurnHost = StructuredAgentTurnHost & {
  deps: { store: { getConversation: (sessionId: string) => { currentFence: number } | null } }
}

export type TriadLiveRuntimeDeps = {
  getDeliveryRuntime: () => TriadDeliveryRuntime | null
  getFollowUpHost: () => TriadFollowUpTurnHost | null
  adapter: Pick<TriadOrchestrationAdapter, 'provisionWorktree'>
  createSurfaceFactory: (operationId: string) => AgentLaunchSurfaceFactory | null
  resolveWorktreeTarget: (hint: {
    projectId?: string
    runId?: string
  }) => Promise<TriadResolvedProjectTarget | null>
  resolveThreadProjectId: (threadId: string) => Promise<string | null>
  getTemplateForRun?: (runId: string) => TriadDagTemplate | null
  getRoles?: () => Promise<TriadRoleMap>
  liveBus: TriadLiveSessionBridge
  threadStore?: Pick<TriadThreadStore, 'readMessages'>
  callerKey?: string
}

export type TriadLiveRuntime = {
  runDagNode: TriadDagNodeRunner
  deliverMentionTarget: TriadMentionDeliverToTarget
}

type TriadSurfaceCapture =
  | { kind: 'structured'; sessionId: string }
  | { kind: 'terminal'; handle: string }

export function pickWorktreeForProject(
  worktrees: readonly { id: string; repoId: string }[],
  projectId?: string
): { projectId: string; worktreeId: string } | null {
  const hit = projectId === undefined ? worktrees[0] : worktrees.find((w) => w.repoId === projectId)
  return hit === undefined ? null : { projectId: hit.repoId, worktreeId: hit.id }
}

export function failUnconfirmed(
  source: 'launch' | 'structured-turn',
  reason: string
): TriadDeliveryResolution {
  return {
    status: 'unconfirmed',
    source,
    retryable: false,
    neverResend: true,
    requiresManualAction: true,
    reason
  }
}

function wrapSurfaceFactoryWithCapture(
  inner: AgentLaunchSurfaceFactory,
  capture: { value: TriadSurfaceCapture | null }
): AgentLaunchSurfaceFactory {
  return {
    ...inner,
    createStructuredSession: async (args) => {
      const created = await inner.createStructuredSession(args)
      capture.value = { kind: 'structured', sessionId: created.sessionId }
      return created
    },
    createTerminalAgent: async (args) => {
      const created = await inner.createTerminalAgent(args)
      capture.value = { kind: 'terminal', handle: created.handle }
      return created
    }
  }
}

function buildNodePrompt(deps: TriadLiveRuntimeDeps, execution: TriadDagNodeExecution): string {
  const basePrompt = execution.node.promptTemplate ?? execution.node.label
  const template =
    deps.getTemplateForRun?.(execution.runId) ?? deps.liveBus.getRunTemplate(execution.runId)
  if (template === null) {
    return basePrompt
  }
  return buildDownstreamDagPrompt({
    basePrompt,
    upstreamSummaries: deps.liveBus.collectUpstreamSummaries(
      execution.runId,
      template,
      execution.node.id
    )
  })
}

async function readMentionPrompt(
  store: Pick<TriadThreadStore, 'readMessages'> | undefined,
  request: TriadMentionTargetRequest
): Promise<string> {
  const fallback = `You were mentioned in Triad thread ${request.threadId}.`
  if (typeof request.content === 'string' && request.content.trim().length > 0) {
    return request.content
  }
  if (store === undefined) {
    return fallback
  }
  const read = await store.readMessages(request.threadId).catch(() => null)
  if (read === null || !read.ok) {
    return fallback
  }
  const message = read.value.find((item) => item.id === request.messageId)
  if (message === undefined || message.content.trim().length === 0) {
    return fallback
  }
  return message.content
}

export function createTriadLiveRuntime(deps: TriadLiveRuntimeDeps): TriadLiveRuntime {
  const ensurer = createTriadWorktreeEnsurer(deps.adapter)
  const failDagNode = (
    execution: TriadDagNodeExecution,
    reason: string
  ): TriadDeliveryResolution => {
    deps.liveBus.emitDagNodeUpdate({
      runId: execution.runId,
      nodeId: execution.node.id,
      status: 'failed',
      attemptCount: execution.attemptCount,
      operationId: execution.operationId,
      deliveryStatus: 'unconfirmed',
      reason
    })
    return failUnconfirmed('launch', reason)
  }

  const runDagNode: TriadDagNodeRunner = async (execution) => {
    if (!isTuiAgent(execution.agent)) {
      return failDagNode(execution, `Unsupported Triad agent: ${execution.agent}`)
    }
    const runtime = deps.getDeliveryRuntime()
    if (runtime === null) {
      return failDagNode(execution, 'Orca runtime is not ready.')
    }
    let worktreeId = execution.pinnedWorktreeId?.trim() ?? ''
    if (worktreeId.length === 0) {
      const target = await deps.resolveWorktreeTarget({
        projectId: execution.projectId,
        runId: execution.runId
      })
      if (target === null) {
        return failDagNode(execution, 'No active worktree available for Triad live launch.')
      }
      const ensured = await ensurer.ensureWorktree({
        target,
        policy: execution.node.worktreePolicy ?? TRIAD_DEFAULT_WORKTREE_POLICY,
        scopeKey: `run:${execution.runId}:${target.projectId}`,
        name: `triad-${execution.runId}-${execution.node.id}`,
        competitorId: execution.node.id,
        agent: execution.agent
      })
      if (!ensured.ok) {
        return failDagNode(execution, ensured.message)
      }
      worktreeId = ensured.worktreeId
    }
    const baseFactory = deps.createSurfaceFactory(toTriadHostOperationId(execution.operationId))
    if (baseFactory === null) {
      return failDagNode(execution, 'Agent launch surfaces are unavailable.')
    }
    const capture: { value: TriadSurfaceCapture | null } = { value: null }
    const surfaces = wrapSurfaceFactoryWithCapture(baseFactory, capture)
    const roles = deps.getRoles === undefined ? null : await deps.getRoles().catch(() => null)
    const envelope = resolveTriadNodeLaunchEnvelope(execution.agent, execution.node, roles)
    const outcome = await deliverTriadInitialTurn({
      runtime,
      worktreeId,
      agent: execution.agent,
      promptText: buildNodePrompt(deps, execution),
      operationId: execution.operationId,
      attemptCount: execution.attemptCount,
      surfaces,
      ...envelope
    })
    const sessionId = capture.value?.kind === 'structured' ? capture.value.sessionId : undefined
    if (sessionId !== undefined) {
      deps.liveBus.bindSession(sessionId, {
        kind: 'dag-node',
        runId: execution.runId,
        nodeId: execution.node.id,
        label: execution.node.label,
        attemptCount: execution.attemptCount,
        operationId: execution.operationId,
        worktreeId,
        deliveryStatus: outcome.status
      })
    }
    const accepted =
      outcome.status === 'journaled' ||
      outcome.status === 'queued' ||
      outcome.status === 'handed-to-terminal'
    deps.liveBus.emitDagNodeUpdate({
      runId: execution.runId,
      nodeId: execution.node.id,
      status: accepted ? 'running' : 'failed',
      attemptCount: execution.attemptCount,
      deliveryStatus: outcome.status,
      operationId: execution.operationId,
      worktreeId,
      ...(sessionId === undefined ? {} : { sessionId }),
      ...(outcome.reason === undefined ? {} : { reason: outcome.reason })
    })
    return outcome
  }

  const deliverMentionTarget: TriadMentionDeliverToTarget = async (dispatch) => {
    const agent = dispatch.targetAgent
    if (!isTuiAgent(agent)) {
      return failUnconfirmed('launch', `Unsupported Triad agent: ${agent}`)
    }
    const promptText = await readMentionPrompt(deps.threadStore, dispatch)
    const existingSessionId = deps.liveBus.getMentionSessionId(dispatch.threadId, agent)
    const host = deps.getFollowUpHost()
    if (existingSessionId !== null && host !== null) {
      return sendTriadFollowUpTurn({
        host,
        sessionId: existingSessionId,
        callerKey: deps.callerKey ?? 'triad-studio',
        operationId: toTriadHostOperationId(dispatch.operationId),
        promptText,
        attemptCount: 0
      })
    }
    const projectId = await deps.resolveThreadProjectId(dispatch.threadId)
    if (projectId === null) {
      return failUnconfirmed('launch', 'No project is associated with the Triad thread.')
    }
    const target = await deps.resolveWorktreeTarget({ projectId })
    if (target === null) {
      return failUnconfirmed('launch', 'No active worktree available for Triad live launch.')
    }
    const ensured = await ensurer.ensureWorktree({
      target,
      policy: 'shared',
      scopeKey: `thread:${dispatch.threadId}:${target.projectId}`,
      name: `triad-thread-${dispatch.threadId}`,
      competitorId: `thread-${dispatch.threadId}`,
      agent
    })
    if (!ensured.ok) {
      return failUnconfirmed('launch', ensured.message)
    }
    const runtime = deps.getDeliveryRuntime()
    if (runtime === null) {
      return failUnconfirmed('launch', 'Orca runtime is not ready.')
    }
    const baseFactory = deps.createSurfaceFactory(toTriadHostOperationId(dispatch.operationId))
    if (baseFactory === null) {
      return failUnconfirmed('launch', 'Agent launch surfaces are unavailable.')
    }
    const capture: { value: TriadSurfaceCapture | null } = { value: null }
    const surfaces = wrapSurfaceFactoryWithCapture(baseFactory, capture)
    const outcome = await deliverTriadInitialTurn({
      runtime,
      worktreeId: ensured.worktreeId,
      agent,
      promptText,
      operationId: dispatch.operationId,
      attemptCount: 0,
      surfaces
    })
    if (capture.value?.kind === 'structured') {
      deps.liveBus.bindSession(capture.value.sessionId, {
        kind: 'thread-mention',
        threadId: dispatch.threadId,
        agent,
        operationId: dispatch.operationId
      })
    }
    return outcome
  }

  return { runDagNode, deliverMentionTarget }
}
