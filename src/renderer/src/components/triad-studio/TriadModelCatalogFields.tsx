import { useAgentSettingsModelCatalog } from '@/components/agent/launch-settings/use-agent-settings-model-catalog'
import { Input } from '@/components/ui/input'
import * as SelectUI from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import type { AgentSessionModelOption } from '../../../../shared/agent-session/options/model-catalog/agent-session-model-option'
import {
  findCatalogOption,
  getAgentSessionOptionCatalog,
  getAgentSessionOptionLaunchCatalog
} from '../../../../shared/agent-session/options/agent-session-option-catalog'
import type { CatalogModel } from '../../../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-types'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { TriadRoleMap } from '../../../../shared/triad-studio/triad-types'

type ModelChoice = { value: string; label: string }

export type TriadModelCatalogFieldsProps = {
  agent?: string
  roles?: TriadRoleMap
  model: string
  reasoningEffort: string
  disabled?: boolean
  onModelChange: (value: string) => void
  onReasoningEffortChange: (value: string) => void
}

function resolveRoleAgent(agent: string | undefined, roles: TriadRoleMap | undefined): string {
  const trimmed = agent?.trim() ?? ''
  if (trimmed === 'coordinator' || trimmed === 'executor' || trimmed === 'advisor') {
    return roles?.[trimmed].agent.trim() ?? ''
  }
  return trimmed
}

function toChoice(value: string, label: string): ModelChoice {
  return { value, label: label.length > 0 ? label : value }
}

function mergeModelChoices(
  liveModels: readonly AgentSessionModelOption[],
  seedModels: readonly CatalogModel[]
): ModelChoice[] {
  const byId = new Map<string, ModelChoice>()
  seedModels.forEach((item) => byId.set(item.id, toChoice(item.id, item.label)))
  liveModels.forEach((item) => byId.set(item.id, toChoice(item.id, item.label)))
  return [...byId.values()]
}

function pickEffortChoices(
  live: AgentSessionModelOption | undefined,
  seed: CatalogModel | undefined
): ModelChoice[] {
  const liveChoices =
    live === undefined ? [] : live.efforts.length > 0 ? live.efforts : (live.chatEfforts ?? [])
  const option = findCatalogOption(seed, 'effort')
  const seedChoices = option?.kind.type === 'select' ? option.kind.choices : []
  const choices = liveChoices.length > 0 ? liveChoices : seedChoices
  return choices.map((choice) => toChoice(choice.value, choice.label))
}

function PlainField(props: {
  label: string
  value: string
  disabled?: boolean
  onChange: (value: string) => void
}): React.JSX.Element {
  return (
    <div className="space-y-1">
      <div className="text-2xs font-medium text-triad-text-2">{props.label}</div>
      <Input
        value={props.value}
        disabled={props.disabled}
        aria-label={props.label}
        placeholder={props.label}
        onChange={(event) => props.onChange(event.target.value)}
      />
    </div>
  )
}

function CatalogField(props: {
  label: string
  value: string
  options: readonly ModelChoice[]
  disabled?: boolean
  onValueChange: (value: string) => void
}): React.JSX.Element {
  if (props.options.length === 0) {
    return (
      <PlainField
        label={props.label}
        value={props.value}
        disabled={props.disabled}
        onChange={props.onValueChange}
      />
    )
  }
  const matched = props.value.length === 0 || props.options.some((o) => o.value === props.value)
  const options = matched
    ? props.options
    : [...props.options, { value: props.value, label: props.value }]
  return (
    <div className="space-y-1">
      <div className="text-2xs font-medium text-triad-text-2">{props.label}</div>
      <SelectUI.Select
        value={props.value}
        disabled={props.disabled}
        onValueChange={props.onValueChange}
      >
        <SelectUI.SelectTrigger size="sm" aria-label={props.label}>
          <SelectUI.SelectValue placeholder={props.label} />
        </SelectUI.SelectTrigger>
        <SelectUI.SelectContent>
          {options.map((option) => (
            <SelectUI.SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectUI.SelectItem>
          ))}
        </SelectUI.SelectContent>
      </SelectUI.Select>
      <Input
        value={props.value}
        disabled={props.disabled}
        aria-label={props.label}
        placeholder={props.label}
        onChange={(event) => props.onValueChange(event.target.value)}
      />
    </div>
  )
}

function TuiCatalogFields(
  props: TriadModelCatalogFieldsProps & { agent: TuiAgent }
): React.JSX.Element {
  const { agent, model, reasoningEffort, disabled, onModelChange, onReasoningEffortChange } = props
  const t = useTranslate()
  const { catalog } = useAgentSettingsModelCatalog(
    agent,
    structuredAgentSessionTargetForHost(LOCAL_EXECUTION_HOST_ID),
    model.length > 0 ? model : undefined
  )
  const seedCatalog =
    getAgentSessionOptionCatalog(agent) ?? getAgentSessionOptionLaunchCatalog(agent)
  const liveModels: readonly AgentSessionModelOption[] =
    catalog !== undefined && catalog.origin !== 'unknown' ? catalog.models : []
  const modelChoices = mergeModelChoices(liveModels, seedCatalog?.models ?? [])
  const liveModel = liveModels.find((item) => item.id === model)
  const seedModel = seedCatalog?.models.find((item) => item.id === model)
  return (
    <div className="space-y-2">
      <CatalogField
        label={t('triad.config.model', 'Model')}
        value={model}
        options={modelChoices}
        disabled={disabled}
        onValueChange={onModelChange}
      />
      <CatalogField
        label={t('triad.config.effort', 'Reasoning effort')}
        value={reasoningEffort}
        options={pickEffortChoices(liveModel, seedModel)}
        disabled={disabled}
        onValueChange={onReasoningEffortChange}
      />
    </div>
  )
}

function PlainFields(props: TriadModelCatalogFieldsProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="space-y-2">
      <PlainField
        label={t('triad.config.model', 'Model')}
        value={props.model}
        disabled={props.disabled}
        onChange={props.onModelChange}
      />
      <PlainField
        label={t('triad.config.effort', 'Reasoning effort')}
        value={props.reasoningEffort}
        disabled={props.disabled}
        onChange={props.onReasoningEffortChange}
      />
    </div>
  )
}

export function TriadModelCatalogFields(props: TriadModelCatalogFieldsProps): React.JSX.Element {
  const resolved = resolveRoleAgent(props.agent, props.roles)
  return isTuiAgent(resolved) ? (
    <TuiCatalogFields {...props} agent={resolved} />
  ) : (
    <PlainFields {...props} />
  )
}
