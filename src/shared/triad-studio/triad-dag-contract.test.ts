import { describe, expect, it } from 'vitest'
import {
  createDefaultTriadDagTemplate,
  isTriadWorktreePolicy,
  selectReadyTriadDagNodes,
  validateTriadDagTemplate
} from './triad-dag-contract'
import type {
  TriadDagNode,
  TriadDagNodeRuntimeState,
  TriadDagTemplate,
  TriadDagValidatedResult
} from './triad-dag-contract'
import type { TriadGuardResult } from './triad-types'

function dagValue(result: TriadGuardResult<TriadDagValidatedResult>): TriadDagValidatedResult {
  if (!result.ok) {
    throw new Error(`${result.code}: ${result.message}`)
  }
  return result.value
}

function dagFailure(result: TriadGuardResult<TriadDagValidatedResult>): string {
  expect(result.ok).toBe(false)
  if (result.ok) {
    return 'unexpected-success'
  }
  return result.code
}

function templateOf(nodes: TriadDagNode[], maxConcurrency = 3): TriadDagTemplate {
  return { version: 1, id: 'template-1', name: 'Test DAG', maxConcurrency, nodes }
}

function statesOf(
  ...entries: [string, TriadDagNodeRuntimeState['status']][]
): TriadDagNodeRuntimeState[] {
  return entries.map(([nodeId, status]) => ({ nodeId, status, attemptCount: 0 }))
}

const root: TriadDagNode = {
  id: 'root',
  label: 'Root',
  kind: 'agent',
  agent: 'claude',
  dependsOn: []
}
const branchA: TriadDagNode = {
  id: 'branch-a',
  label: 'Branch A',
  kind: 'agent',
  agent: 'claude',
  dependsOn: ['root']
}
const branchB: TriadDagNode = {
  id: 'branch-b',
  label: 'Branch B',
  kind: 'gate',
  dependsOn: ['root']
}
const merge: TriadDagNode = {
  id: 'merge',
  label: 'Merge',
  kind: 'agent',
  agent: 'codex',
  dependsOn: ['branch-a', 'branch-b']
}
const diamond: TriadDagNode[] = [root, branchA, branchB, merge]

describe('createDefaultTriadDagTemplate', () => {
  it('produces a valid default template with coordinator -> executor -> advisor order', () => {
    const validated = dagValue(validateTriadDagTemplate(createDefaultTriadDagTemplate()))
    expect(validated.topologicalOrder).toEqual(['coordinator', 'executor', 'advisor'])
    expect(validated.template.id).toBe('default-triad-dag')
    expect(validated.template.maxConcurrency).toBe(3)
    expect(validated.template.nodes.map((node) => node.id)).toEqual([
      'coordinator',
      'executor',
      'advisor'
    ])
    expect(validated.template.nodes.find((node) => node.id === 'advisor')?.maxRetries).toBe(0)
  })
})

describe('validateTriadDagTemplate', () => {
  it('accepts a diamond DAG and emits a deterministic topological order', () => {
    const validated = dagValue(validateTriadDagTemplate(templateOf(diamond)))
    expect(validated.topologicalOrder).toEqual(['root', 'branch-a', 'branch-b', 'merge'])
  })

  it('normalizes ids and deduplicates trimmed dependencies', () => {
    const validated = dagValue(
      validateTriadDagTemplate({
        version: 1,
        id: '  template-1  ',
        name: '  Spaced DAG  ',
        maxConcurrency: 2,
        nodes: [
          { id: ' root ', label: ' Root ', kind: 'agent', agent: ' claude ', dependsOn: [] },
          {
            id: ' child ',
            label: ' Child ',
            kind: 'gate',
            dependsOn: [' root ', 'root', ' root']
          }
        ]
      })
    )
    expect(validated.template.id).toBe('template-1')
    expect(validated.template.name).toBe('Spaced DAG')
    expect(validated.template.nodes.map((node) => node.id)).toEqual(['root', 'child'])
    expect(validated.template.nodes.map((node) => node.label)).toEqual(['Root', 'Child'])
    expect(validated.template.nodes[0]?.agent).toBe('claude')
    expect(validated.template.nodes[1]?.dependsOn).toEqual(['root'])
    expect(validated.topologicalOrder).toEqual(['root', 'child'])
  })

  it('rejects cycles and invalid graphs', () => {
    expect(
      dagFailure(
        validateTriadDagTemplate(
          templateOf([
            { id: 'a', label: 'A', kind: 'gate', dependsOn: ['b'] },
            { id: 'b', label: 'B', kind: 'gate', dependsOn: ['a'] }
          ])
        )
      )
    ).toBe('dag_cycle_detected')

    expect(
      dagFailure(
        validateTriadDagTemplate(
          templateOf([
            { id: 'a', label: 'A', kind: 'gate', dependsOn: ['c'] },
            { id: 'b', label: 'B', kind: 'gate', dependsOn: ['a'] },
            { id: 'c', label: 'C', kind: 'gate', dependsOn: ['b'] }
          ])
        )
      )
    ).toBe('dag_cycle_detected')

    expect(
      dagFailure(
        validateTriadDagTemplate(
          templateOf([{ id: 'a', label: 'A', kind: 'gate', dependsOn: ['a'] }])
        )
      )
    ).toBe('dag_self_dependency')

    expect(
      dagFailure(
        validateTriadDagTemplate(
          templateOf([{ id: 'a', label: 'A', kind: 'gate', dependsOn: ['missing'] }])
        )
      )
    ).toBe('dag_unknown_dependency')

    const tooMany: TriadDagNode[] = Array.from({ length: 13 }, (_, index) => ({
      id: `node-${index}`,
      label: `Node ${index}`,
      kind: 'gate',
      dependsOn: []
    }))
    expect(dagFailure(validateTriadDagTemplate(templateOf(tooMany)))).toBe('dag_invalid_node_count')

    expect(dagFailure(validateTriadDagTemplate(templateOf([root], 4)))).toBe(
      'dag_invalid_max_concurrency'
    )
    expect(dagFailure(validateTriadDagTemplate(templateOf([root], 0)))).toBe(
      'dag_invalid_max_concurrency'
    )

    expect(
      dagFailure(
        validateTriadDagTemplate(
          templateOf([{ id: 'a', label: 'A', kind: 'agent', agent: '   ', dependsOn: [] }])
        )
      )
    ).toBe('dag_agent_required')

    expect(
      dagFailure(
        validateTriadDagTemplate(
          templateOf([{ id: 'a', label: 'A', kind: 'gate', dependsOn: [], maxRetries: 2 }])
        )
      )
    ).toBe('dag_invalid_max_retries')

    expect(
      dagFailure(
        validateTriadDagTemplate(
          templateOf([
            { id: 'a', label: 'A', kind: 'gate', dependsOn: [] },
            { id: ' a ', label: 'A again', kind: 'gate', dependsOn: [] }
          ])
        )
      )
    ).toBe('dag_duplicate_node_id')

    expect(
      dagFailure(
        validateTriadDagTemplate(
          templateOf([{ id: '   ', label: 'A', kind: 'gate', dependsOn: [] }])
        )
      )
    ).toBe('dag_empty_node_id')
  })
})

describe('selectReadyTriadDagNodes', () => {
  const template = templateOf(diamond)

  it('only returns pending nodes whose dependencies are all completed', () => {
    expect(
      selectReadyTriadDagNodes(
        template,
        statesOf(
          ['root', 'pending'],
          ['branch-a', 'pending'],
          ['branch-b', 'pending'],
          ['merge', 'pending']
        )
      )
    ).toEqual(['root'])

    expect(
      selectReadyTriadDagNodes(
        template,
        statesOf(
          ['root', 'completed'],
          ['branch-a', 'pending'],
          ['branch-b', 'pending'],
          ['merge', 'pending']
        )
      )
    ).toEqual(['branch-a', 'branch-b'])

    expect(
      selectReadyTriadDagNodes(
        template,
        statesOf(
          ['root', 'completed'],
          ['branch-a', 'completed'],
          ['branch-b', 'completed'],
          ['merge', 'pending']
        )
      )
    ).toEqual(['merge'])

    expect(selectReadyTriadDagNodes(template, statesOf())).toEqual([])
  })

  it('respects maxConcurrency minus already running nodes', () => {
    const completedRoot = statesOf(
      ['root', 'completed'],
      ['branch-a', 'pending'],
      ['branch-b', 'pending'],
      ['merge', 'pending']
    )
    expect(selectReadyTriadDagNodes(templateOf(diamond, 1), completedRoot)).toEqual(['branch-a'])

    const oneRunning = statesOf(
      ['root', 'completed'],
      ['branch-a', 'running'],
      ['branch-b', 'pending'],
      ['merge', 'pending']
    )
    expect(selectReadyTriadDagNodes(templateOf(diamond, 2), oneRunning)).toEqual(['branch-b'])
    expect(selectReadyTriadDagNodes(templateOf(diamond, 1), oneRunning)).toEqual([])
  })
})

describe('worktreePolicy validation', () => {
  it('accepts isolated, shared and missing policies while preserving the value', () => {
    for (const policy of ['isolated', 'shared', undefined] as const) {
      const node: TriadDagNode = { ...root, worktreePolicy: policy }
      const value = dagValue(validateTriadDagTemplate(templateOf([node]))).template.nodes[0]
      expect(value?.worktreePolicy).toBe(policy)
    }
  })

  it('only accepts isolated or shared as a policy', () => {
    expect(isTriadWorktreePolicy('isolated')).toBe(true)
    expect(isTriadWorktreePolicy('shared')).toBe(true)
    expect(isTriadWorktreePolicy('other')).toBe(false)
    expect(isTriadWorktreePolicy(null)).toBe(false)
    expect(isTriadWorktreePolicy(1)).toBe(false)
  })

  it('rejects an unknown worktreePolicy with dag_invalid_worktree_policy', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: builds a raw invalid policy value on purpose to exercise the runtime validator.
    const node = { ...root, worktreePolicy: 'elsewhere' } as unknown as TriadDagNode
    expect(dagFailure(validateTriadDagTemplate(templateOf([node])))).toBe(
      'dag_invalid_worktree_policy'
    )
  })
})
