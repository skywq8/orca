import { describe, expect, it } from 'vitest'
import { validateTriadDagTemplate } from './triad-dag-contract'
import type {
  TriadDagNode,
  TriadDagNodeRuntimeState,
  TriadDagTemplate,
  TriadDagValidatedResult
} from './triad-dag-contract'
import type { TriadGuardResult } from './triad-types'
import {
  applyTriadLoopRework,
  collectLoopReworkResetNodeIds,
  validateTriadLoopEdges
} from './triad-workflow-graph'
import type {
  TriadDagLoopEdge,
  TriadLoopEdgeCountMap,
  TriadLoopReworkResult
} from './triad-workflow-graph'
import {
  createTriadBuiltinWorkflowTemplates,
  createTriadTierWorkflowTemplate
} from './triad-workflow-templates'

type ValueGuardResult<T> = { ok: true; value: T } | { ok: false; code: string; message: string }

function guardValue<T>(result: ValueGuardResult<T>): T {
  if (!result.ok) {
    throw new Error(`${result.code}: ${result.message}`)
  }
  return result.value
}

function guardFailure<T>(result: TriadGuardResult<T>): string {
  expect(result.ok).toBe(false)
  if (result.ok) {
    return 'unexpected-success'
  }
  return result.code
}

function dagValue(result: TriadGuardResult<TriadDagValidatedResult>): TriadDagValidatedResult {
  return guardValue(result)
}

function reworkValue(result: TriadGuardResult<TriadLoopReworkResult>): TriadLoopReworkResult {
  return guardValue(result)
}

const planner: TriadDagNode = {
  id: 'planner',
  label: 'Planner',
  kind: 'agent',
  agent: 'coordinator',
  dependsOn: []
}
const executor: TriadDagNode = {
  id: 'executor',
  label: 'Executor',
  kind: 'agent',
  agent: 'executor',
  dependsOn: ['planner']
}
const redTeam: TriadDagNode = {
  id: 'red-team',
  label: 'Red Team',
  kind: 'agent',
  agent: 'advisor',
  dependsOn: ['executor']
}
const auditor: TriadDagNode = {
  id: 'auditor',
  label: 'Auditor',
  kind: 'agent',
  agent: 'advisor',
  dependsOn: ['executor']
}
const reworkNodes: TriadDagNode[] = [planner, executor, redTeam, auditor]
const reworkEdge: TriadDagLoopEdge = {
  id: 'red-team-rework',
  fromNodeId: 'red-team',
  toNodeId: 'executor',
  condition: 'on-reject',
  maxIterations: 2
}
const reworkTemplate: TriadDagTemplate = {
  version: 1,
  id: 'review-flow',
  name: 'Review Flow',
  maxConcurrency: 3,
  nodes: reworkNodes,
  loopEdges: [reworkEdge]
}
const completedStates: TriadDagNodeRuntimeState[] = [
  { nodeId: 'planner', status: 'completed', attemptCount: 1 },
  { nodeId: 'executor', status: 'completed', attemptCount: 1 },
  { nodeId: 'red-team', status: 'completed', attemptCount: 2 },
  { nodeId: 'auditor', status: 'completed', attemptCount: 0 }
]

function withStaleFields(state: TriadDagNodeRuntimeState): TriadDagNodeRuntimeState {
  return Object.assign(state, {
    operationId: 'stale-operation',
    deliveryStatus: 'delivered',
    reason: 'stale audit result'
  })
}

describe('validateTriadLoopEdges', () => {
  it('accepts trimmed upstream loop edges for every trigger condition', () => {
    const rawEdges: unknown = [
      {
        id: ' red-team-rework ',
        fromNodeId: ' red-team ',
        toNodeId: ' executor ',
        condition: 'on-reject',
        maxIterations: 2,
        ignoredExtra: true
      },
      {
        id: 'executor-rework',
        fromNodeId: 'executor',
        toNodeId: 'planner',
        condition: 'manual',
        maxIterations: 3
      },
      {
        id: 'auditor-rework',
        fromNodeId: 'auditor',
        toNodeId: 'planner',
        condition: 'on-failure',
        maxIterations: 1
      }
    ]
    expect(guardValue(validateTriadLoopEdges(reworkNodes, rawEdges))).toEqual([
      reworkEdge,
      {
        id: 'executor-rework',
        fromNodeId: 'executor',
        toNodeId: 'planner',
        condition: 'manual',
        maxIterations: 3
      },
      {
        id: 'auditor-rework',
        fromNodeId: 'auditor',
        toNodeId: 'planner',
        condition: 'on-failure',
        maxIterations: 1
      }
    ])
    expect(guardValue(validateTriadLoopEdges(reworkNodes, []))).toEqual([])
  })

  it('rejects non-array or non-object loop edge payloads', () => {
    for (const raw of [undefined, null, 'edge', { ...reworkEdge }, [null], [reworkEdge, 'edge']]) {
      expect(guardFailure(validateTriadLoopEdges(reworkNodes, raw))).toBe('dag_invalid_loop_edges')
    }
  })

  it('rejects malformed ids, endpoints, and ancestor relations', () => {
    expect(guardFailure(validateTriadLoopEdges(reworkNodes, [{ ...reworkEdge, id: '   ' }]))).toBe(
      'dag_empty_loop_edge_id'
    )
    expect(guardFailure(validateTriadLoopEdges(reworkNodes, [reworkEdge, { ...reworkEdge }]))).toBe(
      'dag_duplicate_loop_edge_id'
    )
    expect(
      guardFailure(validateTriadLoopEdges(reworkNodes, [{ ...reworkEdge, fromNodeId: '  ' }]))
    ).toBe('dag_empty_loop_endpoint')
    expect(
      guardFailure(
        validateTriadLoopEdges(reworkNodes, [
          { ...reworkEdge, fromNodeId: 'executor', toNodeId: 'executor' }
        ])
      )
    ).toBe('dag_self_loop_edge')
    expect(
      guardFailure(validateTriadLoopEdges(reworkNodes, [{ ...reworkEdge, fromNodeId: 'ghost' }]))
    ).toBe('dag_unknown_loop_endpoint')
    expect(
      guardFailure(
        validateTriadLoopEdges(reworkNodes, [
          { ...reworkEdge, fromNodeId: 'planner', toNodeId: 'executor' }
        ])
      )
    ).toBe('dag_loop_not_ancestor')
  })

  it('rejects out-of-range limits and unknown conditions', () => {
    for (const maxIterations of [0, 4, 1.5, '2', Number.NaN]) {
      expect(
        guardFailure(validateTriadLoopEdges(reworkNodes, [{ ...reworkEdge, maxIterations }]))
      ).toBe('dag_invalid_loop_max_iterations')
    }
    expect(
      guardFailure(validateTriadLoopEdges(reworkNodes, [{ ...reworkEdge, condition: 'always' }]))
    ).toBe('dag_invalid_loop_condition')
  })
})

describe('collectLoopReworkResetNodeIds', () => {
  it('returns the target and every downstream node in deterministic breadth-first order', () => {
    const archive: TriadDagNode = {
      id: 'archive',
      label: 'Archive',
      kind: 'agent',
      agent: 'advisor',
      dependsOn: ['red-team']
    }
    expect(
      guardValue(
        collectLoopReworkResetNodeIds([...reworkNodes, archive], {
          fromNodeId: 'red-team',
          toNodeId: 'executor'
        })
      )
    ).toEqual(['executor', 'red-team', 'auditor', 'archive'])
    expect(
      guardValue(
        collectLoopReworkResetNodeIds(reworkNodes, {
          fromNodeId: ' red-team ',
          toNodeId: ' executor '
        })
      )
    ).toEqual(['executor', 'red-team', 'auditor'])
  })

  it('rejects non-ancestor, self, and unknown loop endpoints', () => {
    expect(
      guardFailure(
        collectLoopReworkResetNodeIds(reworkNodes, {
          fromNodeId: 'planner',
          toNodeId: 'executor'
        })
      )
    ).toBe('dag_loop_not_ancestor')
    expect(
      guardFailure(
        collectLoopReworkResetNodeIds(reworkNodes, {
          fromNodeId: 'executor',
          toNodeId: 'executor'
        })
      )
    ).toBe('dag_loop_not_ancestor')
    expect(
      guardFailure(
        collectLoopReworkResetNodeIds(reworkNodes, {
          fromNodeId: 'ghost',
          toNodeId: 'executor'
        })
      )
    ).toBe('dag_unknown_loop_endpoint')
  })
})

describe('applyTriadLoopRework', () => {
  it('resets the rework subtree, increments attempts, strips stale fields, and counts the loop', () => {
    const states: TriadDagNodeRuntimeState[] = [
      { nodeId: 'planner', status: 'completed', attemptCount: 1 },
      withStaleFields({ nodeId: 'executor', status: 'completed', attemptCount: 1 }),
      withStaleFields({ nodeId: 'red-team', status: 'completed', attemptCount: 2 }),
      withStaleFields({ nodeId: 'auditor', status: 'completed', attemptCount: 0 })
    ]
    const initialCounts: TriadLoopEdgeCountMap = { 'red-team-rework': 0 }
    const result = reworkValue(
      applyTriadLoopRework({
        template: reworkTemplate,
        edgeId: 'red-team-rework',
        states,
        loopCounts: initialCounts
      })
    )
    expect(result.resetNodeIds).toEqual(['executor', 'red-team', 'auditor'])
    expect(result.loopCounts).toEqual({ 'red-team-rework': 1 })
    expect(result.loopCounts).not.toBe(initialCounts)
    expect(initialCounts['red-team-rework']).toBe(0)
    expect(result.states).toEqual([
      { nodeId: 'planner', status: 'completed', attemptCount: 1 },
      { nodeId: 'executor', status: 'pending', attemptCount: 2 },
      { nodeId: 'red-team', status: 'pending', attemptCount: 3 },
      { nodeId: 'auditor', status: 'pending', attemptCount: 1 }
    ])
    expect(result.states[0]).toBe(states[0])
    const resetRedTeam = result.states.find((state) => state.nodeId === 'red-team')
    expect(resetRedTeam).not.toHaveProperty('operationId')
    expect(resetRedTeam).not.toHaveProperty('deliveryStatus')
    expect(resetRedTeam).not.toHaveProperty('reason')
    expect(states[1]?.status).toBe('completed')
  })

  it('deduplicates repeated state ids, preserves pending attempts, and appends missing nodes', () => {
    const result = reworkValue(
      applyTriadLoopRework({
        template: reworkTemplate,
        edgeId: 'red-team-rework',
        states: [
          { nodeId: 'planner', status: 'completed', attemptCount: 5 },
          { nodeId: 'executor', status: 'completed', attemptCount: 1 },
          { nodeId: 'executor', status: 'awaiting_gate', attemptCount: 4 },
          { nodeId: 'red-team', status: 'pending', attemptCount: 2 }
        ],
        loopCounts: {}
      })
    )
    expect(result.states).toEqual([
      { nodeId: 'planner', status: 'completed', attemptCount: 5 },
      { nodeId: 'executor', status: 'pending', attemptCount: 5 },
      { nodeId: 'red-team', status: 'pending', attemptCount: 2 },
      { nodeId: 'auditor', status: 'pending', attemptCount: 0 }
    ])
    expect(result.loopCounts).toEqual({ 'red-team-rework': 1 })
  })

  it('reports missing loop edges, invalid counts, and exhausted limits', () => {
    expect(
      guardFailure(
        applyTriadLoopRework({
          template: reworkTemplate,
          edgeId: 'missing-edge',
          states: completedStates,
          loopCounts: {}
        })
      )
    ).toBe('loop_edge_not_found')
    for (const count of [-1, 1.5, Number.NaN]) {
      expect(
        guardFailure(
          applyTriadLoopRework({
            template: reworkTemplate,
            edgeId: 'red-team-rework',
            states: completedStates,
            loopCounts: { 'red-team-rework': count }
          })
        )
      ).toBe('dag_invalid_loop_count')
    }
    expect(
      guardFailure(
        applyTriadLoopRework({
          template: reworkTemplate,
          edgeId: 'red-team-rework',
          states: completedStates,
          loopCounts: { 'red-team-rework': 2 }
        })
      )
    ).toBe('loop_limit_reached')
  })

  it('refuses to reset a running node', () => {
    const states: TriadDagNodeRuntimeState[] = completedStates.map((state) =>
      state.nodeId === 'executor' ? { ...state, status: 'running' } : state
    )
    expect(
      guardFailure(
        applyTriadLoopRework({
          template: reworkTemplate,
          edgeId: 'red-team-rework',
          states,
          loopCounts: {}
        })
      )
    ).toBe('loop_node_running')
  })
})

describe('createTriadBuiltinWorkflowTemplates', () => {
  it('returns deterministic templates with valid slots, role labels, and loop edges', () => {
    const first = createTriadBuiltinWorkflowTemplates()
    const second = createTriadBuiltinWorkflowTemplates()
    expect(first).toEqual(second)
    expect(first).not.toBe(second)
    expect(first.map((template) => template.id)).toEqual([
      'multi-role-review-flow',
      'arena-compete-flow',
      't0-solo-flow',
      't1-duo-flow',
      't2-squad-flow'
    ])
    const validated = first.map((template) => dagValue(validateTriadDagTemplate(template)))
    for (const { template } of validated) {
      for (const node of template.nodes) {
        expect(['coordinator', 'executor', 'advisor']).toContain(node.agent)
      }
    }
    const review = validated.find(({ template }) => template.id === 'multi-role-review-flow')
    expect(review).toBeDefined()
    if (review === undefined) {
      throw new Error('missing multi-role-review-flow template')
    }
    expect(review.template.nodes.map((node) => node.roleLabel)).toEqual([
      'Planner',
      'Executor',
      'Red Team',
      'Auditor'
    ])
    expect(review.template.loopEdges).toEqual([
      reworkEdge,
      {
        id: 'auditor-rework',
        fromNodeId: 'auditor',
        toNodeId: 'executor',
        condition: 'on-reject',
        maxIterations: 2
      }
    ])
    const arena = validated.find(({ template }) => template.id === 'arena-compete-flow')
    expect(arena).toBeDefined()
    if (arena === undefined) {
      throw new Error('missing arena-compete-flow template')
    }
    expect(arena.template.nodes.map((node) => node.roleLabel)).toEqual([
      'Competitor A',
      'Competitor B',
      'Judge'
    ])
    expect(arena.template.loopEdges).toBeUndefined()

    const t0 = dagValue(validateTriadDagTemplate(createTriadTierWorkflowTemplate('t0-solo')))
    const t1 = dagValue(validateTriadDagTemplate(createTriadTierWorkflowTemplate('t1-duo')))
    const t2 = dagValue(validateTriadDagTemplate(createTriadTierWorkflowTemplate('t2-squad')))
    expect(t0.template.nodes.map((node) => node.id)).toEqual(['executor'])
    expect(t1.template.nodes.map((node) => node.id)).toEqual(['executor', 'reviewer'])
    expect(t1.template.loopEdges?.map((edge) => edge.id)).toEqual(['reviewer-rework'])
    expect(t2.template.nodes.map((node) => node.id)).toEqual([
      'planner',
      'executor',
      'red-team',
      'auditor'
    ])
    expect(t2.template.nodes[0]?.interactionMode).toBe('plan')
    expect(t2.template.nodes[1]?.gateBefore).toBe(true)
  })
})
