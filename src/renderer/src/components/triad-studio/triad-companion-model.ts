import type * as dag from '../../../../shared/triad-studio/triad-dag-contract'
import type {
  TriadStageStatus,
  TriadWorkspaceKind
} from '../../../../shared/triad-studio/triad-types'
import {
  folderWorkspaceKey,
  parseWorkspaceKey
} from '../../../../shared/workspace/identity/workspace-scope'
import type { TriadRunClosureSummary } from './triad-run-closure'

export type TriadCompanionTab =
  | 'source-control'
  | 'explorer'
  | 'checks'
  | 'ports'
  | 'sub-agents'
  | 'artifacts'
  | 'tasks'

export type OrcaNativeCompanionTab = 'source-control' | 'explorer' | 'checks' | 'ports'

export function isOrcaNativeCompanionTab(tab: TriadCompanionTab): tab is OrcaNativeCompanionTab {
  return tab === 'source-control' || tab === 'explorer' || tab === 'checks' || tab === 'ports'
}

export type TriadCompanionWorkspaceTarget =
  | { kind: 'folder'; workspaceKey: string; folderWorkspaceId: string }
  | { kind: 'worktree'; workspaceKey: string; worktreeId: string }

export type TriadCompanionWorkspaceInput = {
  projectKind: TriadWorkspaceKind | null
  projectId: string | null
  activeNodeWorktreeId?: string | null
  firstRepoWorktreeId?: string | null
}

const trimmed = (value: string | null | undefined): string => value?.trim() ?? ''

function targetForKey(key: string): TriadCompanionWorkspaceTarget {
  const parsed = parseWorkspaceKey(key)
  if (parsed?.type === 'folder') {
    return {
      kind: 'folder',
      workspaceKey: folderWorkspaceKey(parsed.folderWorkspaceId),
      folderWorkspaceId: parsed.folderWorkspaceId
    }
  }
  if (parsed?.type === 'worktree') {
    return { kind: 'worktree', workspaceKey: parsed.worktreeId, worktreeId: parsed.worktreeId }
  }
  return { kind: 'worktree', workspaceKey: key, worktreeId: key }
}

export function resolveTriadCompanionWorkspaceKey(
  input: TriadCompanionWorkspaceInput
): TriadCompanionWorkspaceTarget | null {
  const nodeKey = trimmed(input.activeNodeWorktreeId)
  if (nodeKey.length > 0) {
    return targetForKey(nodeKey)
  }
  const projectId = trimmed(input.projectId)
  if (input.projectKind === 'folder') {
    if (projectId.length === 0) {
      return null
    }
    return {
      kind: 'folder',
      workspaceKey: folderWorkspaceKey(projectId),
      folderWorkspaceId: projectId
    }
  }
  if (input.projectKind === 'git') {
    const firstWorktree = trimmed(input.firstRepoWorktreeId)
    if (firstWorktree.length === 0) {
      return null
    }
    return targetForKey(firstWorktree)
  }
  return null
}

export type TriadCompanionCounts = {
  subAgents: number
  artifacts: number
  tasks: number
}

export type TriadArtifactEntry = {
  id: string
  kind: 'conclusion' | 'closure'
  nodeId: string | null
  title: string
  content: string
}

export type TriadArtifactInput = {
  template: Pick<dag.TriadDagTemplate, 'nodes' | 'name'>
  nodeSummaries?: Readonly<Record<string, string>>
  closure?: TriadRunClosureSummary | null
}

export function buildTriadArtifactEntries(input: TriadArtifactInput): TriadArtifactEntry[] {
  const summaries = input.nodeSummaries ?? {}
  const entries: TriadArtifactEntry[] = []
  for (const node of input.template.nodes) {
    const content = trimmed(summaries[node.id])
    if (content.length === 0) {
      continue
    }
    entries.push({
      id: `node:${node.id}`,
      kind: 'conclusion',
      nodeId: node.id,
      title: node.label,
      content
    })
  }
  const report = trimmed(input.closure?.markdownReport)
  if (report.length > 0) {
    entries.push({
      id: 'closure',
      kind: 'closure',
      nodeId: null,
      title: input.template.name,
      content: report
    })
  }
  return entries
}

export type TriadTaskEntry = {
  id: string
  nodeId: string
  label: string
  kind: dag.TriadDagNodeKind
  status: TriadStageStatus
  summary: string
  liveOutput: string
}

export type TriadTaskInput = {
  template: Pick<dag.TriadDagTemplate, 'nodes' | 'name'>
  states?: readonly Pick<dag.TriadDagNodeRuntimeState, 'nodeId' | 'status'>[]
  nodeSummaries?: Readonly<Record<string, string>>
  nodeSessionIds?: Readonly<Record<string, string>>
  liveDeltas?: Readonly<Record<string, string>>
}

export function buildTriadTaskEntries(input: TriadTaskInput): TriadTaskEntry[] {
  const stateById = new Map<string, TriadStageStatus>()
  for (const state of input.states ?? []) {
    stateById.set(state.nodeId, state.status)
  }
  const summaries = input.nodeSummaries ?? {}
  const sessionIds = input.nodeSessionIds ?? {}
  const deltas = input.liveDeltas ?? {}
  return input.template.nodes.map((node) => {
    const sessionId = sessionIds[node.id]
    const liveOutput = trimmed(sessionId === undefined ? undefined : deltas[sessionId])
    return {
      id: node.id,
      nodeId: node.id,
      label: node.label,
      kind: node.kind,
      status: stateById.get(node.id) ?? 'pending',
      summary: trimmed(summaries[node.id]),
      liveOutput
    }
  })
}

export type TriadCompanionCountsInput = TriadTaskInput & Pick<TriadArtifactInput, 'closure'>

export function buildTriadCompanionCounts(input: TriadCompanionCountsInput): TriadCompanionCounts {
  const tasks = buildTriadTaskEntries(input)
  return {
    subAgents: tasks.filter((entry) => entry.kind === 'agent').length,
    artifacts: buildTriadArtifactEntries(input).length,
    tasks: tasks.length
  }
}
