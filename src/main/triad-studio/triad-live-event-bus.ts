import type { AgentJournalTurnOutcome } from '../../shared/agent-status/lifecycle/agent-turn-outcome'
import type { AgentSessionFailureFact } from '../../shared/agent-session/failures/agent-session-failure'
import type { AgentSessionTurnCompletionEvent } from '../../shared/agent-session/view/agent-session-turn-completion-wire'
import type { TriadDagTemplate } from '../../shared/triad-studio/triad-dag-contract'
import type { TriadDeliveryStatus } from '../../shared/triad-studio/triad-delivery-outcome'
import {
  isTriadLiveEventFrame,
  truncateTriadSummary,
  type TriadLiveDagNodeFrame,
  type TriadLiveEventFrame,
  type TriadUpstreamNodeSummary
} from '../../shared/triad-studio/triad-live-events'
import type { TriadThreadMessage } from '../../shared/triad-studio/triad-mention-contract'
import { toSafeReplyMessageId } from './triad-host-operation-id'
import type { TriadThreadStore } from './triad-thread-store'

export type TriadDagSessionBinding = {
  kind: 'dag-node'
  runId: string
  nodeId: string
  label: string
  attemptCount: number
  operationId?: string
  worktreeId?: string
  deliveryStatus?: TriadDeliveryStatus
}

export type TriadMentionSessionBinding = {
  kind: 'thread-mention'
  threadId: string
  agent: string
  operationId: string
}

export type TriadLiveSessionBinding = TriadDagSessionBinding | TriadMentionSessionBinding

export type TriadTurnCompletionHost = {
  subscribeTurnCompletions: (subscriber: {
    id: string
    emit: (event: AgentSessionTurnCompletionEvent) => void
    onClosed?: (sessionId: string) => void
  }) => () => void
}

export type TriadLiveSessionBridgeDeps = {
  getHost: () => TriadTurnCompletionHost | null
  onHostChanged: (listener: () => void) => () => void
  emit: (frame: TriadLiveEventFrame) => void
  readLatestAssistantText: (sessionId: string) => Promise<string | null>
  threadStore: Pick<TriadThreadStore, 'appendMessage'>
  now?: () => number
}

export type TriadManualNodeCompletionInput = {
  runId: string
  nodeId: string
  summary?: string
  operationId?: string
  worktreeId?: string
}

export type TriadDagNodeUpdateInput = Omit<TriadLiveDagNodeFrame, 'kind' | 'seq' | 'timestamp'>

export type TriadLiveSessionBridge = {
  start: () => void
  dispose: () => void
  bindSession: (sessionId: string, binding: TriadLiveSessionBinding) => void
  unbindSession: (sessionId: string) => void
  getMentionSessionId: (threadId: string, agent: string) => string | null
  publishFrame: (frame: TriadLiveEventFrame) => boolean
  emitDagNodeUpdate: (input: TriadDagNodeUpdateInput) => boolean
  emitDelta: (input: { sessionId: string; text: string }) => boolean
  recordNodeSummary: (runId: string, nodeId: string, summary: string) => void
  getNodeSummary: (runId: string, nodeId: string) => string | null
  collectUpstreamSummaries: (
    runId: string,
    template: TriadDagTemplate,
    nodeId: string
  ) => TriadUpstreamNodeSummary[]
  markManualNodeCompleted: (input: TriadManualNodeCompletionInput) => boolean
  registerRunTemplate: (runId: string, template: TriadDagTemplate) => void
  getRunTemplate: (runId: string) => TriadDagTemplate | null
}

const KEY_SEPARATOR = '\u0000'
const SUBSCRIBER_ID = 'triad-live-event-bridge'

const nodeKey = (runId: string, nodeId: string): string => `${runId}${KEY_SEPARATOR}${nodeId}`
const mentionKey = (threadId: string, agent: string): string =>
  `${threadId}${KEY_SEPARATOR}${agent.toLowerCase()}`

// oxfmt-ignore
const TURN_OUTCOME_STATUS: Record<AgentJournalTurnOutcome, 'completed' | 'failed' | 'cancelled'> = { success: 'completed', failure: 'failed', cancellation: 'cancelled', superseded: 'cancelled' }

export function mapTurnOutcomeToStageStatus(
  outcome: AgentJournalTurnOutcome
): 'completed' | 'failed' | 'cancelled' {
  return TURN_OUTCOME_STATUS[outcome]
}

const failureReason = (failure: AgentSessionFailureFact | undefined): string | undefined =>
  failure?.detail?.text.trim() || failure?.kind

export function createTriadLiveSessionBridge(
  deps: TriadLiveSessionBridgeDeps
): TriadLiveSessionBridge {
  const now = deps.now ?? (() => Date.now())
  const bindings = new Map<string, TriadLiveSessionBinding>()
  const nodeSummaries = new Map<string, string>()
  const mentionSessions = new Map<string, string>()
  const runTemplates = new Map<string, TriadDagTemplate>()
  let seq = 0
  let hostUnsubscribe: (() => void) | null = null
  let hostChangedUnsubscribe: (() => void) | null = null

  const frameHeader = () => ({ seq: (seq += 1), timestamp: now() })

  const publishFrame = (frame: TriadLiveEventFrame): boolean => {
    if (
      !isTriadLiveEventFrame(frame) ||
      (frame.kind === 'thread-reply-appended' && frame.message.threadId !== frame.threadId)
    ) {
      return false
    }
    deps.emit(frame)
    return true
  }

  const emitDagNodeUpdate = (input: TriadDagNodeUpdateInput): boolean =>
    publishFrame({ ...input, kind: 'dag-node-updated', ...frameHeader() })

  const unbindSession = (sessionId: string): void => {
    const binding = bindings.get(sessionId)
    bindings.delete(sessionId)
    if (binding?.kind !== 'thread-mention') {
      return
    }
    const key = mentionKey(binding.threadId, binding.agent)
    if (mentionSessions.get(key) === sessionId) {
      mentionSessions.delete(key)
    }
  }

  const handleCompletion = async (event: AgentSessionTurnCompletionEvent): Promise<void> => {
    if (event.type !== 'completion') {
      return
    }
    const completion = event.completion
    const binding = bindings.get(completion.sessionId)
    if (binding === undefined) {
      return
    }
    if (binding.kind === 'dag-node') {
      unbindSession(completion.sessionId)
    }
    const latest = await deps.readLatestAssistantText(completion.sessionId).catch(() => null)
    const summary = latest === null ? '' : truncateTriadSummary(latest)
    if (binding.kind === 'dag-node') {
      if (summary.length > 0) {
        nodeSummaries.set(nodeKey(binding.runId, binding.nodeId), summary)
      }
      const reason =
        completion.outcome === 'failure' ? failureReason(completion.failure) : undefined
      publishFrame({
        ...binding,
        kind: 'dag-node-updated',
        ...frameHeader(),
        status: mapTurnOutcomeToStageStatus(completion.outcome),
        sessionId: completion.sessionId,
        ...(reason !== undefined ? { reason } : {}),
        ...(summary.length > 0 ? { summary } : {})
      })
      return
    }
    if (summary.length === 0) {
      return
    }
    const message: TriadThreadMessage = {
      id: toSafeReplyMessageId(completion.turnId),
      threadId: binding.threadId,
      role: 'agent',
      author: binding.agent,
      content: summary,
      mentions: [],
      dispatches: [],
      createdAt: completion.completedAt
    }
    const appended = await deps.threadStore.appendMessage(message).catch(() => null)
    if (appended === null || !appended.ok) {
      console.warn(
        '[triad-live] thread reply drop:',
        appended === null ? 'append_failed' : appended.code
      )
      return
    }
    publishFrame({
      kind: 'thread-reply-appended',
      ...frameHeader(),
      threadId: binding.threadId,
      message
    })
  }

  const handleClosed = (sessionId: string): void => {
    const binding = bindings.get(sessionId)
    if (binding === undefined) {
      return
    }
    if (binding.kind === 'dag-node') {
      publishFrame({
        ...binding,
        kind: 'dag-node-updated',
        ...frameHeader(),
        status: 'failed',
        reason: 'Session closed before completing the turn.'
      })
    }
    unbindSession(sessionId)
  }

  const attachToCurrentHost = (): void => {
    hostUnsubscribe?.()
    hostUnsubscribe = null
    const host = deps.getHost()
    if (host === null) {
      return
    }
    hostUnsubscribe = host.subscribeTurnCompletions({
      id: SUBSCRIBER_ID,
      emit: (event) => void handleCompletion(event),
      onClosed: handleClosed
    })
  }

  const bindSession = (sessionId: string, binding: TriadLiveSessionBinding): void => {
    bindings.set(sessionId, binding)
    if (binding.kind === 'thread-mention') {
      mentionSessions.set(mentionKey(binding.threadId, binding.agent), sessionId)
    }
  }

  const getMentionSessionId = (threadId: string, agent: string): string | null =>
    mentionSessions.get(mentionKey(threadId, agent)) ?? null

  const registerRunTemplate = (runId: string, template: TriadDagTemplate): void => {
    runTemplates.set(runId, template)
  }

  const getRunTemplate = (runId: string): TriadDagTemplate | null => runTemplates.get(runId) ?? null

  const emitDelta = (input: { sessionId: string; text: string }): boolean => {
    const binding = bindings.get(input.sessionId)
    return publishFrame({
      kind: 'agent-output-delta',
      ...frameHeader(),
      sessionId: input.sessionId,
      text: input.text,
      ...(binding?.kind === 'dag-node' ? { runId: binding.runId, nodeId: binding.nodeId } : {}),
      ...(binding?.kind === 'thread-mention' ? { threadId: binding.threadId } : {})
    })
  }

  const recordNodeSummary = (runId: string, nodeId: string, summary: string): void => {
    const truncated = truncateTriadSummary(summary)
    if (truncated.length === 0) {
      return
    }
    nodeSummaries.set(nodeKey(runId, nodeId), truncated)
  }

  const getNodeSummary = (runId: string, nodeId: string): string | null =>
    nodeSummaries.get(nodeKey(runId, nodeId)) ?? null

  const collectUpstreamSummaries = (
    runId: string,
    template: TriadDagTemplate,
    nodeId: string
  ): TriadUpstreamNodeSummary[] => {
    const target = template.nodes.find((node) => node.id === nodeId)
    if (target === undefined) {
      return []
    }
    const summaries: TriadUpstreamNodeSummary[] = []
    for (const dependencyId of target.dependsOn) {
      const summary = nodeSummaries.get(nodeKey(runId, dependencyId))
      if (summary === undefined || summary.length === 0) {
        continue
      }
      const dependency = template.nodes.find((node) => node.id === dependencyId)
      summaries.push({ nodeId: dependencyId, label: dependency?.label ?? dependencyId, summary })
    }
    return summaries
  }

  const markManualNodeCompleted = (input: TriadManualNodeCompletionInput): boolean => {
    const summary = input.summary === undefined ? undefined : truncateTriadSummary(input.summary)
    if (summary !== undefined && summary.length > 0) {
      nodeSummaries.set(nodeKey(input.runId, input.nodeId), summary)
    }
    return publishFrame({
      kind: 'dag-node-updated',
      ...frameHeader(),
      runId: input.runId,
      nodeId: input.nodeId,
      status: 'completed',
      attemptCount: 1,
      deliveryStatus: 'handed-to-terminal',
      ...(input.operationId !== undefined ? { operationId: input.operationId } : {}),
      ...(input.worktreeId !== undefined ? { worktreeId: input.worktreeId } : {}),
      ...(summary !== undefined && summary.length > 0 ? { summary } : {})
    })
  }

  const start = (): void => {
    if (hostChangedUnsubscribe !== null) {
      return
    }
    attachToCurrentHost()
    hostChangedUnsubscribe = deps.onHostChanged(attachToCurrentHost)
  }

  const dispose = (): void => {
    hostUnsubscribe?.()
    hostUnsubscribe = null
    hostChangedUnsubscribe?.()
    hostChangedUnsubscribe = null
  }

  // oxfmt-ignore
  return { start, dispose, bindSession, unbindSession, getMentionSessionId, publishFrame, emitDagNodeUpdate, emitDelta, recordNodeSummary, getNodeSummary, collectUpstreamSummaries, markManualNodeCompleted, registerRunTemplate, getRunTemplate }
}
