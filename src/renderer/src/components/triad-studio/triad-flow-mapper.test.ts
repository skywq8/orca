import { describe, expect, it } from 'vitest'
import type {
  TriadDagLoopEdge,
  TriadDagNode,
  TriadDagTemplate
} from '../../../../shared/triad-studio/triad-dag-contract'
import {
  appendForwardDependencyEdge,
  applyFlowNodePositionChange,
  buildTriadFlowNodesAndEdges,
  mergeTriadDetectedAgents,
  TRIAD_FLOW_NODE_TYPE
} from './triad-flow-mapper'

function node(id: string, over: Partial<TriadDagNode> = {}): TriadDagNode {
  return { id, label: id, kind: 'agent', dependsOn: [], ...over }
}

function template(nodes: TriadDagNode[], loopEdges: TriadDagLoopEdge[] = []): TriadDagTemplate {
  return {
    version: 1,
    id: 'tpl',
    name: 'Template',
    maxConcurrency: 2,
    nodes,
    loopEdges
  }
}

describe('buildTriadFlowNodesAndEdges', () => {
  it('lays out nodes by dependency wave and preserves explicit positions', () => {
    const graph = buildTriadFlowNodesAndEdges(
      template([
        node('plan', { position: { x: 12, y: 34 } }),
        node('build', { dependsOn: ['plan'] }),
        node('review', { dependsOn: ['plan'] }),
        node('ship', { dependsOn: ['build', 'review'] })
      ])
    )
    expect(graph.nodes.map((item) => [item.id, item.position])).toEqual([
      ['plan', { x: 12, y: 34 }],
      ['build', { x: 280, y: -70 }],
      ['review', { x: 280, y: 70 }],
      ['ship', { x: 560, y: 0 }]
    ])
    expect(graph.nodes.every((item) => item.type === TRIAD_FLOW_NODE_TYPE)).toBe(true)
  })

  it('maps forward dependencies and dashed loop edges with runtime projections', () => {
    const graph = buildTriadFlowNodesAndEdges(
      template(
        [
          node('plan'),
          node('build', { dependsOn: ['plan'], worktreePolicy: 'isolated' }),
          node('review', { dependsOn: ['plan', 'build'] })
        ],
        [
          {
            id: 'retry-build',
            fromNodeId: 'build',
            toNodeId: 'plan',
            condition: 'on-failure',
            maxIterations: 3
          },
          {
            id: 'manual-loop',
            fromNodeId: 'review',
            toNodeId: 'plan',
            condition: 'manual',
            maxIterations: 2
          }
        ]
      ),
      {
        states: [
          { nodeId: 'plan', status: 'completed', attemptCount: 1 },
          { nodeId: 'build', status: 'failed', attemptCount: 2 }
        ],
        summaries: { plan: 'plan summary' },
        worktreeIds: { build: 'wt-build' },
        sessionIds: { plan: 'sess-plan' },
        loopCounts: { 'retry-build': 2, 'manual-loop': 1 },
        loopConditionLabel: (condition) =>
          condition === 'on-failure' ? 'On failure' : condition === 'manual' ? 'Manual' : 'Other'
      }
    )
    expect(graph.nodes[0]?.data).toMatchObject({
      status: 'completed',
      attemptCount: 1,
      summary: 'plan summary',
      sessionId: 'sess-plan',
      loopCount: 3
    })
    expect(graph.nodes[1]?.data).toMatchObject({
      status: 'failed',
      attemptCount: 2,
      worktreeId: 'wt-build',
      loopCount: 2
    })
    const forward = graph.edges.filter((edge) => edge.id.startsWith('forward-'))
    expect(
      forward.map((edge) => [edge.id, edge.source, edge.target, edge.type, edge.style])
    ).toEqual([
      [
        'forward-plan-build',
        'plan',
        'build',
        'smoothstep',
        { stroke: 'var(--triad-border-strong)', strokeWidth: 1.5 }
      ],
      [
        'forward-plan-review',
        'plan',
        'review',
        'smoothstep',
        { stroke: 'var(--triad-border-strong)', strokeWidth: 1.5 }
      ],
      [
        'forward-build-review',
        'build',
        'review',
        'smoothstep',
        { stroke: 'var(--triad-border-strong)', strokeWidth: 1.5 }
      ]
    ])
    const loops = graph.edges.filter((edge) => edge.id.startsWith('loop-'))
    expect(
      loops.map((edge) => [edge.id, edge.source, edge.target, edge.label, edge.style])
    ).toEqual([
      [
        'loop-retry-build',
        'build',
        'plan',
        'On failure 2/3',
        { stroke: 'var(--triad-ember)', strokeDasharray: '6 4', strokeWidth: 1.5 }
      ],
      [
        'loop-manual-loop',
        'review',
        'plan',
        'Manual 1/2',
        { stroke: 'var(--triad-ember)', strokeDasharray: '6 4', strokeWidth: 1.5 }
      ]
    ])
  })
})

describe('applyFlowNodePositionChange', () => {
  it('moves one node immutably and keeps unrelated node references', () => {
    const original = buildTriadFlowNodesAndEdges(
      template([node('plan'), node('build', { dependsOn: ['plan'] })])
    ).nodes
    const updated = applyFlowNodePositionChange(original, 'build', { x: 900, y: -50 })
    expect(original.find((item) => item.id === 'build')?.position).toEqual({ x: 280, y: 0 })
    expect(updated.find((item) => item.id === 'build')?.position).toEqual({ x: 900, y: -50 })
    expect(updated[0]).toBe(original[0])
    expect(updated[1]).not.toBe(original[1])
  })
})

describe('appendForwardDependencyEdge', () => {
  const base = template([
    node('plan'),
    node('build', { dependsOn: ['plan'] }),
    node('review', { dependsOn: ['build'] }),
    node('docs')
  ])

  it('rejects self edges, empty ids, unknown nodes, duplicates and dependency cycles', () => {
    expect(appendForwardDependencyEdge(base, 'plan', 'plan')).toBe(base)
    expect(appendForwardDependencyEdge(base, ' ', 'plan')).toBe(base)
    expect(appendForwardDependencyEdge(base, 'plan', '')).toBe(base)
    expect(appendForwardDependencyEdge(base, 'ghost', 'review')).toBe(base)
    expect(appendForwardDependencyEdge(base, 'plan', 'ghost')).toBe(base)
    expect(appendForwardDependencyEdge(base, 'plan', 'build')).toBe(base)
    expect(appendForwardDependencyEdge(base, 'build', 'plan')).toBe(base)
    expect(appendForwardDependencyEdge(base, 'review', 'plan')).toBe(base)
  })

  it('appends a trimmed dependency immutably and ignores repeated connections', () => {
    const updated = appendForwardDependencyEdge(base, ' docs ', ' review ')
    expect(updated).not.toBe(base)
    expect(base.nodes.find((item) => item.id === 'review')?.dependsOn).toEqual(['build'])
    expect(updated.nodes.find((item) => item.id === 'review')?.dependsOn).toEqual(['build', 'docs'])
    expect(appendForwardDependencyEdge(updated, 'docs', 'review')).toBe(updated)
  })
})

describe('mergeTriadDetectedAgents', () => {
  it('merges trimmed store and snapshot agents without duplicates', () => {
    expect(
      mergeTriadDetectedAgents(
        [' claude ', 'codex', '', 'claude '],
        ['codex', ' antigravity ', '  ']
      )
    ).toEqual(['claude', 'codex', 'antigravity'])
    expect(mergeTriadDetectedAgents(null, [' codex '])).toEqual(['codex'])
    expect(mergeTriadDetectedAgents(undefined, undefined)).toEqual([])
  })
})
