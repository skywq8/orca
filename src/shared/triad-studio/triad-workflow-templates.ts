import type { TriadDagTemplate } from './triad-dag-contract'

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
    }
  ]
}
