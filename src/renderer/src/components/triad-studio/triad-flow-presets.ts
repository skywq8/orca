import type {
  TriadDagNode,
  TriadDagTemplate,
  TriadNodePosition,
  TriadWorktreePolicy
} from '../../../../shared/triad-studio/triad-dag-contract'
import { TRIAD_DAG_MAX_NODES } from '../../../../shared/triad-studio/triad-dag-contract'
import type { TriadRole } from '../../../../shared/triad-studio/triad-types'
import { computeDagWaves } from './triad-dag-waves'
import { TRIAD_FLOW_WAVE_GAP_X, TRIAD_FLOW_WAVE_GAP_Y } from './triad-flow-mapper'

export type TriadRolePresetId = 'planner' | 'executor' | 'redteam' | 'auditor'

export type TriadRolePreset = {
  readonly id: TriadRolePresetId
  readonly role: TriadRole
  readonly worktreePolicy: TriadWorktreePolicy
  readonly promptTemplate: string
}

export type TriadRolePresetCopy = {
  label?: string
  roleLabel?: string
  promptTemplate?: string
}

export const TRIAD_ROLE_PRESETS: readonly TriadRolePreset[] = [
  {
    id: 'planner',
    role: 'coordinator',
    worktreePolicy: 'shared',
    promptTemplate:
      'Break the goal into clear steps, assign owners, and list acceptance checks before execution.'
  },
  {
    id: 'executor',
    role: 'executor',
    worktreePolicy: 'isolated',
    promptTemplate:
      'Implement the assigned steps in your worktree, then report changed files and how you verified them.'
  },
  {
    id: 'redteam',
    role: 'advisor',
    worktreePolicy: 'isolated',
    promptTemplate:
      'Challenge the plan and implementation: list the weakest assumptions, concrete risks, and missing tests. End with [VERDICT: APPROVE] or [VERDICT: REJECT] and mark blocking issues as [P0].'
  },
  {
    id: 'auditor',
    role: 'advisor',
    worktreePolicy: 'shared',
    promptTemplate:
      'Audit the final result against the acceptance checks and summarize residual risks. End with [VERDICT: APPROVE] or [VERDICT: REJECT] and mark blocking issues as [P0].'
  }
]

const textOr = (value: string | undefined, fallback: string): string => {
  const trimmed = (value ?? '').trim()
  return trimmed.length > 0 ? trimmed : fallback
}

function effectivePositions(template: TriadDagTemplate): Map<string, TriadNodePosition> {
  const positions = new Map<string, TriadNodePosition>()
  for (const { waveIndex, nodeIds } of computeDagWaves(template.nodes)) {
    nodeIds.forEach((nodeId, index) =>
      positions.set(nodeId, {
        x: waveIndex * TRIAD_FLOW_WAVE_GAP_X,
        y: (index - (nodeIds.length - 1) / 2) * TRIAD_FLOW_WAVE_GAP_Y
      })
    )
  }
  for (const node of template.nodes) {
    if (node.position !== undefined) {
      positions.set(node.id, node.position)
    }
  }
  return positions
}

function presetNodePosition(template: TriadDagTemplate): TriadNodePosition {
  const last = template.nodes.at(-1)
  if (last === undefined) {
    return { x: 0, y: 0 }
  }
  const positions = effectivePositions(template)
  let maxX = -Infinity
  for (const position of positions.values()) {
    maxX = Math.max(maxX, position.x)
  }
  return { x: maxX + TRIAD_FLOW_WAVE_GAP_X, y: positions.get(last.id)?.y ?? 0 }
}

export function appendTriadRolePresetNode(
  template: TriadDagTemplate,
  presetId: TriadRolePresetId,
  copy: TriadRolePresetCopy = {}
): TriadDagTemplate {
  const preset = TRIAD_ROLE_PRESETS.find((item) => item.id === presetId)
  if (preset === undefined || template.nodes.length >= TRIAD_DAG_MAX_NODES) {
    return template
  }
  const baseId = `preset-${preset.id}`
  let id = baseId
  for (let suffix = 2; template.nodes.some((node) => node.id === id); suffix += 1) {
    id = `${baseId}-${suffix}`
  }
  const tail = template.nodes.at(-1)
  const node: TriadDagNode = {
    id,
    label: textOr(copy.label, preset.id),
    kind: 'agent',
    agent: preset.role,
    roleLabel: textOr(copy.roleLabel, preset.role),
    promptTemplate: textOr(copy.promptTemplate, preset.promptTemplate),
    worktreePolicy: preset.worktreePolicy,
    dependsOn: tail === undefined ? [] : [tail.id],
    position: presetNodePosition(template)
  }
  return { ...template, nodes: [...template.nodes, node] }
}

export function withReworkNote(
  template: TriadDagTemplate,
  targetNodeId: string,
  note: string
): TriadDagTemplate {
  const trimmed = note.trim()
  const targetId = targetNodeId.trim()
  const target = template.nodes.find((node) => node.id === targetId)
  if (trimmed.length === 0 || target === undefined) {
    return template
  }
  const base = (target.promptTemplate ?? '').trimEnd()
  const promptTemplate = base.length > 0 ? `${base}\n\n${trimmed}` : trimmed
  return {
    ...template,
    nodes: template.nodes.map((node) => (node.id === targetId ? { ...node, promptTemplate } : node))
  }
}
