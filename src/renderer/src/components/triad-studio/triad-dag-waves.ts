import type { TriadDagNode } from '../../../../shared/triad-studio/triad-dag-contract'
import type { TriadDagNodeRuntimePayload } from '../../../../shared/triad-studio/triad-phase2-channels'

export type DagWaveGroup = {
  waveIndex: number
  nodeIds: string[]
}

export type DagAutoRunAction = 'advance' | 'wait' | 'paused_gate' | 'paused_failed' | 'completed'

export type DagAutoRunDecision = {
  action: DagAutoRunAction
  nodeId?: string
  completedCount: number
  totalCount: number
}

export function computeDagWaves(nodes: readonly TriadDagNode[]): DagWaveGroup[] {
  const unique: TriadDagNode[] = []
  const seen = new Set<string>()
  for (const node of nodes) {
    if (!seen.has(node.id)) {
      seen.add(node.id)
      unique.push(node)
    }
  }
  const remaining = new Set(unique.map((node) => node.id))
  const resolved = new Set<string>()
  const waves: DagWaveGroup[] = []
  let progressed = true
  while (remaining.size > 0 && progressed) {
    progressed = false
    const ready: string[] = []
    for (const node of unique) {
      if (!remaining.has(node.id)) {
        continue
      }
      if (node.dependsOn.every((dependency) => resolved.has(dependency))) {
        ready.push(node.id)
      }
    }
    if (ready.length === 0) {
      break
    }
    waves.push({ waveIndex: waves.length, nodeIds: ready })
    for (const id of ready) {
      remaining.delete(id)
      resolved.add(id)
    }
    progressed = true
  }
  if (remaining.size > 0) {
    waves.push({
      waveIndex: waves.length,
      nodeIds: unique.filter((node) => remaining.has(node.id)).map((node) => node.id)
    })
  }
  return waves
}

export function evaluateDagAutoRun(
  nodes: readonly TriadDagNode[],
  states: readonly TriadDagNodeRuntimePayload[]
): DagAutoRunDecision {
  const statuses = new Map<string, TriadDagNodeRuntimePayload['status']>()
  for (const state of states) {
    statuses.set(state.nodeId, state.status)
  }
  const statusOf = (node: TriadDagNode): TriadDagNodeRuntimePayload['status'] =>
    statuses.get(node.id) ?? 'pending'
  const completedCount = nodes.filter((node) => statusOf(node) === 'completed').length
  const totalCount = nodes.length
  if (totalCount === 0) {
    return { action: 'advance', completedCount, totalCount }
  }
  const running = nodes.find((node) => statusOf(node) === 'running')
  if (running) {
    return { action: 'wait', nodeId: running.id, completedCount, totalCount }
  }
  const gated = nodes.find((node) => statusOf(node) === 'awaiting_gate')
  if (gated) {
    return { action: 'paused_gate', nodeId: gated.id, completedCount, totalCount }
  }
  const failed = nodes.find((node) => {
    const status = statusOf(node)
    return status === 'failed' || status === 'cancelled'
  })
  if (failed) {
    return { action: 'paused_failed', nodeId: failed.id, completedCount, totalCount }
  }
  if (completedCount === totalCount) {
    return { action: 'completed', completedCount, totalCount }
  }
  const ready = nodes.find(
    (node) =>
      statusOf(node) === 'pending' &&
      node.dependsOn.every((dependency) => statuses.get(dependency) === 'completed')
  )
  if (ready) {
    return { action: 'advance', nodeId: ready.id, completedCount, totalCount }
  }
  const blocked = nodes.find((node) => statusOf(node) === 'pending')
  return { action: 'paused_failed', nodeId: blocked?.id, completedCount, totalCount }
}
