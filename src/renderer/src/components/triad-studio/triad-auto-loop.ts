import type {
  TriadDagNode,
  TriadDagTemplate
} from '../../../../shared/triad-studio/triad-dag-contract'
import type { TriadDagNodeRuntimePayload } from '../../../../shared/triad-studio/triad-phase2-channels'
import type {
  TriadDagLoopEdge,
  TriadLoopEdgeCountMap
} from '../../../../shared/triad-studio/triad-workflow-graph'

export type TriadAutoLoopPolicy = 'off' | 'on-failure' | 'failure-and-reject'
export const TRIAD_DEFAULT_AUTO_LOOP_POLICY = 'off' as const
export type TriadRedTeamVerdict = 'approve' | 'reject' | 'unknown'
export type TriadNodeAgentHealth = 'ok' | 'missing' | 'unknown'
export type TriadAutoLoopAction = 'none' | 'rework' | 'limit_reached'
export type TriadAgentRoleLookup = Readonly<Record<string, { readonly agent: string }>>

export type TriadAutoLoopDecision = {
  action: TriadAutoLoopAction
  edgeId?: string
  fromNodeId?: string
  toNodeId?: string
  note?: string
}

export type TriadAutoLoopDecisionInput = {
  policy: TriadAutoLoopPolicy
  template: TriadDagTemplate
  states: readonly TriadDagNodeRuntimePayload[]
  nodeSummaries?: Readonly<Record<string, string>>
  loopCounts?: Readonly<TriadLoopEdgeCountMap>
}

const REJECT_VERDICT = /\[VERDICT:\s*REJECT\]/i
const APPROVE_VERDICT = /\[VERDICT:\s*APPROVE\]/i
const P0_LINE = /^\s*(?:#{1,6}\s+|[-*+]\s+|\d+\.\s+)?(?:\*\*)?\[P0\]/im

export function detectTriadRedTeamVerdict(text: string | undefined): TriadRedTeamVerdict {
  const value = (text ?? '').trim()
  if (value.length === 0) {
    return 'unknown'
  }
  if (REJECT_VERDICT.test(value) || P0_LINE.test(value)) {
    return 'reject'
  }
  if (APPROVE_VERDICT.test(value)) {
    return 'approve'
  }
  return 'unknown'
}

function edgeMatches(
  edge: TriadDagLoopEdge,
  policy: TriadAutoLoopPolicy,
  status: string | undefined,
  summary: string | undefined
): boolean {
  if (edge.condition === 'manual') {
    return false
  }
  if (edge.condition === 'on-failure') {
    return status === 'failed'
  }
  return (
    policy === 'failure-and-reject' &&
    status === 'completed' &&
    detectTriadRedTeamVerdict(summary) === 'reject'
  )
}

export function decideTriadAutoLoopAction(
  input: TriadAutoLoopDecisionInput
): TriadAutoLoopDecision {
  const { policy, template, states, nodeSummaries, loopCounts } = input
  if (policy === 'off') {
    return { action: 'none' }
  }
  const statusByNode = new Map(states.map((state) => [state.nodeId, state.status]))
  for (const edge of template.loopEdges ?? []) {
    const summary = nodeSummaries?.[edge.fromNodeId]
    if (!edgeMatches(edge, policy, statusByNode.get(edge.fromNodeId), summary)) {
      continue
    }
    const base = {
      edgeId: edge.id,
      fromNodeId: edge.fromNodeId,
      toNodeId: edge.toNodeId
    }
    if ((loopCounts?.[edge.id] ?? 0) >= edge.maxIterations) {
      return { action: 'limit_reached', ...base }
    }
    return { action: 'rework', ...base, note: (summary ?? '').trim() }
  }
  return { action: 'none' }
}

export function checkTriadNodeAgentHealth(
  resolvedAgent: string | undefined,
  detectedAgents: readonly string[] | undefined
): TriadNodeAgentHealth {
  const targets = (detectedAgents ?? [])
    .map((agent) => agent.trim().toLowerCase())
    .filter((agent) => agent.length > 0)
  if (targets.length === 0) {
    return 'unknown'
  }
  const agent = (resolvedAgent ?? '').trim().toLowerCase()
  if (agent.length === 0) {
    return 'unknown'
  }
  return targets.includes(agent) ? 'ok' : 'missing'
}

function resolveNodeAgent(
  rawAgent: string | undefined,
  roles: TriadAgentRoleLookup | undefined
): string | undefined {
  const raw = (rawAgent ?? '').trim()
  const mapped = roles?.[raw]?.agent.trim() ?? ''
  const resolved = mapped.length > 0 ? mapped : raw
  return resolved.length > 0 ? resolved : undefined
}

export function countMissingTriadNodeAgents(
  nodes: readonly TriadDagNode[],
  roles: TriadAgentRoleLookup | undefined,
  detectedAgents: readonly string[] | undefined
): number {
  let missing = 0
  for (const node of nodes) {
    const resolved = resolveNodeAgent(node.agent, roles)
    if (checkTriadNodeAgentHealth(resolved, detectedAgents) === 'missing') {
      missing += 1
    }
  }
  return missing
}
