import { describe, expect, it } from 'vitest'
import type * as dag from '../../../../shared/triad-studio/triad-dag-contract'
import type { TriadStageStatus } from '../../../../shared/triad-studio/triad-types'
import {
  buildTriadArtifactEntries,
  buildTriadCompanionCounts,
  buildTriadTaskEntries,
  isOrcaNativeCompanionTab,
  resolveTriadCompanionWorkspaceKey,
  type TriadCompanionTab
} from './triad-companion-model'
import { buildTriadRunClosureSummary } from './triad-run-closure'

const node = (id: string, kind: dag.TriadDagNodeKind = 'agent'): dag.TriadDagNode => ({
  id,
  label: `${id} label`,
  kind,
  dependsOn: []
})

const template = (nodes: dag.TriadDagNode[]): dag.TriadDagTemplate => ({
  version: 1,
  id: 'tpl-companion',
  name: 'Companion Flow',
  maxConcurrency: 1,
  nodes
})

const state = (nodeId: string, status: TriadStageStatus): dag.TriadDagNodeRuntimeState => ({
  nodeId,
  status,
  attemptCount: 1
})

describe('isOrcaNativeCompanionTab', () => {
  it('distinguishes Orca native tabs from Triad panels', () => {
    const nativeTabs: TriadCompanionTab[] = ['source-control', 'explorer', 'checks', 'ports']
    const triadTabs: TriadCompanionTab[] = ['sub-agents', 'artifacts', 'tasks']
    expect(nativeTabs.every((tab) => isOrcaNativeCompanionTab(tab))).toBe(true)
    expect(triadTabs.some((tab) => isOrcaNativeCompanionTab(tab))).toBe(false)
  })
})

describe('resolveTriadCompanionWorkspaceKey', () => {
  it('prefers node worktree over project defaults and normalizes folder keys', () => {
    const fromNode = resolveTriadCompanionWorkspaceKey({
      projectKind: 'folder',
      projectId: 'folder-proj',
      activeNodeWorktreeId: 'wt-node',
      firstRepoWorktreeId: 'wt-repo'
    })
    expect(fromNode).toEqual({ kind: 'worktree', workspaceKey: 'wt-node', worktreeId: 'wt-node' })
    const folderNode = resolveTriadCompanionWorkspaceKey({
      projectKind: 'git',
      projectId: 'repo-1',
      activeNodeWorktreeId: 'folder:folder-direct'
    })
    expect(folderNode?.kind).toBe('folder')
    expect(folderNode?.workspaceKey).toBe('folder:folder-direct')
  })

  it('resolves folder projects to folder:<id> without cross-project fallback', () => {
    const folder = resolveTriadCompanionWorkspaceKey({
      projectKind: 'folder',
      projectId: 'folder-proj',
      firstRepoWorktreeId: 'wt-other-project'
    })
    expect(folder).toEqual({
      kind: 'folder',
      workspaceKey: 'folder:folder-proj',
      folderWorkspaceId: 'folder-proj'
    })
    const blank = resolveTriadCompanionWorkspaceKey({
      projectKind: 'folder',
      projectId: '  ',
      firstRepoWorktreeId: 'wt-leak'
    })
    expect(blank).toBeNull()
  })

  it('resolves git projects to the first worktree or null when absent', () => {
    const git = resolveTriadCompanionWorkspaceKey({
      projectKind: 'git',
      projectId: 'repo-1',
      firstRepoWorktreeId: 'wt-first'
    })
    expect(git).toEqual({ kind: 'worktree', workspaceKey: 'wt-first', worktreeId: 'wt-first' })
    expect(
      resolveTriadCompanionWorkspaceKey({
        projectKind: 'git',
        projectId: 'repo-1',
        firstRepoWorktreeId: null
      })
    ).toBeNull()
    expect(
      resolveTriadCompanionWorkspaceKey({
        projectKind: 'git',
        projectId: 'repo-1',
        firstRepoWorktreeId: '   '
      })
    ).toBeNull()
  })

  it('returns null without a project kind', () => {
    expect(
      resolveTriadCompanionWorkspaceKey({
        projectKind: null,
        projectId: null,
        firstRepoWorktreeId: 'wt-leak'
      })
    ).toBeNull()
  })
})

describe('buildTriadArtifactEntries', () => {
  it('collects node conclusions and appends the closure report', () => {
    const dagTemplate = template([node('draft'), node('review', 'gate')])
    const states = [state('draft', 'completed'), state('review', 'completed')]
    const closure = buildTriadRunClosureSummary({
      template: dagTemplate,
      states,
      nodeSummaries: { draft: 'drafted card', review: '  ' }
    })
    expect(closure).not.toBeNull()
    const entries = buildTriadArtifactEntries({
      template: dagTemplate,
      nodeSummaries: { draft: ' drafted card ', review: '   ' },
      closure
    })
    expect(entries).toHaveLength(2)
    expect(entries[0]).toEqual({
      id: 'node:draft',
      kind: 'conclusion',
      nodeId: 'draft',
      title: 'draft label',
      content: 'drafted card'
    })
    expect(entries[1]?.id).toBe('closure')
    expect(entries[1]?.kind).toBe('closure')
    expect(entries[1]?.title).toBe('Companion Flow')
    expect(entries[1]?.content).toContain('# Triad Run Closure')
  })

  it('omits empty summaries and empty closure reports', () => {
    const entries = buildTriadArtifactEntries({
      template: template([node('draft')]),
      nodeSummaries: { draft: '' },
      closure: null
    })
    expect(entries).toEqual([])
  })
})

describe('buildTriadTaskEntries', () => {
  it('maps node states, summaries and live deltas through session ids', () => {
    const entries = buildTriadTaskEntries({
      template: template([node('draft'), node('gate', 'gate')]),
      states: [state('draft', 'running')],
      nodeSummaries: { draft: 'drafting now' },
      nodeSessionIds: { draft: 'sess-draft' },
      liveDeltas: { 'sess-draft': ' streaming text ', unused: 'nope' }
    })
    expect(entries).toEqual([
      {
        id: 'draft',
        nodeId: 'draft',
        label: 'draft label',
        kind: 'agent',
        status: 'running',
        summary: 'drafting now',
        liveOutput: 'streaming text'
      },
      {
        id: 'gate',
        nodeId: 'gate',
        label: 'gate label',
        kind: 'gate',
        status: 'pending',
        summary: '',
        liveOutput: ''
      }
    ])
  })
})

describe('buildTriadCompanionCounts', () => {
  it('reports agent, artifact and task counts from live state', () => {
    const dagTemplate = template([node('draft'), node('gate', 'gate')])
    const counts = buildTriadCompanionCounts({
      template: dagTemplate,
      states: [state('draft', 'completed')],
      nodeSummaries: { draft: 'done' },
      nodeSessionIds: { draft: 'sess-draft' },
      liveDeltas: { 'sess-draft': 'partial' }
    })
    expect(counts).toEqual({ subAgents: 1, artifacts: 1, tasks: 2 })
  })
})
