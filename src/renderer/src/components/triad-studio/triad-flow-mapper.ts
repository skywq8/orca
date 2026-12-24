import type { Edge, Node } from '@xyflow/react'
import type {
  TriadDagNode,
  TriadDagTemplate,
  TriadNodePosition,
  TriadWorktreePolicy
} from '../../../../shared/triad-studio/triad-dag-contract'
import type { TriadDagNodeRuntimePayload } from '../../../../shared/triad-studio/triad-phase2-channels'
import type { TriadStageStatus } from '../../../../shared/triad-studio/triad-types'
import type {
  TriadLoopEdgeCondition,
  TriadLoopEdgeCountMap
} from '../../../../shared/triad-studio/triad-workflow-graph'
import { computeDagWaves } from './triad-dag-waves'

export const TRIAD_FLOW_NODE_TYPE = 'triadNode'
export const TRIAD_FLOW_LOOP_EDGE_TYPE = 'triadLoopEdge'
export const TRIAD_FLOW_WAVE_GAP_X = 280
export const TRIAD_FLOW_WAVE_GAP_Y = 140
const TRIAD_FLOW_AUTO_LAYOUT_GAP_Y = 168

export type TriadFlowNodeData = {
  label: string
  roleLabel?: string
  agent?: string
  model?: string
  reasoningEffort?: string
  durationMs?: number
  worktreePolicy?: TriadWorktreePolicy
  status: TriadStageStatus
  attemptCount: number
  summary?: string
  worktreeId?: string
  sessionId?: string
  loopCount: number
}

export type TriadFlowProjection = {
  states?: readonly TriadDagNodeRuntimePayload[]
  summaries?: Readonly<Record<string, string>>
  worktreeIds?: Readonly<Record<string, string>>
  sessionIds?: Readonly<Record<string, string>>
  durationsMs?: Readonly<Record<string, number>>
  loopCounts?: Readonly<TriadLoopEdgeCountMap>
  loopConditionLabel?: (condition: TriadLoopEdgeCondition) => string
}

export type TriadFlowNode = Node<TriadFlowNodeData>
export type TriadFlowGraph = { nodes: TriadFlowNode[]; edges: Edge[] }

function resolveWavePositions(
  nodes: readonly TriadDagNode[],
  gapY = TRIAD_FLOW_WAVE_GAP_Y
): Map<string, TriadNodePosition> {
  const positions = new Map<string, TriadNodePosition>()
  for (const { waveIndex, nodeIds } of computeDagWaves(nodes)) {
    nodeIds.forEach((nodeId, index) =>
      positions.set(nodeId, {
        x: waveIndex * TRIAD_FLOW_WAVE_GAP_X,
        y: (index - (nodeIds.length - 1) / 2) * gapY
      })
    )
  }
  return positions
}

export function computeTriadAutoLayoutPositions(template: TriadDagTemplate): TriadDagTemplate {
  const positions = resolveWavePositions(template.nodes, TRIAD_FLOW_AUTO_LAYOUT_GAP_Y)
  return {
    ...template,
    nodes: template.nodes.map((node) => {
      const position = positions.get(node.id)
      return position === undefined ? node : { ...node, position }
    })
  }
}

function hasDependencyPath(nodes: readonly TriadDagNode[], from: string, to: string): boolean {
  const pending = [from]
  const seen = new Set<string>()
  while (pending.length > 0) {
    const id = pending.pop()
    if (id !== undefined && !seen.has(id)) {
      seen.add(id)
      if (id === to) {
        return true
      }
      pending.push(...(nodes.find((node) => node.id === id)?.dependsOn ?? []))
    }
  }
  return false
}

export function buildTriadFlowNodesAndEdges(
  template: TriadDagTemplate,
  projection: TriadFlowProjection = {}
): TriadFlowGraph {
  const states = new Map((projection.states ?? []).map((state) => [state.nodeId, state]))
  const autoPositions = resolveWavePositions(template.nodes)
  const nodes = template.nodes.map((node): TriadFlowNode => {
    const state = states.get(node.id)
    const position = node.position ?? autoPositions.get(node.id) ?? { x: 0, y: 0 }
    const loopCount = (template.loopEdges ?? [])
      .filter((edge) => edge.fromNodeId === node.id || edge.toNodeId === node.id)
      .reduce((total, edge) => total + (projection.loopCounts?.[edge.id] ?? 0), 0)
    return {
      id: node.id,
      type: TRIAD_FLOW_NODE_TYPE,
      position: { x: position.x, y: position.y },
      data: {
        label: node.label,
        roleLabel: node.roleLabel,
        agent: node.agent,
        model: node.model,
        reasoningEffort: node.reasoningEffort,
        durationMs: projection.durationsMs?.[node.id],
        worktreePolicy: node.worktreePolicy,
        status: state?.status ?? 'pending',
        attemptCount: state?.attemptCount ?? 0,
        summary: projection.summaries?.[node.id],
        worktreeId: projection.worktreeIds?.[node.id],
        sessionId: projection.sessionIds?.[node.id],
        loopCount
      }
    }
  })
  const nodeIds = new Set(template.nodes.map((node) => node.id))
  const seenForward = new Set<string>()
  const edges: Edge[] = []
  for (const node of template.nodes) {
    for (const rawDependency of node.dependsOn) {
      const dependency = rawDependency.trim()
      const key = `${dependency}->${node.id}`
      if (dependency === node.id || !nodeIds.has(dependency) || seenForward.has(key)) {
        continue
      }
      seenForward.add(key)
      const sourceStatus = states.get(dependency)?.status ?? 'pending'
      const targetStatus = states.get(node.id)?.status ?? 'pending'
      const running = sourceStatus === 'running' || targetStatus === 'running'
      const completed = sourceStatus === 'completed' && targetStatus === 'completed'
      edges.push({
        id: `forward-${dependency}-${node.id}`,
        source: dependency,
        target: node.id,
        type: 'smoothstep',
        ...(running ? { animated: true, className: 'triad-edge-flowing' } : {}),
        style: {
          stroke: running
            ? 'var(--triad-beam)'
            : completed
              ? 'var(--triad-signal)'
              : 'var(--triad-border-strong)',
          strokeWidth: 1.5
        }
      })
    }
  }
  let laneIndex = 0
  for (const edge of template.loopEdges ?? []) {
    const { fromNodeId: from, toNodeId: to } = edge
    if (from === to || !nodeIds.has(from) || !nodeIds.has(to)) {
      continue
    }
    const conditionLabel = projection.loopConditionLabel?.(edge.condition) ?? edge.condition
    const count = projection.loopCounts?.[edge.id] ?? 0
    edges.push({
      id: `loop-${edge.id}`,
      source: from,
      target: to,
      type: TRIAD_FLOW_LOOP_EDGE_TYPE,
      data: {
        loopEdgeId: edge.id,
        condition: edge.condition,
        conditionLabel,
        count,
        maxIterations: edge.maxIterations,
        laneIndex,
        active: count > 0
      },
      style: { stroke: 'var(--triad-ember)', strokeDasharray: '6 4', strokeWidth: 1.5 }
    })
    laneIndex += 1
  }
  return { nodes, edges }
}

export function applyFlowNodePositionChange(
  nodes: readonly TriadFlowNode[],
  nodeId: string,
  position: TriadNodePosition
): TriadFlowNode[] {
  return nodes.map((node) =>
    node.id === nodeId ? { ...node, position: { x: position.x, y: position.y } } : node
  )
}

export function appendForwardDependencyEdge(
  template: TriadDagTemplate,
  sourceNodeId: string,
  targetNodeId: string
): TriadDagTemplate {
  const source = sourceNodeId.trim()
  const target = targetNodeId.trim()
  if (source.length === 0 || target.length === 0 || source === target) {
    return template
  }
  const targetNode = template.nodes.find((node) => node.id === target)
  if (
    targetNode === undefined ||
    !template.nodes.some((node) => node.id === source) ||
    targetNode.dependsOn.includes(source) ||
    hasDependencyPath(template.nodes, source, target)
  ) {
    return template
  }
  return {
    ...template,
    nodes: template.nodes.map((node) =>
      node.id === target ? { ...node, dependsOn: [...node.dependsOn, source] } : node
    )
  }
}

export function mergeTriadDetectedAgents(
  storeAgents: readonly string[] | null | undefined,
  snapshotAgents: readonly string[] | null | undefined
): string[] {
  const merged = [...(storeAgents ?? []), ...(snapshotAgents ?? [])].map((raw) => raw.trim())
  return merged.filter((agent, index) => agent.length > 0 && merged.indexOf(agent) === index)
}
