import { describe, expect, it } from 'vitest'
import type { TriadDagNode } from '../../../../shared/triad-studio/triad-dag-contract'
import type { TriadDagNodeRuntimePayload } from '../../../../shared/triad-studio/triad-phase2-channels'
import { computeDagWaves, evaluateDagAutoRun } from './triad-dag-waves'

function node(id: string, dependsOn: string[] = []): TriadDagNode {
  return { id, label: id, kind: 'agent', dependsOn }
}

function state(
  nodeId: string,
  status: TriadDagNodeRuntimePayload['status']
): TriadDagNodeRuntimePayload {
  return { nodeId, status, attemptCount: 0 }
}

function flattenedIds(nodes: readonly TriadDagNode[]): string[] {
  return computeDagWaves(nodes).flatMap((wave) => wave.nodeIds)
}

describe('computeDagWaves', () => {
  it('returns no waves for an empty node list', () => {
    expect(computeDagWaves([])).toEqual([])
  })

  it('groups a linear three-node chain into one wave per node', () => {
    const nodes = [node('a'), node('b', ['a']), node('c', ['b'])]
    expect(computeDagWaves(nodes)).toEqual([
      { waveIndex: 0, nodeIds: ['a'] },
      { waveIndex: 1, nodeIds: ['b'] },
      { waveIndex: 2, nodeIds: ['c'] }
    ])
  })

  it('keeps input order inside each wave and layers fan-out and fan-in dependencies', () => {
    const nodes = [node('b', ['a']), node('a'), node('c'), node('d', ['b', 'c']), node('e', ['d'])]
    expect(computeDagWaves(nodes)).toEqual([
      { waveIndex: 0, nodeIds: ['a', 'c'] },
      { waveIndex: 1, nodeIds: ['b'] },
      { waveIndex: 2, nodeIds: ['d'] },
      { waveIndex: 3, nodeIds: ['e'] }
    ])
  })

  it('places a cycle and its dependents into a single trailing fallback wave', () => {
    const nodes = [node('a', ['b']), node('b', ['a']), node('c', ['a']), node('root')]
    expect(computeDagWaves(nodes)).toEqual([
      { waveIndex: 0, nodeIds: ['root'] },
      { waveIndex: 1, nodeIds: ['a', 'b', 'c'] }
    ])
    expect(flattenedIds(nodes).toSorted()).toEqual(['a', 'b', 'c', 'root'])
  })

  it('terminates on a self-loop and keeps every node exactly once', () => {
    const nodes = [node('loop', ['loop']), node('plain')]
    expect(computeDagWaves(nodes)).toEqual([
      { waveIndex: 0, nodeIds: ['plain'] },
      { waveIndex: 1, nodeIds: ['loop'] }
    ])
    expect(flattenedIds(nodes).toSorted()).toEqual(['loop', 'plain'])
  })

  it('puts nodes with unknown dependencies and their dependents into the fallback wave', () => {
    const nodes = [node('orphan', ['ghost']), node('child', ['orphan']), node('solo')]
    expect(computeDagWaves(nodes)).toEqual([
      { waveIndex: 0, nodeIds: ['solo'] },
      { waveIndex: 1, nodeIds: ['orphan', 'child'] }
    ])
    expect(flattenedIds(nodes).toSorted()).toEqual(['child', 'orphan', 'solo'])
  })
})

describe('evaluateDagAutoRun', () => {
  it('advances for an empty node list', () => {
    expect(evaluateDagAutoRun([], [])).toEqual({
      action: 'advance',
      completedCount: 0,
      totalCount: 0
    })
  })

  it('advances on the first ready node when every node is pending', () => {
    const nodes = [node('a'), node('b', ['a']), node('c', ['a'])]
    expect(evaluateDagAutoRun(nodes, [])).toEqual({
      action: 'advance',
      nodeId: 'a',
      completedCount: 0,
      totalCount: 3
    })
  })

  it('waits while any node is running', () => {
    const nodes = [node('a'), node('b', ['a'])]
    expect(evaluateDagAutoRun(nodes, [state('a', 'running'), state('b', 'pending')])).toEqual({
      action: 'wait',
      nodeId: 'a',
      completedCount: 0,
      totalCount: 2
    })
  })

  it('pauses at an awaiting gate', () => {
    const nodes = [node('a'), node('b', ['a'])]
    expect(
      evaluateDagAutoRun(nodes, [state('a', 'completed'), state('b', 'awaiting_gate')])
    ).toEqual({
      action: 'paused_gate',
      nodeId: 'b',
      completedCount: 1,
      totalCount: 2
    })
  })

  it('pauses on a failed node', () => {
    const nodes = [node('a'), node('b', ['a'])]
    expect(evaluateDagAutoRun(nodes, [state('a', 'failed'), state('b', 'pending')])).toEqual({
      action: 'paused_failed',
      nodeId: 'a',
      completedCount: 0,
      totalCount: 2
    })
  })

  it('pauses on a cancelled node', () => {
    const nodes = [node('a'), node('b', ['a'])]
    expect(evaluateDagAutoRun(nodes, [state('a', 'completed'), state('b', 'cancelled')])).toEqual({
      action: 'paused_failed',
      nodeId: 'b',
      completedCount: 1,
      totalCount: 2
    })
  })

  it('reports completed when every node is completed', () => {
    const nodes = [node('a'), node('b', ['a'])]
    expect(evaluateDagAutoRun(nodes, [state('a', 'completed'), state('b', 'completed')])).toEqual({
      action: 'completed',
      completedCount: 2,
      totalCount: 2
    })
  })

  it('advances to the next ready node after its dependencies completed', () => {
    const nodes = [node('a'), node('b', ['a']), node('c', ['a']), node('d', ['b', 'c'])]
    expect(
      evaluateDagAutoRun(nodes, [
        state('a', 'completed'),
        state('b', 'pending'),
        state('c', 'pending'),
        state('d', 'pending')
      ])
    ).toEqual({ action: 'advance', nodeId: 'b', completedCount: 1, totalCount: 4 })
  })

  it('pauses when pending nodes are blocked without any running node', () => {
    const nodes = [node('a', ['b']), node('b', ['a'])]
    expect(evaluateDagAutoRun(nodes, [state('a', 'pending'), state('b', 'pending')])).toEqual({
      action: 'paused_failed',
      nodeId: 'a',
      completedCount: 0,
      totalCount: 2
    })
  })

  it('pauses rather than advancing when the only pending node has a missing dependency', () => {
    const nodes = [node('a', ['ghost'])]
    expect(evaluateDagAutoRun(nodes, [])).toEqual({
      action: 'paused_failed',
      nodeId: 'a',
      completedCount: 0,
      totalCount: 1
    })
  })
})
