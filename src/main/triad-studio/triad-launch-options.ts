import type { TriadDagNode } from '../../shared/triad-studio/triad-dag-contract'
import type { TriadRole, TriadRoleMap } from '../../shared/triad-studio/triad-types'

type TriadLaunchOptionSource = {
  model?: string
  reasoningEffort?: string
}

function isTriadRole(value: string | undefined): value is TriadRole {
  return value === 'coordinator' || value === 'executor' || value === 'advisor'
}

export function buildTriadLaunchOptions(
  source: TriadLaunchOptionSource
): Record<string, string> | undefined {
  const options: Record<string, string> = {}
  const model = source.model?.trim()
  if (model) {
    options.model = model
  }
  const effort = source.reasoningEffort?.trim()
  if (effort) {
    options.effort = effort
  }
  return Object.keys(options).length > 0 ? options : undefined
}

export function resolveNodeModelOptions(
  node: Pick<TriadDagNode, 'agent' | 'model' | 'reasoningEffort'>,
  roles: TriadRoleMap
): Record<string, string> | undefined {
  const role = node.agent?.trim()
  const assignment = isTriadRole(role) ? roles[role] : undefined
  return buildTriadLaunchOptions({
    model: node.model?.trim() || assignment?.model,
    reasoningEffort: node.reasoningEffort?.trim() || assignment?.reasoningEffort
  })
}

export function normalizeDetectedAgents(raw: readonly string[]): string[] {
  const agents: string[] = []
  const seen = new Set<string>()
  for (const value of raw) {
    const agent = value.trim()
    if (agent.length === 0 || seen.has(agent)) {
      continue
    }
    seen.add(agent)
    agents.push(agent)
  }
  return agents
}
