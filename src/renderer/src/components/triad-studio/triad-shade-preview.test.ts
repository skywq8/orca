import { describe, expect, it } from 'vitest'
import type { TriadDagNode } from '../../../../shared/triad-studio/triad-dag-contract'
import {
  extractTriadLivePreviewLine,
  pickTriadShadePreviewNode,
  type TriadShadePreviewState
} from './triad-shade-preview'

function makeNode(id: string): TriadDagNode {
  return { id, label: id, kind: 'agent', dependsOn: [], worktreePolicy: 'isolated' }
}

function makeState(
  nodeId: string,
  status: TriadShadePreviewState['status']
): TriadShadePreviewState {
  return { nodeId, status }
}

describe('extractTriadLivePreviewLine', () => {
  it('takes the last non-empty line from a multiline streaming delta', () => {
    expect(extractTriadLivePreviewLine('step 1\n\nstep 2\n   \nfinal line\n')).toBe('final line')
    expect(extractTriadLivePreviewLine('only line')).toBe('only line')
  })

  it('collapses extra whitespace and trims the chosen line', () => {
    expect(extractTriadLivePreviewLine('  alpha   beta\t gamma  ')).toBe('alpha beta gamma')
    expect(extractTriadLivePreviewLine('first\n  spaced   out\tline  ')).toBe('spaced out line')
  })

  it('truncates by Unicode code points without splitting surrogate pairs', () => {
    expect(extractTriadLivePreviewLine('😀'.repeat(5), undefined, 3)).toBe('😀😀😀…')
    expect(extractTriadLivePreviewLine('abcdef', undefined, 3)).toBe('abc…')
    expect(extractTriadLivePreviewLine('abc', undefined, 3)).toBe('abc')
  })

  it('falls back to the first non-empty summary line when delta is empty', () => {
    expect(extractTriadLivePreviewLine(undefined, '\n\nSummary line 1\nSummary line 2')).toBe(
      'Summary line 1'
    )
    expect(extractTriadLivePreviewLine('   \n', 'Summary fallback')).toBe('Summary fallback')
    expect(extractTriadLivePreviewLine('', '  trimmed   summary  ')).toBe('trimmed summary')
  })

  it('returns null when both delta and summary are empty', () => {
    expect(extractTriadLivePreviewLine(undefined, undefined)).toBeNull()
    expect(extractTriadLivePreviewLine(' \n ', '\n')).toBeNull()
    expect(extractTriadLivePreviewLine('', '   ')).toBeNull()
  })

  it('does not truncate when maxChars is non-positive or non-finite', () => {
    expect(extractTriadLivePreviewLine('abcdef', undefined, 0)).toBe('abcdef')
    expect(extractTriadLivePreviewLine('abcdef', undefined, -2)).toBe('abcdef')
    expect(extractTriadLivePreviewLine('abcdef', undefined, Number.POSITIVE_INFINITY)).toBe(
      'abcdef'
    )
  })
})

describe('pickTriadShadePreviewNode', () => {
  const nodes = [makeNode('a'), makeNode('b'), makeNode('c')]

  it('prefers the first running node over the active node', () => {
    const states = [makeState('a', 'pending'), makeState('b', 'running'), makeState('c', 'running')]
    expect(pickTriadShadePreviewNode(nodes, states, 'a')?.id).toBe('b')
  })

  it('selects the active node when none is running', () => {
    const states = [
      makeState('a', 'completed'),
      makeState('b', 'pending'),
      makeState('c', 'failed')
    ]
    expect(pickTriadShadePreviewNode(nodes, states, 'c')?.id).toBe('c')
    expect(pickTriadShadePreviewNode(nodes, states, 'b')?.id).toBe('b')
  })

  it('falls back to the first node when the active node is missing or null', () => {
    const states = [makeState('b', 'completed')]
    expect(pickTriadShadePreviewNode(nodes, states, 'missing')?.id).toBe('a')
    expect(pickTriadShadePreviewNode(nodes, states, null)?.id).toBe('a')
    expect(pickTriadShadePreviewNode(nodes, [], null)?.id).toBe('a')
  })

  it('returns undefined for an empty node array', () => {
    expect(pickTriadShadePreviewNode([], [makeState('a', 'running')], 'a')).toBeUndefined()
    expect(pickTriadShadePreviewNode([], [], null)).toBeUndefined()
  })
})
