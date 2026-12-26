import { MarkerType } from '@xyflow/react'
import { describe, expect, it } from 'vitest'
import type {
  TriadDagLoopEdge,
  TriadDagNode,
  TriadDagTemplate
} from '../../../../shared/triad-studio/triad-dag-contract'
import { TRIAD_LOOP_DEFAULT_MAX_ITERATIONS } from '../../../../shared/triad-studio/triad-workflow-graph'
import {
  appendForwardDependencyEdge,
  applyFlowNodePositionChange,
  buildTriadFlowNodesAndEdges,
  computeTriadAutoLayoutPositions,
  connectTriadFlowNodes,
  mergeTriadDetectedAgents,
  removeTriadFlowElements,
  TRIAD_FLOW_LOOP_EDGE_TYPE,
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
      loops.map((edge) => [edge.id, edge.source, edge.target, edge.type, edge.data, edge.style])
    ).toEqual([
      [
        'loop-retry-build',
        'build',
        'plan',
        TRIAD_FLOW_LOOP_EDGE_TYPE,
        {
          loopEdgeId: 'retry-build',
          condition: 'on-failure',
          conditionLabel: 'On failure',
          count: 2,
          maxIterations: 3,
          laneIndex: 0,
          active: true
        },
        { stroke: 'var(--triad-ember)', strokeDasharray: '6 4', strokeWidth: 1.5 }
      ],
      [
        'loop-manual-loop',
        'review',
        'plan',
        TRIAD_FLOW_LOOP_EDGE_TYPE,
        {
          loopEdgeId: 'manual-loop',
          condition: 'manual',
          conditionLabel: 'Manual',
          count: 1,
          maxIterations: 2,
          laneIndex: 1,
          active: true
        },
        { stroke: 'var(--triad-ember)', strokeDasharray: '6 4', strokeWidth: 1.5 }
      ]
    ])
  })

  it('projects node permission and interaction modes for badges', () => {
    const graph = buildTriadFlowNodesAndEdges(
      template([
        node('build', { permissionMode: 'full-access', interactionMode: 'plan' }),
        node('review')
      ])
    )
    expect(graph.nodes[0]?.data).toMatchObject({
      permissionMode: 'full-access',
      interactionMode: 'plan'
    })
    expect(graph.nodes[1]?.data.permissionMode).toBeUndefined()
    expect(graph.nodes[1]?.data.interactionMode).toBeUndefined()
  })

  it('marks only active loop edges as animated', () => {
    const graph = buildTriadFlowNodesAndEdges(
      template(
        [node('plan'), node('build', { dependsOn: ['plan'] })],
        [
          {
            id: 'active',
            fromNodeId: 'build',
            toNodeId: 'plan',
            condition: 'on-reject',
            maxIterations: 2
          },
          {
            id: 'idle',
            fromNodeId: 'build',
            toNodeId: 'plan',
            condition: 'manual',
            maxIterations: 2
          }
        ]
      ),
      { loopCounts: { active: 1 } }
    )
    const active = graph.edges.find((edge) => edge.id === 'loop-active')
    const idle = graph.edges.find((edge) => edge.id === 'loop-idle')
    expect(active).toMatchObject({ animated: true, data: { active: true, count: 1 } })
    expect(idle).toMatchObject({ data: { active: false, count: 0 } })
    expect(idle?.animated).toBeUndefined()
  })

  it('animates running forward edges, highlights completed ones, and projects extended node fields', () => {
    const graph = buildTriadFlowNodesAndEdges(
      template([
        node('plan', {
          roleLabel: 'Coordinator',
          agent: 'claude',
          model: 'claude-sonnet',
          reasoningEffort: 'high',
          worktreePolicy: 'isolated'
        }),
        node('build', {
          dependsOn: ['plan'],
          reasoningEffort: 'medium',
          worktreePolicy: 'shared'
        }),
        node('done', { dependsOn: ['plan'] })
      ]),
      {
        states: [
          { nodeId: 'plan', status: 'completed', attemptCount: 1 },
          { nodeId: 'build', status: 'running', attemptCount: 2 },
          { nodeId: 'done', status: 'completed', attemptCount: 1 }
        ],
        durationsMs: { plan: 1200, build: 450 }
      }
    )
    const edgesById = new Map(graph.edges.map((edge) => [edge.id, edge]))
    expect(edgesById.get('forward-plan-build')).toMatchObject({
      animated: true,
      className: 'triad-edge-flowing',
      type: 'smoothstep',
      style: { stroke: 'var(--triad-beam)', strokeWidth: 1.5 }
    })
    const completedEdge = edgesById.get('forward-plan-done')
    expect(completedEdge).toMatchObject({
      type: 'smoothstep',
      style: { stroke: 'var(--triad-signal)', strokeWidth: 1.5 }
    })
    expect(completedEdge?.animated).toBeUndefined()
    expect(completedEdge?.className).toBeUndefined()
    expect(graph.nodes[0]?.data).toMatchObject({
      roleLabel: 'Coordinator',
      agent: 'claude',
      model: 'claude-sonnet',
      reasoningEffort: 'high',
      durationMs: 1200,
      worktreePolicy: 'isolated',
      status: 'completed',
      attemptCount: 1
    })
    expect(graph.nodes[1]?.data).toMatchObject({
      reasoningEffort: 'medium',
      durationMs: 450,
      worktreePolicy: 'shared',
      status: 'running',
      attemptCount: 2
    })
  })

  it('attaches closed arrow markers to forward and loop edges', () => {
    const graph = buildTriadFlowNodesAndEdges(
      template(
        [node('plan'), node('build', { dependsOn: ['plan'] })],
        [
          {
            id: 'retry',
            fromNodeId: 'build',
            toNodeId: 'plan',
            condition: 'on-failure',
            maxIterations: 2
          }
        ]
      )
    )
    expect(graph.edges.map((edge) => [edge.id, edge.markerEnd])).toEqual([
      [
        'forward-plan-build',
        { type: MarkerType.ArrowClosed, width: 16, height: 16, color: 'var(--triad-border-strong)' }
      ],
      [
        'loop-retry',
        { type: MarkerType.ArrowClosed, width: 16, height: 16, color: 'var(--triad-ember)' }
      ]
    ])
  })

  it('projects resolved role agents, loop sources, and gate flags', () => {
    const graph = buildTriadFlowNodesAndEdges(
      template(
        [
          node('plan', { agent: 'coordinator', gateBefore: true }),
          node('build', { dependsOn: ['plan'], agent: 'executor' }),
          node('review', { dependsOn: ['build'], agent: ' custom ' }),
          node('ship', { dependsOn: ['review'] })
        ],
        [
          {
            id: 'retry',
            fromNodeId: 'review',
            toNodeId: 'plan',
            condition: 'on-reject',
            maxIterations: 2
          }
        ]
      ),
      {
        roles: {
          coordinator: { agent: ' claude ', enabled: true },
          executor: { agent: 'codex', enabled: true },
          advisor: { agent: '', enabled: true }
        }
      }
    )
    const data = new Map(graph.nodes.map((item) => [item.id, item.data]))
    expect(data.get('plan')).toMatchObject({
      resolvedAgent: 'claude',
      hasLoopEdge: false,
      gateBefore: true
    })
    expect(data.get('build')).toMatchObject({ resolvedAgent: 'codex', hasLoopEdge: false })
    expect(data.get('review')).toMatchObject({ resolvedAgent: 'custom', hasLoopEdge: true })
    expect(data.get('ship')?.resolvedAgent).toBeUndefined()
    expect(data.get('ship')?.hasLoopEdge).toBe(false)
    expect(data.get('build')?.gateBefore).toBeUndefined()
  })
})

describe('computeTriadAutoLayoutPositions', () => {
  it('recomputes non-overlapping wave rows and preserves fields without mutating input', () => {
    const input = template([
      node('plan', {
        position: { x: 99, y: -99 },
        agent: 'claude',
        model: 'claude-sonnet',
        reasoningEffort: 'high',
        worktreePolicy: 'isolated'
      }),
      node('build', { dependsOn: ['plan'] }),
      node('review', { dependsOn: ['plan'] }),
      node('ship', { dependsOn: ['build', 'review'] })
    ])
    const laid = computeTriadAutoLayoutPositions(input)
    const positions = laid.nodes.map((item) => item.position ?? null)
    expect(positions).toEqual([
      { x: 0, y: 0 },
      { x: 280, y: -84 },
      { x: 280, y: 84 },
      { x: 560, y: 0 }
    ])
    expect(
      new Set(positions.map((position) => (position ? `${position.x}:${position.y}` : 'missing')))
        .size
    ).toBe(laid.nodes.length)
    expect(laid.nodes[0]).toMatchObject({
      agent: 'claude',
      model: 'claude-sonnet',
      reasoningEffort: 'high',
      worktreePolicy: 'isolated',
      position: { x: 0, y: 0 }
    })
    expect(input.nodes[0]?.position).toEqual({ x: 99, y: -99 })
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

describe('connectTriadFlowNodes', () => {
  const chain = template([
    node('plan'),
    node('build', { dependsOn: ['plan'] }),
    node('review', { dependsOn: ['build'] }),
    node('docs')
  ])

  it('adds a trimmed forward dependency for new downstream links', () => {
    const result = connectTriadFlowNodes(chain, ' docs ', ' review ')
    expect(result.kind).toBe('forward')
    expect(result.loopEdgeId).toBeUndefined()
    expect(chain.nodes.find((item) => item.id === 'review')?.dependsOn).toEqual(['build'])
    expect(result.template.nodes.find((item) => item.id === 'review')?.dependsOn).toEqual([
      'build',
      'docs'
    ])
  })

  it('turns a reverse ancestor link into an on-reject loop edge', () => {
    const result = connectTriadFlowNodes(chain, 'review', 'plan')
    expect(result.kind).toBe('loop')
    expect(result.loopEdgeId).toBe('rework-review-plan')
    expect(result.template.nodes).toBe(chain.nodes)
    expect(result.template.loopEdges).toEqual([
      {
        id: 'rework-review-plan',
        fromNodeId: 'review',
        toNodeId: 'plan',
        condition: 'on-reject',
        maxIterations: TRIAD_LOOP_DEFAULT_MAX_ITERATIONS
      }
    ])
  })

  it('returns noop for self, unknown, duplicate, and reverse-existing links', () => {
    expect(connectTriadFlowNodes(chain, 'review', 'review')).toEqual({
      template: chain,
      kind: 'noop'
    })
    expect(connectTriadFlowNodes(chain, 'ghost', 'plan')).toEqual({ template: chain, kind: 'noop' })
    expect(connectTriadFlowNodes(chain, 'plan', 'build')).toEqual({ template: chain, kind: 'noop' })
    const looped = connectTriadFlowNodes(chain, 'review', 'plan').template
    expect(connectTriadFlowNodes(looped, 'review', 'plan')).toEqual({
      template: looped,
      kind: 'noop'
    })
  })

  it('suffixes loop edge ids that collide with unrelated existing loop edges', () => {
    const occupied = template(chain.nodes, [
      {
        id: 'rework-review-plan',
        fromNodeId: 'docs',
        toNodeId: 'plan',
        condition: 'manual',
        maxIterations: 2
      }
    ])
    const result = connectTriadFlowNodes(occupied, 'review', 'plan')
    expect(result.kind).toBe('loop')
    expect(result.loopEdgeId).toBe('rework-review-plan-2')
    expect(result.template.loopEdges?.map((edge) => edge.id)).toEqual([
      'rework-review-plan',
      'rework-review-plan-2'
    ])
  })
})

describe('removeTriadFlowElements', () => {
  const graph = template(
    [
      node('plan'),
      node('build', { dependsOn: ['plan'] }),
      node('review', { dependsOn: ['plan', 'build'] }),
      node('ship', { dependsOn: ['review'] })
    ],
    [
      {
        id: 'retry-build',
        fromNodeId: 'build',
        toNodeId: 'plan',
        condition: 'on-failure',
        maxIterations: 2
      },
      {
        id: 'retry-review',
        fromNodeId: 'review',
        toNodeId: 'build',
        condition: 'on-reject',
        maxIterations: 3
      }
    ]
  )

  it('deletes a node along with dependencies and loop edges touching it', () => {
    const next = removeTriadFlowElements(graph, ['build'], [])
    expect(next.nodes.map((item) => [item.id, item.dependsOn])).toEqual([
      ['plan', []],
      ['review', ['plan']],
      ['ship', ['review']]
    ])
    expect(next.loopEdges).toEqual([])
    expect(graph.nodes).toHaveLength(4)
    expect(graph.loopEdges).toHaveLength(2)
  })

  it('removes only the forward dependency or loop edge named by id', () => {
    const withoutForward = removeTriadFlowElements(graph, [], ['forward-plan-review'])
    expect(withoutForward.nodes.find((item) => item.id === 'review')?.dependsOn).toEqual(['build'])
    expect(withoutForward.loopEdges).toHaveLength(2)
    const withoutLoop = removeTriadFlowElements(graph, [], ['loop-retry-build'])
    expect(withoutLoop.loopEdges?.map((edge) => edge.id)).toEqual(['retry-review'])
    expect(withoutLoop.nodes).toEqual(graph.nodes)
    expect(removeTriadFlowElements(graph, [], ['forward-ghost-review', 'loop-missing'])).toBe(graph)
  })

  it('refuses to delete the last remaining node', () => {
    const single = template([node('plan')])
    expect(removeTriadFlowElements(single, ['plan'], [])).toBe(single)
    expect(removeTriadFlowElements(graph, ['ghost'], [])).toBe(graph)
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
