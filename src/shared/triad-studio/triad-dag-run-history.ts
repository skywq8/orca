import type { TriadDagTemplate } from './triad-dag-contract'
import type { TriadDeliveryStatus } from './triad-delivery-outcome'
import type { TriadDagNodeRuntimePayload } from './triad-phase2-channels'
import { decodeUnknownDagTemplate } from './triad-playbook-meta'
import type { TriadLoopEdgeCountMap } from './triad-workflow-graph'
import type { TriadStageStatus } from './triad-types'
export const TRIAD_DAG_RUN_HISTORY_VERSION = 1 as const
export const TRIAD_DAG_RUN_HISTORY_MAX_RECORDS = 50 as const
export const TRIAD_DAG_RUN_GOAL_MAX_CHARS = 4000 as const
export type DagRunGuardResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: string; message: string }
export type TriadDagRunStatus = 'running' | 'paused' | 'completed' | 'failed'
export type TriadDagRunRecord = {
  version: typeof TRIAD_DAG_RUN_HISTORY_VERSION
  runId: string
  projectId?: string
  templateId: string
  templateName: string
  templateSnapshot: TriadDagTemplate
  runGoal: string
  status: TriadDagRunStatus
  states: TriadDagNodeRuntimePayload[]
  nodeSummaries: Record<string, string>
  nodeWorktreeIds: Record<string, string>
  nodeSessionIds: Record<string, string>
  loopCounts: TriadLoopEdgeCountMap
  durationsMs: Record<string, number>
  createdAt: number
  updatedAt: number
}
const STAGE_STATUS_RE = /^(pending|running|awaiting_gate|completed|failed|cancelled)$/
const DELIVERY_STATUS_RE =
  /^(journaled|queued|pending-timeout|not-delivered|unconfirmed|refused|cancelled|handed-to-terminal)$/
const invalid = <T>(code: string): DagRunGuardResult<T> => ({ ok: false, code, message: code })
const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' &&
  value !== null &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
const isStageStatus = (value: unknown): value is TriadStageStatus =>
  typeof value === 'string' && STAGE_STATUS_RE.test(value)
const isDeliveryStatus = (value: unknown): value is TriadDeliveryStatus =>
  typeof value === 'string' && DELIVERY_STATUS_RE.test(value)
const isFiniteTime = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value)
const truncateCodePoints = (value: string, max: number): string =>
  Array.from(value).slice(0, max).join('')
export function deriveTriadDagRunStatus(
  template: TriadDagTemplate,
  states: readonly TriadDagNodeRuntimePayload[]
): TriadDagRunStatus {
  if (template.nodes.length === 0) {
    return 'paused'
  }
  const byId = new Map(states.map((state) => [state.nodeId, state]))
  const statuses = template.nodes.map((node) => byId.get(node.id)?.status ?? 'pending')
  if (statuses.some((status) => status === 'running')) {
    return 'running'
  }
  if (statuses.some((status) => status === 'awaiting_gate')) {
    return 'paused'
  }
  if (statuses.every((status) => status === 'completed')) {
    return 'completed'
  }
  if (statuses.some((status) => status === 'failed' || status === 'cancelled')) {
    return 'failed'
  }
  return 'paused'
}
const readText = (value: unknown, fallback = ''): string | null => {
  if (value === undefined) {
    return fallback
  }
  if (typeof value !== 'string') {
    return null
  }
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : fallback
}
function decodeState(raw: unknown): DagRunGuardResult<TriadDagNodeRuntimePayload> {
  if (!isPlainObject(raw)) {
    return invalid('dag_run_invalid_state')
  }
  const { nodeId, status, attemptCount, deliveryStatus } = raw
  if (
    typeof nodeId !== 'string' ||
    nodeId.trim().length === 0 ||
    !isStageStatus(status) ||
    typeof attemptCount !== 'number' ||
    !Number.isInteger(attemptCount) ||
    attemptCount < 0
  ) {
    return invalid('dag_run_invalid_state')
  }
  if (deliveryStatus !== undefined && !isDeliveryStatus(deliveryStatus)) {
    return invalid('dag_run_invalid_state')
  }
  const operationId = readText(raw.operationId)
  const reason = readText(raw.reason)
  if (operationId === null || reason === null) {
    return invalid('dag_run_invalid_state')
  }
  return {
    ok: true,
    value: {
      nodeId: nodeId.trim(),
      status,
      attemptCount,
      ...(deliveryStatus !== undefined ? { deliveryStatus } : {}),
      ...(operationId.length > 0 ? { operationId } : {}),
      ...(reason.length > 0 ? { reason } : {})
    }
  }
}
const decodeMap = <T>(
  raw: unknown,
  decodeValue: (value: unknown) => T | null,
  code: string
): DagRunGuardResult<Record<string, T>> => {
  if (!isPlainObject(raw)) {
    return invalid(code)
  }
  const pairs: [string, T][] = []
  for (const [key, value] of Object.entries(raw)) {
    const decoded = decodeValue(value)
    if (decoded === null) {
      return invalid(code)
    }
    pairs.push([key, decoded])
  }
  return { ok: true, value: Object.fromEntries(pairs) }
}
const mapString = (value: unknown): string | null => (typeof value === 'string' ? value : null)
const mapDuration = (value: unknown): number | null =>
  isFiniteTime(value) && value >= 0 ? value : null
const mapCount = (value: unknown): number | null =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null
export function normalizeTriadDagRunRecord(raw: unknown): DagRunGuardResult<TriadDagRunRecord> {
  if (!isPlainObject(raw)) {
    return invalid('dag_run_invalid_record')
  }
  if (typeof raw.version !== 'number') {
    return invalid('dag_run_invalid_record')
  }
  if (raw.version !== TRIAD_DAG_RUN_HISTORY_VERSION) {
    return invalid('dag_run_unsupported_version')
  }
  if (typeof raw.runId !== 'string' || raw.runId.trim().length === 0) {
    return invalid('dag_run_invalid_run_id')
  }
  const rawProjectId = raw.projectId
  if (rawProjectId !== undefined && typeof rawProjectId !== 'string') {
    return invalid('dag_run_invalid_project_id')
  }
  const projectId = typeof rawProjectId === 'string' ? rawProjectId.trim() : ''
  const decodedTemplate = decodeUnknownDagTemplate(raw.templateSnapshot)
  if (!decodedTemplate.ok) {
    return { ok: false, code: decodedTemplate.code, message: decodedTemplate.message }
  }
  const template = decodedTemplate.value
  const templateId = readText(raw.templateId, template.id)
  const templateName = readText(raw.templateName, template.name)
  if (templateId === null || templateName === null) {
    return invalid('dag_run_invalid_template_meta')
  }
  const rawGoal = raw.runGoal ?? ''
  if (typeof rawGoal !== 'string') {
    return invalid('dag_run_invalid_goal')
  }
  const runGoal = truncateCodePoints(rawGoal, TRIAD_DAG_RUN_GOAL_MAX_CHARS)
  if (!Array.isArray(raw.states)) {
    return invalid('dag_run_invalid_states')
  }
  const stateById = new Map<string, TriadDagNodeRuntimePayload>()
  for (const item of raw.states) {
    const decoded = decodeState(item)
    if (!decoded.ok) {
      return decoded
    }
    stateById.set(decoded.value.nodeId, decoded.value)
  }
  const states = [...stateById.values()]
  const nodeSummaries = decodeMap(raw.nodeSummaries, mapString, 'dag_run_invalid_node_summaries')
  if (!nodeSummaries.ok) {
    return nodeSummaries
  }
  const nodeWorktreeIds = decodeMap(
    raw.nodeWorktreeIds,
    mapString,
    'dag_run_invalid_node_worktree_ids'
  )
  if (!nodeWorktreeIds.ok) {
    return nodeWorktreeIds
  }
  const nodeSessionIds = decodeMap(
    raw.nodeSessionIds,
    mapString,
    'dag_run_invalid_node_session_ids'
  )
  if (!nodeSessionIds.ok) {
    return nodeSessionIds
  }
  const loopCounts = decodeMap(raw.loopCounts, mapCount, 'dag_run_invalid_loop_counts')
  if (!loopCounts.ok) {
    return loopCounts
  }
  const durationsMs = decodeMap(raw.durationsMs, mapDuration, 'dag_run_invalid_durations_ms')
  if (!durationsMs.ok) {
    return durationsMs
  }
  const { createdAt, updatedAt } = raw
  if (!isFiniteTime(createdAt) || !isFiniteTime(updatedAt)) {
    return invalid('dag_run_invalid_timestamp')
  }
  const record: TriadDagRunRecord = {
    version: TRIAD_DAG_RUN_HISTORY_VERSION,
    runId: raw.runId.trim(),
    ...(projectId.length > 0 ? { projectId } : {}),
    templateId,
    templateName,
    templateSnapshot: template,
    runGoal,
    status: deriveTriadDagRunStatus(template, states),
    states,
    nodeSummaries: nodeSummaries.value,
    nodeWorktreeIds: nodeWorktreeIds.value,
    nodeSessionIds: nodeSessionIds.value,
    loopCounts: loopCounts.value,
    durationsMs: durationsMs.value,
    createdAt,
    updatedAt
  }
  return { ok: true, value: record }
}
export function upsertTriadDagRunHistory(
  records: readonly TriadDagRunRecord[],
  incoming: TriadDagRunRecord,
  limit: number = TRIAD_DAG_RUN_HISTORY_MAX_RECORDS
): TriadDagRunRecord[] {
  const byId = new Map<string, TriadDagRunRecord>()
  for (const record of records) {
    byId.set(record.runId, { ...record })
  }
  byId.set(incoming.runId, { ...incoming })
  const cap = Number.isInteger(limit) && limit > 0 ? limit : TRIAD_DAG_RUN_HISTORY_MAX_RECORDS
  return [...byId.values()]
    .sort((a, b) => b.updatedAt - a.updatedAt || (a.runId < b.runId ? -1 : 1))
    .slice(0, cap)
}
function clonePreservedState(
  nodeId: string,
  state: TriadDagNodeRuntimePayload
): TriadDagNodeRuntimePayload {
  return { ...state, nodeId }
}
export function prepareTriadDagResumeStates(
  template: TriadDagTemplate,
  states: readonly TriadDagNodeRuntimePayload[]
): TriadDagNodeRuntimePayload[] {
  const byId = new Map(states.map((state) => [state.nodeId, state]))
  return template.nodes.map((node) => {
    const state = byId.get(node.id)
    if (state === undefined) {
      return { nodeId: node.id, status: 'pending', attemptCount: 0 }
    }
    if (state.status === 'completed' || state.status === 'awaiting_gate') {
      return clonePreservedState(node.id, state)
    }
    if (state.status === 'failed' || state.status === 'cancelled' || state.status === 'running') {
      return { nodeId: node.id, status: 'pending', attemptCount: state.attemptCount + 1 }
    }
    return { nodeId: node.id, status: 'pending', attemptCount: state.attemptCount }
  })
}
export function deriveConfirmedFinishedNodes(
  states: readonly TriadDagNodeRuntimePayload[]
): Record<string, string> {
  const pairs: [string, string][] = []
  for (const state of states) {
    if (state.status !== 'completed') {
      continue
    }
    const operationId = (state.operationId ?? '').trim()
    pairs.push([state.nodeId, operationId.length > 0 ? operationId : 'done'])
  }
  return Object.fromEntries(pairs)
}
