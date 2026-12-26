import type { TriadDagTemplate } from './triad-dag-contract'
import type { TriadGroupTier } from './triad-group-contract'

export function createTriadTierWorkflowTemplate(tier: TriadGroupTier): TriadDagTemplate {
  if (tier === 't0-solo') {
    return {
      version: 1,
      id: 't0-solo-flow',
      name: 'T0 Solo',
      maxConcurrency: 1,
      nodes: [
        {
          id: 'executor',
          label: 'Executor',
          kind: 'agent',
          agent: 'executor',
          roleLabel: 'Executor',
          dependsOn: [],
          worktreePolicy: 'shared',
          position: { x: 0, y: 0 }
        }
      ]
    }
  }
  if (tier === 't1-duo') {
    return {
      version: 1,
      id: 't1-duo-flow',
      name: 'T1 Duo',
      maxConcurrency: 2,
      nodes: [
        {
          id: 'executor',
          label: 'Executor',
          kind: 'agent',
          agent: 'executor',
          roleLabel: 'Executor',
          dependsOn: [],
          worktreePolicy: 'shared',
          position: { x: 0, y: 0 }
        },
        {
          id: 'reviewer',
          label: 'Reviewer',
          kind: 'agent',
          agent: 'advisor',
          roleLabel: 'Reviewer',
          dependsOn: ['executor'],
          worktreePolicy: 'shared',
          position: { x: 260, y: 0 }
        }
      ],
      loopEdges: [
        {
          id: 'reviewer-rework',
          fromNodeId: 'reviewer',
          toNodeId: 'executor',
          condition: 'on-reject',
          maxIterations: 2
        }
      ]
    }
  }
  return {
    version: 1,
    id: 't2-squad-flow',
    name: 'T2 Squad',
    maxConcurrency: 3,
    nodes: [
      {
        id: 'planner',
        label: 'Planner',
        kind: 'agent',
        agent: 'coordinator',
        roleLabel: 'Planner',
        interactionMode: 'plan',
        dependsOn: [],
        worktreePolicy: 'shared',
        position: { x: 0, y: 0 }
      },
      {
        id: 'executor',
        label: 'Executor',
        kind: 'agent',
        agent: 'executor',
        roleLabel: 'Executor',
        dependsOn: ['planner'],
        gateBefore: true,
        worktreePolicy: 'shared',
        position: { x: 260, y: 0 }
      },
      {
        id: 'red-team',
        label: 'Red Team',
        kind: 'agent',
        agent: 'advisor',
        roleLabel: 'Red Team',
        dependsOn: ['executor'],
        worktreePolicy: 'shared',
        position: { x: 520, y: -110 }
      },
      {
        id: 'auditor',
        label: 'Auditor',
        kind: 'agent',
        agent: 'advisor',
        roleLabel: 'Auditor',
        dependsOn: ['executor'],
        worktreePolicy: 'shared',
        position: { x: 520, y: 110 }
      }
    ],
    loopEdges: [
      {
        id: 'red-team-rework',
        fromNodeId: 'red-team',
        toNodeId: 'executor',
        condition: 'on-reject',
        maxIterations: 2
      },
      {
        id: 'auditor-rework',
        fromNodeId: 'auditor',
        toNodeId: 'executor',
        condition: 'on-reject',
        maxIterations: 2
      }
    ]
  }
}

export function createTriadBuiltinWorkflowTemplates(): TriadDagTemplate[] {
  return [
    {
      version: 1,
      id: 'multi-role-review-flow',
      name: 'Multi-Role Review Flow',
      maxConcurrency: 3,
      nodes: [
        {
          id: 'planner',
          label: 'Planner',
          kind: 'agent',
          agent: 'coordinator',
          roleLabel: 'Planner',
          dependsOn: [],
          worktreePolicy: 'shared',
          position: { x: 0, y: 0 }
        },
        {
          id: 'executor',
          label: 'Executor',
          kind: 'agent',
          agent: 'executor',
          roleLabel: 'Executor',
          dependsOn: ['planner'],
          worktreePolicy: 'isolated',
          position: { x: 260, y: 0 }
        },
        {
          id: 'red-team',
          label: 'Red Team',
          kind: 'agent',
          agent: 'advisor',
          roleLabel: 'Red Team',
          dependsOn: ['executor'],
          worktreePolicy: 'shared',
          position: { x: 520, y: -110 }
        },
        {
          id: 'auditor',
          label: 'Auditor',
          kind: 'agent',
          agent: 'advisor',
          roleLabel: 'Auditor',
          dependsOn: ['executor'],
          worktreePolicy: 'shared',
          position: { x: 520, y: 110 }
        }
      ],
      loopEdges: [
        {
          id: 'red-team-rework',
          fromNodeId: 'red-team',
          toNodeId: 'executor',
          condition: 'on-reject',
          maxIterations: 2
        },
        {
          id: 'auditor-rework',
          fromNodeId: 'auditor',
          toNodeId: 'executor',
          condition: 'on-reject',
          maxIterations: 2
        }
      ]
    },
    {
      version: 1,
      id: 'arena-compete-flow',
      name: 'Arena Compete Flow',
      maxConcurrency: 3,
      nodes: [
        {
          id: 'competitor-1',
          label: 'Competitor A',
          kind: 'agent',
          agent: 'coordinator',
          roleLabel: 'Competitor A',
          dependsOn: [],
          worktreePolicy: 'isolated',
          position: { x: 0, y: -110 }
        },
        {
          id: 'competitor-2',
          label: 'Competitor B',
          kind: 'agent',
          agent: 'executor',
          roleLabel: 'Competitor B',
          dependsOn: [],
          worktreePolicy: 'isolated',
          position: { x: 0, y: 110 }
        },
        {
          id: 'judge',
          label: 'Judge',
          kind: 'agent',
          agent: 'advisor',
          roleLabel: 'Judge',
          dependsOn: ['competitor-1', 'competitor-2'],
          worktreePolicy: 'shared',
          position: { x: 260, y: 0 }
        }
      ]
    },
    createTriadTierWorkflowTemplate('t0-solo'),
    createTriadTierWorkflowTemplate('t1-duo'),
    createTriadTierWorkflowTemplate('t2-squad')
  ]
}
