import { MarkerType, type Edge, type Node } from '@xyflow/react'
import type {
  TriadDagLoopEdge,
  TriadDagNode,
  TriadDagTemplate,
  TriadNodePosition,
  TriadWorktreePolicy
} from '../../../../shared/triad-studio/triad-dag-contract'
import type { TriadDagNodeRuntimePayload } from '../../../../shared/triad-studio/triad-phase2-channels'
import type { TriadWorktreeDiffSummary } from '../../../../shared/triad-studio/triad-dag-run-channels'
import type { TriadRoleMap, TriadStageStatus } from '../../../../shared/triad-studio/triad-types'
import {
  TRIAD_LOOP_DEFAULT_MAX_ITERATIONS,
  type TriadLoopEdgeCondition,
  type TriadLoopEdgeCountMap
} from '../../../../shared/triad-studio/triad-workflow-graph'
import { computeDagWaves } from './triad-dag-waves'
import { checkTriadNodeAgentHealth, type TriadNodeAgentHealth } from './triad-auto-loop'

export const TRIAD_FLOW_NODE_TYPE = 'triadNode'
export const TRIAD_FLOW_LOOP_EDGE_TYPE = 'triadLoopEdge'
export const TRIAD_FLOW_WAVE_GAP_X = 280
export const TRIAD_FLOW_WAVE_GAP_Y = 140
const TRIAD_FLOW_AUTO_LAYOUT_GAP_Y = 168
const BEAM = 'var(--triad-beam)'
const SIGNAL = 'var(--triad-signal)'
const IDLE = 'var(--triad-border-strong)'
const EMBER = 'var(--triad-ember)'

export type TriadFlowNodeData = {
  label: string
  roleLabel?: string
  agent?: string
  resolvedAgent?: string
  agentHealth?: TriadNodeAgentHealth
  hasLoopEdge?: boolean
  gateBefore?: boolean
  model?: string
  reasoningEffort?: string
  durationMs?: number
  worktreePolicy?: TriadWorktreePolicy
  status: TriadStageStatus
  attemptCount: number
  summary?: string
  worktreeId?: string
  diffSummary?: TriadWorktreeDiffSummary
  sessionId?: string
  loopCount: number
} & Pick<TriadDagNode, 'permissionMode' | 'interactionMode'>

export type TriadFlowProjection = {
  states?: readonly TriadDagNodeRuntimePayload[]
  summaries?: Readonly<Record<string, string>>
  worktreeIds?: Readonly<Record<string, string>>
  diffByWorktreeId?: Readonly<Record<string, TriadWorktreeDiffSummary>>
  sessionIds?: Readonly<Record<string, string>>
  durationsMs?: Readonly<Record<string, number>>
  loopCounts?: Readonly<TriadLoopEdgeCountMap>
  loopConditionLabel?: (condition: TriadLoopEdgeCondition) => string
  roles?: TriadRoleMap
  detectedAgents?: readonly string[]
}

export type TriadFlowNode = Node<TriadFlowNodeData>
export type TriadFlowGraph = { nodes: TriadFlowNode[]; edges: Edge[] }

function resolveWavePositions(nodes: readonly TriadDagNode[], gapY = TRIAD_FLOW_WAVE_GAP_Y) {
  const positions = new Map<string, TriadNodePosition>()
  for (const { waveIndex, nodeIds } of computeDagWaves(nodes)) {
    nodeIds.forEach((nodeId, index) => {
      const y = (index - (nodeIds.length - 1) / 2) * gapY
      positions.set(nodeId, { x: waveIndex * TRIAD_FLOW_WAVE_GAP_X, y })
    })
  }
  return positions
}

export function computeTriadAutoLayoutPositions(template: TriadDagTemplate): TriadDagTemplate {
  const positions = resolveWavePositions(template.nodes, TRIAD_FLOW_AUTO_LAYOUT_GAP_Y)
  const nodes = template.nodes.map((node) => {
    const position = positions.get(node.id)
    return position === undefined ? node : { ...node, position }
  })
  return { ...template, nodes }
}

function hasDependencyPath(
  nodes: readonly TriadDagNode[],
  from: string,
  to: string,
  seen = new Set<string>()
): boolean {
  if (from === to || seen.has(from)) {
    return from === to
  }
  seen.add(from)
  const node = nodes.find((item) => item.id === from)
  return (node?.dependsOn ?? []).some((dep) => hasDependencyPath(nodes, dep, to, seen))
}

export function resolveTriadNodeAgentLabel(
  rawAgent: string | undefined,
  roles: Readonly<Record<string, { readonly agent: string }>> | undefined
): string | undefined {
  const raw = (rawAgent ?? '').trim()
  return roles?.[raw]?.agent.trim() || raw || undefined
}

export function buildTriadFlowNodesAndEdges(
  template: TriadDagTemplate,
  projection: TriadFlowProjection = {}
): TriadFlowGraph {
  const states = new Map((projection.states ?? []).map((state) => [state.nodeId, state]))
  const autoPositions = resolveWavePositions(template.nodes)
  const loopEdges = template.loopEdges ?? []
  const nodes = template.nodes.map((node): TriadFlowNode => {
    const state = states.get(node.id)
    const wtId = projection.worktreeIds?.[node.id]
    const position = node.position ?? autoPositions.get(node.id) ?? { x: 0, y: 0 }
    const loopCount = loopEdges
      .filter((edge) => edge.fromNodeId === node.id || edge.toNodeId === node.id)
      .reduce((total, edge) => total + (projection.loopCounts?.[edge.id] ?? 0), 0)
    const resolvedAgent = resolveTriadNodeAgentLabel(node.agent, projection.roles)
    return {
      id: node.id,
      type: TRIAD_FLOW_NODE_TYPE,
      position: { x: position.x, y: position.y },
      data: {
        label: node.label,
        roleLabel: node.roleLabel,
        agent: node.agent,
        resolvedAgent,
        agentHealth: checkTriadNodeAgentHealth(resolvedAgent, projection.detectedAgents),
        hasLoopEdge: loopEdges.some((edge) => edge.fromNodeId === node.id),
        gateBefore: node.gateBefore,
        model: node.model,
        reasoningEffort: node.reasoningEffort,
        durationMs: projection.durationsMs?.[node.id],
        worktreePolicy: node.worktreePolicy,
        permissionMode: node.permissionMode,
        interactionMode: node.interactionMode,
        status: state?.status ?? 'pending',
        attemptCount: state?.attemptCount ?? 0,
        summary: projection.summaries?.[node.id],
        worktreeId: wtId,
        diffSummary: wtId === undefined ? undefined : projection.diffByWorktreeId?.[wtId],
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
      const stroke = running ? BEAM : completed ? SIGNAL : IDLE
      edges.push({
        id: `forward-${dependency}-${node.id}`,
        source: dependency,
        target: node.id,
        type: 'smoothstep',
        ...(running ? { animated: true, className: 'triad-edge-flowing' } : {}),
        markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16, color: stroke },
        style: { stroke, strokeWidth: 1.5 }
      })
    }
  }
  let laneIndex = 0
  for (const edge of loopEdges) {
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
      ...(count > 0 ? { animated: true } : {}),
      data: {
        loopEdgeId: edge.id,
        condition: edge.condition,
        conditionLabel,
        count,
        maxIterations: edge.maxIterations,
        laneIndex,
        active: count > 0
      },
      markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16, color: EMBER },
      style: { stroke: EMBER, strokeDasharray: '6 4', strokeWidth: 1.5 }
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
  return nodes.map((node) => (node.id === nodeId ? { ...node, position: { ...position } } : node))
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
  const nodes = template.nodes.map((node) =>
    node.id === target ? { ...node, dependsOn: [...node.dependsOn, source] } : node
  )
  return { ...template, nodes }
}

export function connectTriadFlowNodes(
  template: TriadDagTemplate,
  sourceNodeId: string,
  targetNodeId: string
): { template: TriadDagTemplate; kind: 'forward' | 'loop' | 'noop'; loopEdgeId?: string } {
  const source = sourceNodeId.trim()
  const target = targetNodeId.trim()
  const ids = new Set(template.nodes.map((node) => node.id))
  if (source === target || !ids.has(source) || !ids.has(target)) {
    return { template, kind: 'noop' }
  }
  if (hasDependencyPath(template.nodes, source, target)) {
    const loops = template.loopEdges ?? []
    if (loops.some((edge) => edge.fromNodeId === source && edge.toNodeId === target)) {
      return { template, kind: 'noop' }
    }
    let loopEdgeId = `rework-${source}-${target}`
    for (let suffix = 2; loops.some((edge) => edge.id === loopEdgeId); suffix += 1) {
      loopEdgeId = `rework-${source}-${target}-${suffix}`
    }
    const added: TriadDagLoopEdge = {
      id: loopEdgeId,
      fromNodeId: source,
      toNodeId: target,
      condition: 'on-reject',
      maxIterations: TRIAD_LOOP_DEFAULT_MAX_ITERATIONS
    }
    return { template: { ...template, loopEdges: [...loops, added] }, kind: 'loop', loopEdgeId }
  }
  const next = appendForwardDependencyEdge(template, source, target)
  return next === template ? { template, kind: 'noop' } : { template: next, kind: 'forward' }
}

export function removeTriadFlowElements(
  template: TriadDagTemplate,
  nodeIds: readonly string[],
  edgeIds: readonly string[]
): TriadDagTemplate {
  const goneNodes = new Set(nodeIds.map((id) => id.trim()))
  const goneEdges = new Set(edgeIds.map((id) => id.trim()))
  const kept = template.nodes.filter((node) => !goneNodes.has(node.id))
  const nodes = kept.map((node) => {
    const dependsOn = node.dependsOn.filter(
      (dep) => !goneNodes.has(dep) && !goneEdges.has(`forward-${dep}-${node.id}`)
    )
    return dependsOn.length === node.dependsOn.length ? node : { ...node, dependsOn }
  })
  const loops = template.loopEdges ?? []
  const loopEdges = loops.filter(
    ({ id, fromNodeId, toNodeId }) =>
      !goneEdges.has(`loop-${id}`) && !goneNodes.has(fromNodeId) && !goneNodes.has(toNodeId)
  )
  const unchanged =
    kept.length === template.nodes.length &&
    loopEdges.length === loops.length &&
    nodes.every((node, index) => node === kept[index])
  if (kept.length === 0 || unchanged) {
    return template
  }
  return { ...template, nodes, loopEdges }
}

export function mergeTriadDetectedAgents(
  storeAgents: readonly string[] | null | undefined,
  snapshotAgents: readonly string[] | null | undefined
): string[] {
  const merged = [...(storeAgents ?? []), ...(snapshotAgents ?? [])].map((raw) => raw.trim())
  return merged.filter((agent, index) => agent.length > 0 && merged.indexOf(agent) === index)
}
