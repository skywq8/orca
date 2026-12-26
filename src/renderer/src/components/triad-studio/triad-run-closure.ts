import type * as dag from '../../../../shared/triad-studio/triad-dag-contract'
import type { TriadWorktreeDiffSummary } from '../../../../shared/triad-studio/triad-dag-run-channels'

type StageStatus = dag.TriadDagNodeRuntimeState['status']
const TERMINAL_TEAM_STATUSES = new Set<StageStatus>(['completed', 'failed', 'cancelled'])
const CLOSED_NODE_STATUSES = new Set<StageStatus>(['completed', 'cancelled'])

const trimmed = (value: string | undefined): string => value?.trim() ?? ''

export type TriadRunTeamStartDecision = { restartFresh: boolean }

export function prepareTriadRunTeamStart(
  nodes: readonly Pick<dag.TriadDagNode, 'id'>[],
  states: readonly dag.TriadDagNodeRuntimeState[]
): TriadRunTeamStartDecision {
  const statusById = new Map(states.map((state) => [state.nodeId, state.status]))
  const allTerminal =
    nodes.length > 0 &&
    states.length > 0 &&
    nodes.every((node) => {
      const status = statusById.get(node.id)
      return status !== undefined && TERMINAL_TEAM_STATUSES.has(status)
    })
  return { restartFresh: allTerminal }
}

export function requiresTriadRunGoal(
  nodes: readonly Pick<dag.TriadDagNode, 'id'>[],
  states: readonly dag.TriadDagNodeRuntimeState[]
): boolean {
  if (nodes.length === 0) {
    return false
  }
  return states.length === 0 || prepareTriadRunTeamStart(nodes, states).restartFresh
}

export type TriadClosureChangedWorktree = {
  worktreeId: string
  fileCount: number
  added: number
  removed: number
}

export type TriadRunClosureSummary = {
  completedCount: number
  totalCount: number
  changedWorktrees: TriadClosureChangedWorktree[]
  primaryWorktreeId: string | null
  totalAdded: number
  totalRemoved: number
  totalFiles: number
  finalSummary: string
  markdownReport: string
}

export type TriadRunClosureInput = {
  goal?: string
  template: dag.TriadDagTemplate
  states: readonly dag.TriadDagNodeRuntimeState[]
  nodeSummaries?: Readonly<Record<string, string>>
  nodeWorktreeIds?: Readonly<Record<string, string>>
  diffByWorktreeId?: Readonly<Record<string, TriadWorktreeDiffSummary>>
}

export function buildTriadRunClosureSummary(
  input: TriadRunClosureInput
): TriadRunClosureSummary | null {
  const { template, states } = input
  if (template.nodes.length === 0) {
    return null
  }
  const statusById = new Map(states.map((state) => [state.nodeId, state.status]))
  let completedCount = 0
  for (const node of template.nodes) {
    const status = statusById.get(node.id)
    if (status === undefined || !CLOSED_NODE_STATUSES.has(status)) {
      return null
    }
    completedCount += status === 'completed' ? 1 : 0
  }
  if (completedCount === 0) {
    return null
  }
  const summaries = input.nodeSummaries ?? {}
  const worktreeIds = input.nodeWorktreeIds ?? {}
  const diffs = input.diffByWorktreeId ?? {}
  const seenWorktrees = new Set<string>()
  const changedWorktrees: TriadClosureChangedWorktree[] = []
  for (const node of template.nodes) {
    const worktreeId = trimmed(worktreeIds[node.id])
    if (worktreeId.length === 0 || seenWorktrees.has(worktreeId)) {
      continue
    }
    seenWorktrees.add(worktreeId)
    const diff = diffs[worktreeId]
    if (diff?.available === true && diff.fileCount > 0) {
      changedWorktrees.push({
        worktreeId,
        fileCount: diff.fileCount,
        added: diff.added,
        removed: diff.removed
      })
    }
  }
  let primaryWorktreeId = changedWorktrees[0]?.worktreeId ?? null
  if (primaryWorktreeId === null) {
    for (const node of template.nodes.toReversed()) {
      const candidate = trimmed(worktreeIds[node.id])
      if (candidate.length > 0) {
        primaryWorktreeId = candidate
        break
      }
    }
  }
  let finalSummary = ''
  for (const node of template.nodes) {
    if (statusById.get(node.id) === 'completed') {
      finalSummary = trimmed(summaries[node.id])
    }
  }
  const totalFiles = changedWorktrees.reduce((sum, item) => sum + item.fileCount, 0)
  const totalAdded = changedWorktrees.reduce((sum, item) => sum + item.added, 0)
  const totalRemoved = changedWorktrees.reduce((sum, item) => sum + item.removed, 0)
  const goal = trimmed(input.goal)
  const lines = [
    `# Triad Run Closure: ${template.name}`,
    '',
    `Goal: ${goal.length > 0 ? goal : '-'}`,
    '',
    '## Node Conclusions',
    ...template.nodes.map((node) => {
      const status = statusById.get(node.id) ?? 'unknown'
      const summary = trimmed(summaries[node.id])
      return `- ${node.label} (${status}): ${summary.length > 0 ? summary : '-'}`
    }),
    '',
    '## Change Stats',
    `- Files: ${totalFiles}`,
    `- Added: ${totalAdded}`,
    `- Removed: ${totalRemoved}`
  ]
  for (const item of changedWorktrees) {
    lines.push(`- ${item.worktreeId}: ${item.fileCount} files, +${item.added} / -${item.removed}`)
  }
  return {
    completedCount,
    totalCount: template.nodes.length,
    changedWorktrees,
    primaryWorktreeId,
    totalAdded,
    totalRemoved,
    totalFiles,
    finalSummary,
    markdownReport: lines.join('\n')
  }
}
