import type { TriadDagNode, TriadDagNodeRuntimeState, TriadDagTemplate } from './triad-dag-contract'
import type { TriadGuardResult } from './triad-types'

export const TRIAD_LOOP_MAX_ITERATIONS_MIN = 1 as const
export const TRIAD_LOOP_MAX_ITERATIONS_CAP = 3 as const
export const TRIAD_LOOP_DEFAULT_MAX_ITERATIONS = 2 as const

export type TriadNodePosition = { x: number; y: number }

export type TriadLoopEdgeCondition = 'manual' | 'on-reject' | 'on-failure'

export type TriadDagLoopEdge = {
  id: string
  fromNodeId: string
  toNodeId: string
  condition: TriadLoopEdgeCondition
  maxIterations: number
}

export type TriadLoopEdgeCountMap = Record<string, number>

export type TriadLoopReworkResult = {
  states: TriadDagNodeRuntimeState[]
  loopCounts: TriadLoopEdgeCountMap
  resetNodeIds: string[]
}

type WorkflowGuardResult<T> = { ok: true; value: T } | { ok: false; code: string; message: string }

function invalid<T>(code: string, message: string): WorkflowGuardResult<T> {
  return { ok: false, code, message }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const prototype: unknown = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function isPlainEdgeArray(value: unknown): value is Record<string, unknown>[] {
  if (!Array.isArray(value)) {
    return false
  }
  return value.every((item: unknown) => isPlainObject(item))
}

function isLoopEdgeCondition(value: unknown): value is TriadLoopEdgeCondition {
  return value === 'manual' || value === 'on-reject' || value === 'on-failure'
}

const trim = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')

function buildNodeIndex(nodes: readonly TriadDagNode[]) {
  const byId = new Map(nodes.map((node) => [node.id.trim(), node]))
  const dependents = new Map(
    nodes.map((node): [string, string[]] => [
      node.id.trim(),
      nodes
        .filter((candidate) => candidate.dependsOn.some((id) => id.trim() === node.id.trim()))
        .map((candidate) => candidate.id.trim())
    ])
  )
  return { byId, dependents }
}

function hasAncestor(
  byId: ReadonlyMap<string, TriadDagNode>,
  ancestorId: string,
  descendantId: string,
  seen = new Set<string>()
): boolean {
  if (seen.has(descendantId)) {
    return false
  }
  seen.add(descendantId)
  const node = byId.get(descendantId)
  if (node === undefined) {
    return false
  }
  return node.dependsOn.some((rawDependency) => {
    const dependency = rawDependency.trim()
    return dependency === ancestorId || hasAncestor(byId, ancestorId, dependency, seen)
  })
}

export function normalizeOptionalTrimmedString(
  value: unknown,
  fieldName: string
): WorkflowGuardResult<string | undefined> {
  if (value === undefined) {
    return { ok: true, value: undefined }
  }
  if (typeof value !== 'string') {
    return invalid('dag_invalid_node_field', `${fieldName} must be a string.`)
  }
  const trimmed = value.trim()
  return { ok: true, value: trimmed.length === 0 ? undefined : trimmed }
}

export function validateTriadNodePosition(
  value: unknown,
  nodeId: string
): WorkflowGuardResult<TriadNodePosition | undefined> {
  if (value === undefined) {
    return { ok: true, value: undefined }
  }
  if (!isPlainObject(value)) {
    return invalid('dag_invalid_node_position', `Invalid position for node ${nodeId}.`)
  }
  const { x, y } = value
  if (
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    !Number.isFinite(x) ||
    !Number.isFinite(y)
  ) {
    return invalid('dag_invalid_node_position', `Invalid position for node ${nodeId}.`)
  }
  return { ok: true, value: { x, y } }
}

export function validateTriadLoopEdges(
  nodes: readonly TriadDagNode[],
  loopEdges: unknown
): TriadGuardResult<TriadDagLoopEdge[]> {
  if (!isPlainEdgeArray(loopEdges)) {
    return invalid('dag_invalid_loop_edges', 'Loop edges must be an array of objects.')
  }
  const { byId } = buildNodeIndex(nodes)
  const edgeIds = new Set<string>()
  const normalized: TriadDagLoopEdge[] = []
  for (const rawEdge of loopEdges) {
    const id = trim(rawEdge.id)
    if (id.length === 0) {
      return invalid('dag_empty_loop_edge_id', 'Loop edge id is required.')
    }
    if (edgeIds.has(id)) {
      return invalid('dag_duplicate_loop_edge_id', `Duplicate loop edge id: ${id}`)
    }
    edgeIds.add(id)
    const fromNodeId = trim(rawEdge.fromNodeId)
    const toNodeId = trim(rawEdge.toNodeId)
    if (fromNodeId.length === 0 || toNodeId.length === 0) {
      return invalid('dag_empty_loop_endpoint', `Loop edge ${id} needs both endpoints.`)
    }
    if (fromNodeId === toNodeId) {
      return invalid('dag_self_loop_edge', `Loop edge ${id} cannot target itself.`)
    }
    if (!byId.has(fromNodeId) || !byId.has(toNodeId)) {
      return invalid('dag_unknown_loop_endpoint', `Loop edge ${id} references unknown nodes.`)
    }
    if (!hasAncestor(byId, toNodeId, fromNodeId)) {
      return invalid('dag_loop_not_ancestor', `Loop edge ${id} must target an upstream ancestor.`)
    }
    const maxIterations = rawEdge.maxIterations
    if (
      typeof maxIterations !== 'number' ||
      !Number.isInteger(maxIterations) ||
      maxIterations < TRIAD_LOOP_MAX_ITERATIONS_MIN ||
      maxIterations > TRIAD_LOOP_MAX_ITERATIONS_CAP
    ) {
      return invalid('dag_invalid_loop_max_iterations', 'Invalid loop iterations.')
    }
    const condition = rawEdge.condition
    if (!isLoopEdgeCondition(condition)) {
      return invalid('dag_invalid_loop_condition', `Loop edge ${id} has an invalid condition.`)
    }
    normalized.push({ id, fromNodeId, toNodeId, condition, maxIterations })
  }
  return { ok: true, value: normalized }
}

export function collectLoopReworkResetNodeIds(
  nodes: readonly TriadDagNode[],
  edge: Pick<TriadDagLoopEdge, 'fromNodeId' | 'toNodeId'>
): TriadGuardResult<string[]> {
  const { byId, dependents } = buildNodeIndex(nodes)
  const fromNodeId = edge.fromNodeId.trim()
  const toNodeId = edge.toNodeId.trim()
  if (!byId.has(fromNodeId) || !byId.has(toNodeId)) {
    return invalid('dag_unknown_loop_endpoint', 'Loop edge references unknown nodes.')
  }
  if (fromNodeId === toNodeId || !hasAncestor(byId, toNodeId, fromNodeId)) {
    return invalid('dag_loop_not_ancestor', 'Loop edge must target an upstream ancestor.')
  }
  const resetNodeIds: string[] = []
  const visited = new Set<string>()
  const queue = [toNodeId]
  for (let index = 0; index < queue.length; index += 1) {
    const nodeId = queue[index]
    if (nodeId === undefined || visited.has(nodeId)) {
      continue
    }
    visited.add(nodeId)
    resetNodeIds.push(nodeId)
    for (const dependent of dependents.get(nodeId) ?? []) {
      if (!visited.has(dependent)) {
        queue.push(dependent)
      }
    }
  }
  return { ok: true, value: resetNodeIds }
}

export function applyTriadLoopRework(params: {
  template: TriadDagTemplate
  edgeId: string
  states: readonly TriadDagNodeRuntimeState[]
  loopCounts: TriadLoopEdgeCountMap
}): TriadGuardResult<TriadLoopReworkResult> {
  const { template, edgeId, states, loopCounts } = params
  const edge = template.loopEdges?.find((item) => item.id === edgeId)
  if (edge === undefined) {
    return invalid('loop_edge_not_found', `Loop edge not found: ${edgeId}`)
  }
  const storedCount = Object.hasOwn(loopCounts, edgeId) ? loopCounts[edgeId] : undefined
  if (storedCount !== undefined && (!Number.isInteger(storedCount) || storedCount < 0)) {
    return invalid('dag_invalid_loop_count', `Invalid loop count for ${edgeId}.`)
  }
  const currentCount = storedCount === undefined ? 0 : storedCount
  if (currentCount >= edge.maxIterations) {
    return invalid('loop_limit_reached', `Loop edge ${edgeId} reached its iteration limit.`)
  }
  const resetResult = collectLoopReworkResetNodeIds(template.nodes, edge)
  if (!resetResult.ok) {
    return resetResult
  }
  const resetNodeIds = resetResult.value
  const resetSet = new Set(resetNodeIds)
  const deduped = new Map<string, TriadDagNodeRuntimeState>()
  for (const state of states) {
    deduped.set(state.nodeId, state)
  }
  for (const nodeId of resetNodeIds) {
    if (deduped.get(nodeId)?.status === 'running') {
      return invalid('loop_node_running', `Node ${nodeId} is running and cannot be reset.`)
    }
  }
  const nextStates: TriadDagNodeRuntimeState[] = []
  for (const state of deduped.values()) {
    if (!resetSet.has(state.nodeId)) {
      nextStates.push(state)
      continue
    }
    const attemptCount = state.status === 'pending' ? state.attemptCount : state.attemptCount + 1
    nextStates.push({ nodeId: state.nodeId, status: 'pending', attemptCount })
  }
  for (const nodeId of resetNodeIds) {
    if (!deduped.has(nodeId)) {
      nextStates.push({ nodeId, status: 'pending', attemptCount: 0 })
    }
  }
  const nextCounts = { ...loopCounts, [edgeId]: currentCount + 1 }
  return { ok: true, value: { states: nextStates, loopCounts: nextCounts, resetNodeIds } }
}
