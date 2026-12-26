import { describe, expect, it } from 'vitest'
import type {
  TriadDagNode,
  TriadDagTemplate
} from '../../../../shared/triad-studio/triad-dag-contract'
import type { TriadWorktreeDiffSummary } from '../../../../shared/triad-studio/triad-dag-run-channels'
import type { TriadDagNodeRuntimePayload } from '../../../../shared/triad-studio/triad-phase2-channels'
import {
  buildTriadRunClosureSummary,
  prepareTriadRunTeamStart,
  requiresTriadRunGoal
} from './triad-run-closure'

function node(id: string): TriadDagNode {
  return { id, label: id, kind: 'agent', dependsOn: [] }
}

function state(
  nodeId: string,
  status: TriadDagNodeRuntimePayload['status']
): TriadDagNodeRuntimePayload {
  return { nodeId, status, attemptCount: 0 }
}

function template(ids: readonly string[]): TriadDagTemplate {
  return { version: 1, id: 'tpl', name: 'Closure Flow', maxConcurrency: 2, nodes: ids.map(node) }
}

function diff(
  worktreeId: string,
  fileCount: number,
  added = 0,
  removed = 0,
  available = true
): TriadWorktreeDiffSummary {
  return { worktreeId, available, fileCount, added, removed }
}

describe('prepareTriadRunTeamStart', () => {
  it('returns false for empty, partial, running and gate states', () => {
    const nodes = [node('a'), node('b')]
    expect(prepareTriadRunTeamStart([], [])).toEqual({ restartFresh: false })
    expect(prepareTriadRunTeamStart(nodes, [])).toEqual({ restartFresh: false })
    expect(prepareTriadRunTeamStart([], [state('a', 'completed')])).toEqual({
      restartFresh: false
    })
    expect(prepareTriadRunTeamStart(nodes, [state('a', 'completed')])).toEqual({
      restartFresh: false
    })
    expect(
      prepareTriadRunTeamStart(nodes, [state('a', 'completed'), state('b', 'pending')])
    ).toEqual({ restartFresh: false })
    expect(
      prepareTriadRunTeamStart(nodes, [state('a', 'completed'), state('b', 'running')])
    ).toEqual({ restartFresh: false })
    expect(
      prepareTriadRunTeamStart(nodes, [state('a', 'completed'), state('b', 'awaiting_gate')])
    ).toEqual({ restartFresh: false })
  })

  it('returns true when every node is completed or in a terminal status', () => {
    const nodes = [node('a'), node('b')]
    expect(
      prepareTriadRunTeamStart(nodes, [state('a', 'completed'), state('b', 'completed')])
    ).toEqual({ restartFresh: true })
    expect(
      prepareTriadRunTeamStart(nodes, [state('a', 'completed'), state('b', 'failed')])
    ).toEqual({ restartFresh: true })
    expect(
      prepareTriadRunTeamStart(nodes, [state('a', 'failed'), state('b', 'cancelled')])
    ).toEqual({ restartFresh: true })
  })
})

describe('requiresTriadRunGoal', () => {
  it('returns false when template has no nodes or run is mid-flight', () => {
    const nodes = [node('a'), node('b')]
    expect(requiresTriadRunGoal([], [])).toBe(false)
    expect(requiresTriadRunGoal([], [state('a', 'completed')])).toBe(false)
    expect(requiresTriadRunGoal(nodes, [state('a', 'running'), state('b', 'pending')])).toBe(false)
    expect(requiresTriadRunGoal(nodes, [state('a', 'completed'), state('b', 'pending')])).toBe(
      false
    )
    expect(
      requiresTriadRunGoal(nodes, [state('a', 'completed'), state('b', 'awaiting_gate')])
    ).toBe(false)
  })

  it('returns true on initial launch and after all nodes reach terminal states', () => {
    const nodes = [node('a'), node('b')]
    expect(requiresTriadRunGoal(nodes, [])).toBe(true)
    expect(requiresTriadRunGoal(nodes, [state('a', 'completed'), state('b', 'completed')])).toBe(
      true
    )
    expect(requiresTriadRunGoal(nodes, [state('a', 'completed'), state('b', 'failed')])).toBe(true)
    expect(requiresTriadRunGoal(nodes, [state('a', 'failed'), state('b', 'cancelled')])).toBe(true)
  })
})

describe('buildTriadRunClosureSummary', () => {
  const tpl = template(['one', 'two', 'three'])

  it('returns null until every node is closed and at least one completed', () => {
    const states = [state('one', 'completed'), state('two', 'running'), state('three', 'completed')]
    expect(buildTriadRunClosureSummary({ template: tpl, states })).toBeNull()
    expect(
      buildTriadRunClosureSummary({
        template: tpl,
        states: [state('one', 'completed'), state('two', 'pending'), state('three', 'completed')]
      })
    ).toBeNull()
    expect(
      buildTriadRunClosureSummary({
        template: tpl,
        states: [state('one', 'completed'), state('two', 'failed'), state('three', 'completed')]
      })
    ).toBeNull()
    expect(
      buildTriadRunClosureSummary({
        template: tpl,
        states: [state('one', 'cancelled'), state('two', 'cancelled'), state('three', 'cancelled')]
      })
    ).toBeNull()
    expect(buildTriadRunClosureSummary({ template: template([]), states: [] })).toBeNull()
  })

  it('deduplicates diff stats for nodes sharing a worktree and builds a report', () => {
    const summary = buildTriadRunClosureSummary({
      goal: 'Ship closure card',
      template: tpl,
      states: [state('one', 'completed'), state('two', 'completed'), state('three', 'completed')],
      nodeSummaries: { one: 'drafted card', two: 'wired banner', three: 'all checks green' },
      nodeWorktreeIds: { one: 'wt-shared', two: 'wt-shared', three: 'wt-third' },
      diffByWorktreeId: {
        'wt-shared': diff('wt-shared', 2, 10, 1),
        'wt-third': diff('wt-third', 1, 3, 0)
      }
    })
    expect(summary?.completedCount).toBe(3)
    expect(summary?.totalCount).toBe(3)
    expect(summary?.changedWorktrees).toEqual([
      { worktreeId: 'wt-shared', fileCount: 2, added: 10, removed: 1 },
      { worktreeId: 'wt-third', fileCount: 1, added: 3, removed: 0 }
    ])
    expect(summary?.primaryWorktreeId).toBe('wt-shared')
    expect(summary?.totalFiles).toBe(3)
    expect(summary?.totalAdded).toBe(13)
    expect(summary?.totalRemoved).toBe(1)
    expect(summary?.finalSummary).toBe('all checks green')
    expect(summary?.markdownReport).toContain('Ship closure card')
    expect(summary?.markdownReport).toContain('one (completed): drafted card')
    expect(summary?.markdownReport).toContain('three (completed): all checks green')
    expect(summary?.markdownReport).toContain('Files: 3')
    expect(summary?.markdownReport).toContain('Added: 13')
    expect(summary?.markdownReport).toContain('Removed: 1')
  })

  it('falls back to the last ran worktree when there are no file changes', () => {
    const summary = buildTriadRunClosureSummary({
      goal: 'Review only',
      template: template(['one', 'two']),
      states: [state('one', 'completed'), state('two', 'completed')],
      nodeWorktreeIds: { one: 'wt-first', two: 'wt-last' },
      diffByWorktreeId: {
        'wt-first': diff('wt-first', 0),
        'wt-last': diff('wt-last', 5, 2, 1, false)
      }
    })
    expect(summary?.changedWorktrees).toEqual([])
    expect(summary?.primaryWorktreeId).toBe('wt-last')
    expect(summary?.totalFiles).toBe(0)
    expect(summary?.totalAdded).toBe(0)
    expect(summary?.totalRemoved).toBe(0)
  })

  it('supports folder workspaces without diff entries and counts cancelled nodes', () => {
    const folderSummary = buildTriadRunClosureSummary({
      goal: 'Folder run',
      template: template(['one']),
      states: [state('one', 'completed')],
      nodeWorktreeIds: { one: 'folder:repo-1' }
    })
    expect(folderSummary?.changedWorktrees).toEqual([])
    expect(folderSummary?.primaryWorktreeId).toBe('folder:repo-1')
    const mixed = buildTriadRunClosureSummary({
      template: template(['one', 'two']),
      states: [state('one', 'completed'), state('two', 'cancelled')],
      nodeSummaries: { one: 'done', two: 'skipped' }
    })
    expect(mixed?.completedCount).toBe(1)
    expect(mixed?.totalCount).toBe(2)
    expect(mixed?.finalSummary).toBe('done')
  })
})
