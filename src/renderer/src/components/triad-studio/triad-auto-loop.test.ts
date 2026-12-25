import { describe, expect, it } from 'vitest'
import type {
  TriadDagNode,
  TriadDagTemplate
} from '../../../../shared/triad-studio/triad-dag-contract'
import type { TriadDagNodeRuntimePayload } from '../../../../shared/triad-studio/triad-phase2-channels'
import type {
  TriadDagLoopEdge,
  TriadLoopEdgeCondition
} from '../../../../shared/triad-studio/triad-workflow-graph'
import type { TriadAutoLoopDecisionInput } from './triad-auto-loop'
import {
  checkTriadNodeAgentHealth,
  countMissingTriadNodeAgents,
  decideTriadAutoLoopAction,
  detectTriadRedTeamVerdict,
  TRIAD_DEFAULT_AUTO_LOOP_POLICY
} from './triad-auto-loop'

function node(id: string): TriadDagNode {
  return { id, label: id, kind: 'agent', dependsOn: [] }
}

function state(
  nodeId: string,
  status: TriadDagNodeRuntimePayload['status']
): TriadDagNodeRuntimePayload {
  return { nodeId, status, attemptCount: 0 }
}

function loopEdge(condition: TriadLoopEdgeCondition, maxIterations = 2): TriadDagLoopEdge {
  return {
    id: `loop-${condition}`,
    fromNodeId: 'review',
    toNodeId: 'build',
    condition,
    maxIterations
  }
}

function template(loopEdges: readonly TriadDagLoopEdge[]): TriadDagTemplate {
  return {
    version: 1,
    id: 'tpl',
    name: 'Template',
    maxConcurrency: 2,
    nodes: [node('review'), node('build')],
    loopEdges: [...loopEdges]
  }
}

describe('detectTriadRedTeamVerdict', () => {
  it('reads explicit verdict tags and gives reject priority', () => {
    expect(detectTriadRedTeamVerdict('[VERDICT: REJECT]')).toBe('reject')
    expect(detectTriadRedTeamVerdict('Looks fine.\n[verdict: approve]')).toBe('approve')
    expect(detectTriadRedTeamVerdict('[VERDICT: APPROVE]\n[VERDICT: REJECT]')).toBe('reject')
    expect(detectTriadRedTeamVerdict('')).toBe('unknown')
    expect(detectTriadRedTeamVerdict(undefined)).toBe('unknown')
  })

  it('treats heading and list P0 items as reject without matching prose mentions', () => {
    expect(detectTriadRedTeamVerdict('## Findings\n### [P0] auth bypass')).toBe('reject')
    expect(detectTriadRedTeamVerdict('- **[P0]** loses data')).toBe('reject')
    expect(detectTriadRedTeamVerdict('1. [P0] crash on start')).toBe('reject')
    expect(detectTriadRedTeamVerdict('We used [P0] labels in the prose only.')).toBe('unknown')
  })
})

describe('decideTriadAutoLoopAction', () => {
  const failed = [state('review', 'failed')]
  const rejected = [state('review', 'completed')]

  it('stays off by default and never triggers for policy off', () => {
    expect(TRIAD_DEFAULT_AUTO_LOOP_POLICY).toBe('off')
    const result = decideTriadAutoLoopAction({
      policy: 'off',
      template: template([loopEdge('on-failure')]),
      states: failed,
      nodeSummaries: { review: '[VERDICT: REJECT]' }
    })
    expect(result).toEqual({ action: 'none' })
  })

  it('ignores manual loop edges under every enabled policy', () => {
    const failedInput: TriadAutoLoopDecisionInput = {
      policy: 'on-failure',
      template: template([loopEdge('manual')]),
      states: failed
    }
    const rejectedInput: TriadAutoLoopDecisionInput = {
      policy: 'failure-and-reject',
      template: template([loopEdge('manual')]),
      states: rejected,
      nodeSummaries: { review: '[VERDICT: REJECT]' }
    }
    expect(decideTriadAutoLoopAction(failedInput)).toEqual({ action: 'none' })
    expect(decideTriadAutoLoopAction(rejectedInput)).toEqual({ action: 'none' })
  })

  it('reworks a failed source under both enabled policies with a trimmed note', () => {
    const onFailure = decideTriadAutoLoopAction({
      policy: 'on-failure',
      template: template([loopEdge('on-failure')]),
      states: failed,
      nodeSummaries: { review: '  fix the test  ' }
    })
    const failureAndReject = decideTriadAutoLoopAction({
      policy: 'failure-and-reject',
      template: template([loopEdge('on-failure')]),
      states: failed,
      nodeSummaries: { review: '  fix the test  ' }
    })
    expect(onFailure).toEqual({
      action: 'rework',
      edgeId: 'loop-on-failure',
      fromNodeId: 'review',
      toNodeId: 'build',
      note: 'fix the test'
    })
    expect(failureAndReject).toEqual(onFailure)
  })

  it('auto-reworks rejected verdicts only under failure-and-reject', () => {
    const rejectedInput = { template: template([loopEdge('on-reject')]), states: rejected }
    const onFailure = decideTriadAutoLoopAction({
      ...rejectedInput,
      policy: 'on-failure',
      nodeSummaries: { review: '[VERDICT: REJECT]' }
    })
    expect(onFailure).toEqual({ action: 'none' })
    const approved = decideTriadAutoLoopAction({
      ...rejectedInput,
      policy: 'failure-and-reject',
      nodeSummaries: { review: '[VERDICT: APPROVE]' }
    })
    expect(approved).toEqual({ action: 'none' })
    const rejectedLoop = decideTriadAutoLoopAction({
      ...rejectedInput,
      policy: 'failure-and-reject',
      nodeSummaries: { review: '  - [P0] missing check  ' }
    })
    expect(rejectedLoop).toEqual({
      action: 'rework',
      edgeId: 'loop-on-reject',
      fromNodeId: 'review',
      toNodeId: 'build',
      note: '- [P0] missing check'
    })
  })

  it('returns limit_reached once loop count reaches maxIterations', () => {
    const input: TriadAutoLoopDecisionInput = {
      policy: 'failure-and-reject',
      template: template([loopEdge('on-reject', 2)]),
      states: rejected,
      nodeSummaries: { review: '[VERDICT: REJECT]' },
      loopCounts: { 'loop-on-reject': 2 }
    }
    expect(decideTriadAutoLoopAction(input)).toEqual({
      action: 'limit_reached',
      edgeId: 'loop-on-reject',
      fromNodeId: 'review',
      toNodeId: 'build'
    })
    expect(decideTriadAutoLoopAction({ ...input, loopCounts: { 'loop-on-reject': 1 } })).toEqual({
      action: 'rework',
      edgeId: 'loop-on-reject',
      fromNodeId: 'review',
      toNodeId: 'build',
      note: '[VERDICT: REJECT]'
    })
  })
})

describe('checkTriadNodeAgentHealth', () => {
  it('returns unknown when detection data or agent is empty', () => {
    expect(checkTriadNodeAgentHealth('claude', [])).toBe('unknown')
    expect(checkTriadNodeAgentHealth('claude', ['  '])).toBe('unknown')
    expect(checkTriadNodeAgentHealth('  ', ['claude'])).toBe('unknown')
    expect(checkTriadNodeAgentHealth(undefined, undefined)).toBe('unknown')
  })

  it('matches detected CLIs case-insensitively and flags missing ones', () => {
    expect(checkTriadNodeAgentHealth(' Claude ', ['claude', 'codex'])).toBe('ok')
    expect(checkTriadNodeAgentHealth('CODEX', [' claude ', 'codex'])).toBe('ok')
    expect(checkTriadNodeAgentHealth('gemini', ['claude', 'codex'])).toBe('missing')
  })
})

describe('countMissingTriadNodeAgents', () => {
  it('resolves role agents before checking health', () => {
    const nodes: TriadDagNode[] = [
      { ...node('plan'), agent: 'coordinator' },
      { ...node('build'), agent: 'claude' },
      { ...node('audit'), agent: 'gemini' }
    ]
    const roles = { coordinator: { agent: 'claude' } }
    expect(countMissingTriadNodeAgents(nodes, roles, ['CLAUDE'])).toBe(1)
  })
})
