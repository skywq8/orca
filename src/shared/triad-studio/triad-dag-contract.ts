import type { TriadGuardResult, TriadStageStatus } from './triad-types'
import {
  normalizeOptionalTrimmedString,
  validateTriadLoopEdges,
  validateTriadNodePosition
} from './triad-workflow-graph'
import type { TriadDagLoopEdge, TriadNodePosition } from './triad-workflow-graph'
import { validateTriadNodeExecutionFields } from './triad-project-binding'
import type { AgentPermissionChoice, AgentSessionInteractionMode } from './triad-project-binding'

export type { TriadDagLoopEdge, TriadNodePosition } from './triad-workflow-graph'

export const TRIAD_DAG_SCHEMA_VERSION = 1 as const
export const TRIAD_DAG_MAX_NODES = 12 as const
export const TRIAD_DAG_MIN_CONCURRENCY = 1 as const
export const TRIAD_DAG_DEFAULT_MAX_CONCURRENCY = 3 as const
export const TRIAD_DAG_MAX_CONCURRENCY = 3 as const
export const TRIAD_DAG_MAX_RETRIES_CAP = 1 as const

export type TriadDagNodeKind = 'agent' | 'gate'

export type TriadWorktreePolicy = 'isolated' | 'shared'

export const TRIAD_DEFAULT_WORKTREE_POLICY = 'isolated' as const

export function isTriadWorktreePolicy(value: unknown): value is TriadWorktreePolicy {
  return value === 'isolated' || value === 'shared'
}

export type TriadDagNode = {
  id: string
  label: string
  kind: TriadDagNodeKind
  agent?: string
  model?: string
  reasoningEffort?: string
  promptTemplate?: string
  roleLabel?: string
  position?: TriadNodePosition
  dependsOn: string[]
  gateBefore?: boolean
  maxRetries?: number
  worktreePolicy?: TriadWorktreePolicy
  permissionMode?: AgentPermissionChoice
  interactionMode?: AgentSessionInteractionMode
}

export type TriadDagTemplate = {
  version: typeof TRIAD_DAG_SCHEMA_VERSION
  id: string
  name: string
  maxConcurrency: number
  nodes: TriadDagNode[]
  loopEdges?: TriadDagLoopEdge[]
}

export type TriadDagValidatedResult = {
  template: TriadDagTemplate
  topologicalOrder: string[]
}

export type TriadDagNodeRuntimeState = {
  nodeId: string
  status: TriadStageStatus
  attemptCount: number
}

function invalid(code: string, message: string): TriadGuardResult<TriadDagValidatedResult> {
  return { ok: false, code, message }
}

function topologicalOrderOf(nodes: readonly TriadDagNode[]): string[] | null {
  const indegree = new Map<string, number>()
  const dependents = new Map<string, string[]>()
  for (const node of nodes) {
    indegree.set(node.id, node.dependsOn.length)
    dependents.set(node.id, [])
  }
  for (const node of nodes) {
    for (const dependency of node.dependsOn) {
      dependents.get(dependency)?.push(node.id)
    }
  }
  const queue: string[] = nodes.filter((node) => indegree.get(node.id) === 0).map((node) => node.id)
  const order: string[] = []
  for (const id of queue) {
    order.push(id)
    for (const dependent of dependents.get(id) ?? []) {
      const next = (indegree.get(dependent) ?? 0) - 1
      indegree.set(dependent, next)
      if (next === 0) {
        queue.push(dependent)
      }
    }
  }
  return order.length === nodes.length ? order : null
}

export function validateTriadDagTemplate(
  template: TriadDagTemplate
): TriadGuardResult<TriadDagValidatedResult> {
  if (template.version !== TRIAD_DAG_SCHEMA_VERSION) {
    return invalid(
      'dag_unsupported_version',
      `Unsupported DAG schema version: ${String(template.version)}`
    )
  }
  const id = template.id.trim()
  if (id.length === 0) {
    return invalid('dag_empty_id', 'DAG template id is required.')
  }
  const name = template.name.trim()
  if (name.length === 0) {
    return invalid('dag_empty_name', 'DAG template name is required.')
  }
  const { maxConcurrency } = template
  if (
    !Number.isInteger(maxConcurrency) ||
    maxConcurrency < TRIAD_DAG_MIN_CONCURRENCY ||
    maxConcurrency > TRIAD_DAG_MAX_CONCURRENCY
  ) {
    return invalid(
      'dag_invalid_max_concurrency',
      `maxConcurrency must be an integer between ${TRIAD_DAG_MIN_CONCURRENCY} and ${TRIAD_DAG_MAX_CONCURRENCY}.`
    )
  }
  if (template.nodes.length < 1 || template.nodes.length > TRIAD_DAG_MAX_NODES) {
    return invalid(
      'dag_invalid_node_count',
      `A DAG template needs 1..${TRIAD_DAG_MAX_NODES} nodes.`
    )
  }
  const knownIds = new Set<string>()
  for (const node of template.nodes) {
    const nodeId = node.id.trim()
    if (nodeId.length === 0) {
      return invalid('dag_empty_node_id', 'DAG node id is required.')
    }
    if (knownIds.has(nodeId)) {
      return invalid('dag_duplicate_node_id', `Duplicate DAG node id: ${nodeId}`)
    }
    knownIds.add(nodeId)
    if (node.label.trim().length === 0) {
      return invalid('dag_empty_node_label', `DAG node ${nodeId} needs a label.`)
    }
    if (
      node.maxRetries !== undefined &&
      (!Number.isInteger(node.maxRetries) ||
        node.maxRetries < 0 ||
        node.maxRetries > TRIAD_DAG_MAX_RETRIES_CAP)
    ) {
      return invalid('dag_invalid_max_retries', `Node ${nodeId} maxRetries must be 0 or 1.`)
    }
    if (node.worktreePolicy !== undefined && !isTriadWorktreePolicy(node.worktreePolicy)) {
      return invalid(
        'dag_invalid_worktree_policy',
        `Node ${nodeId} worktreePolicy must be 'isolated' or 'shared'.`
      )
    }
  }
  const normalizedNodes: TriadDagNode[] = []
  for (const node of template.nodes) {
    const nodeId = node.id.trim()
    const dependsOn: string[] = []
    for (const rawDependency of node.dependsOn) {
      const dependency = rawDependency.trim()
      if (dependency.length === 0) {
        return invalid('dag_empty_dependency', `Node ${nodeId} has an empty dependency.`)
      }
      if (dependency === nodeId) {
        return invalid('dag_self_dependency', `Node ${nodeId} cannot depend on itself.`)
      }
      if (!knownIds.has(dependency)) {
        return invalid(
          'dag_unknown_dependency',
          `Node ${nodeId} depends on unknown node ${dependency}.`
        )
      }
      if (!dependsOn.includes(dependency)) {
        dependsOn.push(dependency)
      }
    }
    const normalized: TriadDagNode = {
      id: nodeId,
      label: node.label.trim(),
      kind: node.kind,
      dependsOn
    }
    const keys = ['agent', 'model', 'reasoningEffort', 'roleLabel', 'promptTemplate'] as const
    for (const key of keys) {
      const field = normalizeOptionalTrimmedString(node[key], key)
      if (!field.ok) {
        return field
      }
      if (node.kind === 'agent' && key === 'agent' && field.value === undefined) {
        return invalid('dag_agent_required', `Agent DAG node ${nodeId} needs an agent.`)
      }
      if (field.value !== undefined) {
        normalized[key] = field.value
      }
    }
    const position = validateTriadNodePosition(node.position, nodeId)
    if (!position.ok) {
      return position
    }
    const execution = validateTriadNodeExecutionFields(node, nodeId)
    if (!execution.ok) {
      return execution
    }
    Object.assign(normalized, {
      ...(position.value !== undefined ? { position: position.value } : {}),
      ...(node.gateBefore !== undefined ? { gateBefore: node.gateBefore } : {}),
      ...(node.maxRetries !== undefined ? { maxRetries: node.maxRetries } : {}),
      ...(node.worktreePolicy !== undefined ? { worktreePolicy: node.worktreePolicy } : {}),
      ...execution.value
    })
    normalizedNodes.push(normalized)
  }
  const topologicalOrder = topologicalOrderOf(normalizedNodes)
  if (topologicalOrder === null) {
    return invalid('dag_cycle_detected', 'DAG dependencies form a cycle.')
  }
  let normalizedLoopEdges: TriadDagLoopEdge[] | undefined
  if (template.loopEdges !== undefined) {
    const loopEdges = validateTriadLoopEdges(normalizedNodes, template.loopEdges)
    if (!loopEdges.ok) {
      return loopEdges
    }
    normalizedLoopEdges = loopEdges.value.length === 0 ? undefined : loopEdges.value
  }
  const normalizedTemplate: TriadDagTemplate = {
    version: template.version,
    id,
    name,
    maxConcurrency,
    nodes: normalizedNodes
  }
  if (normalizedLoopEdges !== undefined) {
    normalizedTemplate.loopEdges = normalizedLoopEdges
  }
  return {
    ok: true,
    value: {
      template: normalizedTemplate,
      topologicalOrder
    }
  }
}

export function createDefaultTriadDagTemplate(): TriadDagTemplate {
  return {
    version: TRIAD_DAG_SCHEMA_VERSION,
    id: 'default-triad-dag',
    name: 'Default Triad DAG',
    maxConcurrency: TRIAD_DAG_DEFAULT_MAX_CONCURRENCY,
    nodes: [
      {
        id: 'coordinator',
        label: 'Coordinator',
        kind: 'agent',
        agent: 'coordinator',
        dependsOn: [],
        maxRetries: 1
      },
      {
        id: 'executor',
        label: 'Executor',
        kind: 'agent',
        agent: 'executor',
        dependsOn: ['coordinator'],
        gateBefore: false,
        maxRetries: 1
      },
      {
        id: 'advisor',
        label: 'Advisor',
        kind: 'agent',
        agent: 'advisor',
        dependsOn: ['executor'],
        gateBefore: false,
        maxRetries: 0
      }
    ]
  }
}

export function selectReadyTriadDagNodes(
  template: TriadDagTemplate,
  states: readonly TriadDagNodeRuntimeState[]
): string[] {
  const stateById = new Map(states.map((state) => [state.nodeId, state]))
  const runningCount = states.filter((state) => state.status === 'running').length
  const slots = Math.max(0, template.maxConcurrency - runningCount)
  if (slots === 0) {
    return []
  }
  const completed = new Set(
    states.filter((state) => state.status === 'completed').map((state) => state.nodeId)
  )
  const ready: string[] = []
  for (const node of template.nodes) {
    if (stateById.get(node.id)?.status !== 'pending') {
      continue
    }
    if (!node.dependsOn.every((dependency) => completed.has(dependency))) {
      continue
    }
    ready.push(node.id)
    if (ready.length >= slots) {
      break
    }
  }
  return ready
}
