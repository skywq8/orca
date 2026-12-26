import type { AgentSessionModelOption } from '../../../../shared/agent-session/options/model-catalog/agent-session-model-option'
import { findCatalogOption } from '../../../../shared/agent-session/options/agent-session-option-catalog'
import type {
  AgentSessionOptionCatalog,
  CatalogModel
} from '../../../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-types'
import { agentChatPermissionModes } from '../../../../shared/agent-launch/permissions/agent-chat-permission-support'
import type { AgentPermissionChoice } from '../../../../shared/agent-launch/permissions/tui-agent-permission-choice'
import type { TriadRoleMap } from '../../../../shared/triad-studio/triad-types'

export const TRIAD_DEFAULT_SELECT_VALUE = '__triad_default__'

export type TriadSelectChoice = { value: string; label: string }

type RawChoice = { value: string; label: string }

function normalizeChoices(choices: readonly RawChoice[] | undefined): TriadSelectChoice[] {
  const seen = new Set<string>()
  const result: TriadSelectChoice[] = []
  for (const choice of choices ?? []) {
    const value = choice.value.trim()
    if (value.length === 0 || seen.has(value)) {
      continue
    }
    seen.add(value)
    const label = choice.label.trim()
    result.push({ value, label: label.length > 0 ? label : value })
  }
  return result
}

function liveModelChoices(model: AgentSessionModelOption | undefined): TriadSelectChoice[] {
  if (model === undefined) {
    return []
  }
  const efforts = model.efforts.length > 0 ? model.efforts : (model.chatEfforts ?? [])
  return normalizeChoices(efforts)
}

function seedModelChoices(model: CatalogModel | undefined): TriadSelectChoice[] {
  const option = findCatalogOption(model, 'effort')
  return option?.kind.type === 'select' ? normalizeChoices(option.kind.choices) : []
}

function defaultLiveModel(
  liveModels: readonly AgentSessionModelOption[]
): AgentSessionModelOption | undefined {
  return liveModels.find((model) => model.isDefault) ?? liveModels[0]
}

function defaultSeedModel(seedModels: readonly CatalogModel[]): CatalogModel | undefined {
  return seedModels.find((model) => model.isDefault) ?? seedModels[0]
}

export function resolveTriadAgentId(
  agent: string | undefined,
  roles: TriadRoleMap | undefined
): string {
  const trimmed = agent?.trim() ?? ''
  if (trimmed === 'coordinator' || trimmed === 'executor' || trimmed === 'advisor') {
    return roles?.[trimmed]?.agent.trim() ?? ''
  }
  return trimmed
}

export function mergeTriadModelChoices(
  liveModels: readonly AgentSessionModelOption[],
  seedModels: readonly CatalogModel[]
): TriadSelectChoice[] {
  const byId = new Map<string, TriadSelectChoice>()
  const add = (id: string, label: string): void => {
    const normalized = id.trim()
    if (normalized.length === 0) {
      return
    }
    const resolvedLabel = label.trim()
    byId.set(normalized, {
      value: normalized,
      label: resolvedLabel.length > 0 ? resolvedLabel : normalized
    })
  }
  seedModels.forEach((model) => add(model.id, model.label))
  liveModels.forEach((model) => add(model.id, model.label))
  return [...byId.values()]
}

export function resolveTriadEffortChoices(
  liveModels: readonly AgentSessionModelOption[],
  seedCatalog: AgentSessionOptionCatalog | null | undefined,
  selectedModel?: string
): TriadSelectChoice[] {
  const modelId = selectedModel?.trim() ?? ''
  const liveSelected =
    modelId.length > 0 ? liveModels.find((model) => model.id === modelId) : undefined
  const liveCandidates = liveSelected
    ? [liveSelected, defaultLiveModel(liveModels)]
    : [defaultLiveModel(liveModels)]
  for (const candidate of liveCandidates) {
    const choices = liveModelChoices(candidate)
    if (choices.length > 0) {
      return choices
    }
  }
  const seedModels = seedCatalog?.models ?? []
  const seedSelected =
    modelId.length > 0 ? seedModels.find((model) => model.id === modelId) : undefined
  const seedCandidates = seedSelected
    ? [seedSelected, defaultSeedModel(seedModels)]
    : [defaultSeedModel(seedModels)]
  for (const candidate of seedCandidates) {
    const choices = seedModelChoices(candidate)
    if (choices.length > 0) {
      return choices
    }
  }
  const unknownEffort = seedCatalog?.unknownModelOptions?.find((option) => option.id === 'effort')
  return unknownEffort?.kind.type === 'select' ? normalizeChoices(unknownEffort.kind.choices) : []
}

export function resolveTriadPermissionChoices(agent: string): AgentPermissionChoice[] {
  const support = agentChatPermissionModes(agent)
  if (support === null) {
    return []
  }
  const choices: AgentPermissionChoice[] = ['own']
  for (const mode of support.modes) {
    if (!choices.includes(mode)) {
      choices.push(mode)
    }
  }
  return choices
}
