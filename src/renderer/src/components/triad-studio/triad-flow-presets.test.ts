import { describe, expect, it } from 'vitest'
import type {
  TriadDagNode,
  TriadDagTemplate
} from '../../../../shared/triad-studio/triad-dag-contract'
import { TRIAD_DAG_MAX_NODES } from '../../../../shared/triad-studio/triad-dag-contract'
import { appendTriadRolePresetNode, TRIAD_ROLE_PRESETS, withReworkNote } from './triad-flow-presets'

function node(id: string, over: Partial<TriadDagNode> = {}): TriadDagNode {
  return { id, label: id, kind: 'agent', dependsOn: [], ...over }
}

function template(nodes: TriadDagNode[]): TriadDagTemplate {
  return {
    version: 1,
    id: 'tpl',
    name: 'Template',
    maxConcurrency: 2,
    nodes
  }
}

describe('TRIAD_ROLE_PRESETS', () => {
  it('declares four unique role presets with stable roles and worktree policies', () => {
    expect(TRIAD_ROLE_PRESETS.map((preset) => preset.id)).toEqual([
      'planner',
      'executor',
      'redteam',
      'auditor'
    ])
    expect(new Set(TRIAD_ROLE_PRESETS.map((preset) => preset.id)).size).toBe(4)
    expect(TRIAD_ROLE_PRESETS.map((preset) => [preset.role, preset.worktreePolicy])).toEqual([
      ['coordinator', 'shared'],
      ['executor', 'isolated'],
      ['advisor', 'isolated'],
      ['advisor', 'shared']
    ])
  })

  it('requires the standard VERDICT convention in redteam and auditor prompts', () => {
    const prompts = TRIAD_ROLE_PRESETS.filter(
      (preset) => preset.id === 'redteam' || preset.id === 'auditor'
    )
    expect(prompts).toHaveLength(2)
    for (const preset of prompts) {
      expect(preset.promptTemplate).toContain('[VERDICT: APPROVE]')
      expect(preset.promptTemplate).toContain('[VERDICT: REJECT]')
      expect(preset.promptTemplate).toContain('[P0]')
    }
  })
})

describe('appendTriadRolePresetNode', () => {
  it('creates default preset nodes on empty templates and honors trimmed copy overrides', () => {
    const first = appendTriadRolePresetNode(template([]), 'planner', {
      label: '  ',
      roleLabel: ' Lead ',
      promptTemplate: ' '
    })
    expect(first.nodes).toEqual([
      {
        id: 'preset-planner',
        label: 'planner',
        kind: 'agent',
        agent: 'coordinator',
        roleLabel: 'Lead',
        promptTemplate:
          'Break the goal into clear steps, assign owners, and list acceptance checks before execution.',
        worktreePolicy: 'shared',
        dependsOn: [],
        position: { x: 0, y: 0 }
      }
    ])
    expect(appendTriadRolePresetNode(template([]), 'redteam').nodes[0]?.label).toBe('redteam')
  })

  it('chains appended presets from the tail, positions them to the right, and dedupes ids', () => {
    const seeded = appendTriadRolePresetNode(template([node('plan')]), 'executor')
    expect(seeded.nodes[1]).toMatchObject({
      id: 'preset-executor',
      dependsOn: ['plan'],
      position: { x: 280, y: 0 }
    })
    const next = appendTriadRolePresetNode(seeded, 'redteam', { label: 'Red Team 2' })
    expect(next.nodes[2]).toMatchObject({
      id: 'preset-redteam',
      label: 'Red Team 2',
      dependsOn: ['preset-executor'],
      position: { x: 560, y: 0 }
    })
    const repeated = appendTriadRolePresetNode(
      appendTriadRolePresetNode(template([]), 'planner'),
      'planner'
    )
    expect(repeated.nodes.map((item) => item.id)).toEqual(['preset-planner', 'preset-planner-2'])
    expect(repeated.nodes[1]?.dependsOn).toEqual(['preset-planner'])
    const occupied = appendTriadRolePresetNode(template([node('preset-auditor')]), 'auditor')
    expect(occupied.nodes.map((item) => item.id)).toEqual(['preset-auditor', 'preset-auditor-2'])
  })

  it('refuses to append once the template reaches TRIAD_DAG_MAX_NODES', () => {
    const full = template(
      Array.from({ length: TRIAD_DAG_MAX_NODES }, (_, index) => node(`n${index}`))
    )
    expect(appendTriadRolePresetNode(full, 'planner')).toBe(full)
    const almost = template(
      Array.from({ length: TRIAD_DAG_MAX_NODES - 1 }, (_, index) => node(`n${index}`))
    )
    expect(appendTriadRolePresetNode(almost, 'planner').nodes).toHaveLength(TRIAD_DAG_MAX_NODES)
  })
})

describe('withReworkNote', () => {
  const base = template([
    node('plan', { promptTemplate: 'Plan the work.  ' }),
    node('build', { dependsOn: ['plan'] })
  ])

  it('appends a trimmed note to the target prompt without mutating the source template', () => {
    const noted = withReworkNote(base, ' plan ', '  fix the failing check  ')
    expect(noted).not.toBe(base)
    expect(noted.nodes.find((item) => item.id === 'plan')?.promptTemplate).toBe(
      'Plan the work.\n\nfix the failing check'
    )
    expect(noted.nodes.find((item) => item.id === 'build')).toBe(base.nodes[1])
    expect(base.nodes[0]?.promptTemplate).toBe('Plan the work.  ')
    const fresh = withReworkNote(base, 'build', 'tighten tests')
    expect(fresh.nodes[1]?.promptTemplate).toBe('tighten tests')
    expect(fresh.nodes[0]).toBe(base.nodes[0])
  })

  it('returns the original template for blank notes or unknown targets', () => {
    expect(withReworkNote(base, 'plan', '   ')).toBe(base)
    expect(withReworkNote(base, 'ghost', 'note')).toBe(base)
    expect(withReworkNote(base, ' ', 'note')).toBe(base)
  })
})
