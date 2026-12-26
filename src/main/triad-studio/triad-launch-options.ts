import type { TriadDagNode } from '../../shared/triad-studio/triad-dag-contract'
import type { TriadRole, TriadRoleMap } from '../../shared/triad-studio/triad-types'
import {
  agentChatPermissionModes,
  savedChatPermissionMode
} from '../../shared/agent-launch/permissions/agent-chat-permission-support'

type TriadLaunchOptionSource = {
  model?: string
  reasoningEffort?: string
}

type TriadNodeLaunchNode = Pick<
  TriadDagNode,
  'agent' | 'model' | 'reasoningEffort' | 'permissionMode' | 'interactionMode'
>

export type TriadNodeLaunchEnvelope = {
  launchOptions?: Record<string, string>
  chatOptions?: Record<string, string>
}

function isTriadRole(value: string | undefined): value is TriadRole {
  return value === 'coordinator' || value === 'executor' || value === 'advisor'
}

function resolveChatPermission(agent: string, choice: TriadDagNode['permissionMode']) {
  if (choice === undefined || choice === 'own') {
    return undefined
  }
  const support = agentChatPermissionModes(agent.trim())
  return support === null ? undefined : savedChatPermissionMode(support, choice)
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

export function resolveTriadNodeLaunchEnvelope(
  agent: string,
  node: TriadNodeLaunchNode,
  roles?: TriadRoleMap | null
): TriadNodeLaunchEnvelope {
  const launchOptions =
    roles === null || roles === undefined
      ? buildTriadLaunchOptions(node)
      : resolveNodeModelOptions(node, roles)
  const chatPermission = resolveChatPermission(agent, node.permissionMode)
  const chatInteraction = node.interactionMode
  if (chatPermission === undefined && chatInteraction === undefined) {
    return launchOptions === undefined ? {} : { launchOptions }
  }
  const chatOptions: Record<string, string> = {
    ...launchOptions,
    ...(chatPermission !== undefined ? { permissionMode: chatPermission } : {}),
    ...(chatInteraction !== undefined ? { interactionMode: chatInteraction } : {})
  }
  return launchOptions === undefined ? { chatOptions } : { launchOptions, chatOptions }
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
