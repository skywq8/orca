import type { TriadDeliveryStatus } from './triad-delivery-outcome'
import type {
  TriadThreadMessage,
  TriadThreadMessageRole,
  TriadThreadTargetDispatch
} from './triad-mention-contract'
import type { TriadDagNodeRuntimePayload } from './triad-phase2-channels'
import type { TriadStageStatus } from './triad-types'

export const TRIAD_LIVE_EVENT_CHANNEL = 'triad:liveEvent' as const
export const TRIAD_LIVE_SUMMARY_MAX_CHARS = 2_000 as const

export type TriadUpstreamNodeSummary = {
  nodeId: string
  label: string
  summary: string
}

export type TriadLiveDagNodeFrame = {
  kind: 'dag-node-updated'
  seq: number
  timestamp: number
  runId: string
} & TriadDagNodeRuntimePayload & {
    sessionId?: string
    worktreeId?: string
    summary?: string
  }

export type TriadLiveThreadReplyFrame = {
  kind: 'thread-reply-appended'
  seq: number
  timestamp: number
  threadId: string
  message: TriadThreadMessage
}

export type TriadLiveAgentOutputFrame = {
  kind: 'agent-output-delta'
  seq: number
  timestamp: number
  sessionId: string
  runId?: string
  nodeId?: string
  threadId?: string
  text: string
}

export type TriadLiveEventFrame =
  | TriadLiveDagNodeFrame
  | TriadLiveThreadReplyFrame
  | TriadLiveAgentOutputFrame

const STAGE_STATUSES: ReadonlySet<string> = new Set<TriadStageStatus>([
  'pending',
  'running',
  'awaiting_gate',
  'completed',
  'failed',
  'cancelled'
])

const DELIVERY_STATUSES: ReadonlySet<string> = new Set<TriadDeliveryStatus>([
  'journaled',
  'queued',
  'handed-to-terminal',
  'pending-timeout',
  'not-delivered',
  'unconfirmed',
  'refused',
  'cancelled'
])

const MESSAGE_ROLES: ReadonlySet<string> = new Set<TriadThreadMessageRole>([
  'user',
  'agent',
  'system'
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

function isOptionalString(value: unknown): value is string | undefined {
  return value === undefined || typeof value === 'string'
}

function isStageStatus(value: unknown): value is TriadStageStatus {
  return typeof value === 'string' && STAGE_STATUSES.has(value)
}

function isDeliveryStatus(value: unknown): value is TriadDeliveryStatus {
  return typeof value === 'string' && DELIVERY_STATUSES.has(value)
}

function isMessageRole(value: unknown): value is TriadThreadMessageRole {
  return typeof value === 'string' && MESSAGE_ROLES.has(value)
}

function isThreadTargetDispatch(value: unknown): value is TriadThreadTargetDispatch {
  if (!isRecord(value)) {
    return false
  }
  return (
    typeof value.operationId === 'string' &&
    typeof value.targetAgent === 'string' &&
    value.mode === 'parallel' &&
    isDeliveryStatus(value.status)
  )
}

function isThreadMessage(value: unknown): value is TriadThreadMessage {
  if (!isRecord(value)) {
    return false
  }
  if (
    typeof value.id !== 'string' ||
    typeof value.threadId !== 'string' ||
    typeof value.author !== 'string' ||
    typeof value.content !== 'string' ||
    !isMessageRole(value.role)
  ) {
    return false
  }
  if (
    !Array.isArray(value.mentions) ||
    !value.mentions.every((entry) => typeof entry === 'string')
  ) {
    return false
  }
  if (!Array.isArray(value.dispatches) || !value.dispatches.every(isThreadTargetDispatch)) {
    return false
  }
  return isFiniteNumber(value.createdAt)
}

function isDagNodeUpdatedFrame(payload: Record<string, unknown>): boolean {
  if (typeof payload.runId !== 'string' || typeof payload.nodeId !== 'string') {
    return false
  }
  if (!isStageStatus(payload.status) || !isNonNegativeInteger(payload.attemptCount)) {
    return false
  }
  if (payload.deliveryStatus !== undefined && !isDeliveryStatus(payload.deliveryStatus)) {
    return false
  }
  return (
    isOptionalString(payload.operationId) &&
    isOptionalString(payload.reason) &&
    isOptionalString(payload.sessionId) &&
    isOptionalString(payload.worktreeId) &&
    isOptionalString(payload.summary)
  )
}

function isThreadReplyFrame(payload: Record<string, unknown>): boolean {
  return typeof payload.threadId === 'string' && isThreadMessage(payload.message)
}

function isAgentOutputFrame(payload: Record<string, unknown>): boolean {
  return (
    typeof payload.sessionId === 'string' &&
    typeof payload.text === 'string' &&
    isOptionalString(payload.runId) &&
    isOptionalString(payload.nodeId) &&
    isOptionalString(payload.threadId)
  )
}

export function truncateTriadSummary(
  text: string,
  maxChars: number = TRIAD_LIVE_SUMMARY_MAX_CHARS
): string {
  const trimmed = text.trim()
  if (trimmed.length === 0) {
    return ''
  }
  const limit = Number.isFinite(maxChars) && maxChars > 0 ? maxChars : TRIAD_LIVE_SUMMARY_MAX_CHARS
  const chars = Array.from(trimmed)
  if (chars.length <= limit) {
    return trimmed
  }
  if (limit === 1) {
    return '…'
  }
  return `${chars.slice(0, limit - 1).join('')}…`
}

export function buildDownstreamDagPrompt(params: {
  basePrompt: string
  upstreamSummaries: readonly TriadUpstreamNodeSummary[]
  maxSummaryChars?: number
}): string {
  const basePrompt = params.basePrompt.trim()
  const sections: string[] = []
  for (const upstream of params.upstreamSummaries) {
    const summary = truncateTriadSummary(upstream.summary, params.maxSummaryChars)
    if (summary.length === 0) {
      continue
    }
    sections.push(`[${upstream.label} (${upstream.nodeId})]\n${summary}`)
  }
  if (sections.length === 0) {
    return basePrompt
  }
  return `Upstream context:\n${sections.join('\n\n')}\n\nTask:\n${basePrompt}`
}

export function projectDagNodeRuntimeFromLiveFrame(
  frame: TriadLiveDagNodeFrame
): TriadDagNodeRuntimePayload {
  const runtime: TriadDagNodeRuntimePayload = {
    nodeId: frame.nodeId,
    status: frame.status,
    attemptCount: frame.attemptCount
  }
  if (frame.deliveryStatus !== undefined) {
    runtime.deliveryStatus = frame.deliveryStatus
  }
  if (frame.operationId !== undefined) {
    runtime.operationId = frame.operationId
  }
  if (frame.reason !== undefined) {
    runtime.reason = frame.reason
  }
  return runtime
}

export function isTriadLiveEventFrame(payload: unknown): payload is TriadLiveEventFrame {
  if (!isRecord(payload)) {
    return false
  }
  if (!isFiniteNumber(payload.seq) || !isFiniteNumber(payload.timestamp)) {
    return false
  }
  switch (payload.kind) {
    case 'dag-node-updated':
      return isDagNodeUpdatedFrame(payload)
    case 'thread-reply-appended':
      return isThreadReplyFrame(payload)
    case 'agent-output-delta':
      return isAgentOutputFrame(payload)
    default:
      return false
  }
}
