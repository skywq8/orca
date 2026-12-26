import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import * as SelectUI from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import {
  getAgentSessionOptionCatalog,
  getAgentSessionOptionLaunchCatalog
} from '../../../../shared/agent-session/options/agent-session-option-catalog'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import type { TriadRoleMap } from '../../../../shared/triad-studio/triad-types'
import {
  mergeTriadModelChoices,
  resolveTriadAgentId,
  resolveTriadEffortChoices,
  TRIAD_DEFAULT_SELECT_VALUE
} from './triad-model-catalog-options'
import { useTriadAgentModelCatalog } from './use-triad-agent-model-catalog'

export type TriadModelCatalogFieldsProps = {
  agent?: string
  roles?: TriadRoleMap
  model: string
  reasoningEffort: string
  disabled?: boolean
  onModelChange: (value: string) => void
  onReasoningEffortChange: (value: string) => void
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
  options: readonly { value: string; label: string }[]
  disabled?: boolean
  onValueChange: (value: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [customOpen, setCustomOpen] = useState(false)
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
  const selectable = props.options.filter((option) => option.value !== TRIAD_DEFAULT_SELECT_VALUE)
  const hasCustomValue =
    props.value.length > 0 && !selectable.some((option) => option.value === props.value)
  const choices = hasCustomValue
    ? [...selectable, { value: props.value, label: props.value }]
    : selectable
  const selectValue = props.value.length === 0 ? TRIAD_DEFAULT_SELECT_VALUE : props.value
  const toggleLabel = customOpen
    ? t('triad.config.useCatalogOptions', 'Use catalog options')
    : t('triad.config.customValue', 'Custom value')
  const handleValueChange = (next: string): void =>
    props.onValueChange(next === TRIAD_DEFAULT_SELECT_VALUE ? '' : next)
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2">
        <div className="text-2xs font-medium text-triad-text-2">{props.label}</div>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          disabled={props.disabled}
          aria-expanded={customOpen}
          aria-label={toggleLabel}
          title={toggleLabel}
          onClick={() => setCustomOpen((open) => !open)}
        >
          {toggleLabel}
        </Button>
      </div>
      <SelectUI.Select
        value={selectValue}
        disabled={props.disabled}
        onValueChange={handleValueChange}
      >
        <SelectUI.SelectTrigger size="sm" aria-label={props.label}>
          <SelectUI.SelectValue placeholder={props.label} />
        </SelectUI.SelectTrigger>
        <SelectUI.SelectContent>
          <SelectUI.SelectItem value={TRIAD_DEFAULT_SELECT_VALUE}>
            {t('triad.config.agentDefault', 'Agent default')}
          </SelectUI.SelectItem>
          {choices.map((option) => (
            <SelectUI.SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectUI.SelectItem>
          ))}
        </SelectUI.SelectContent>
      </SelectUI.Select>
      {customOpen ? (
        <Input
          value={props.value}
          disabled={props.disabled}
          aria-label={props.label}
          placeholder={props.label}
          onChange={(event) => props.onValueChange(event.target.value)}
        />
      ) : null}
    </div>
  )
}

function TuiCatalogFields(
  props: TriadModelCatalogFieldsProps & { agent: TuiAgent }
): React.JSX.Element {
  const { agent, model, reasoningEffort, disabled, onModelChange, onReasoningEffortChange } = props
  const t = useTranslate()
  const { catalog } = useTriadAgentModelCatalog(agent, model.length > 0 ? model : undefined)
  const seedCatalog =
    getAgentSessionOptionCatalog(agent) ?? getAgentSessionOptionLaunchCatalog(agent)
  const liveModels = catalog !== undefined && catalog.origin !== 'unknown' ? catalog.models : []
  const modelChoices = mergeTriadModelChoices(liveModels, seedCatalog?.models ?? [])
  const effortChoices = resolveTriadEffortChoices(liveModels, seedCatalog, model)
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
        options={effortChoices}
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
  const resolved = resolveTriadAgentId(props.agent, props.roles)
  return isTuiAgent(resolved) ? (
    <TuiCatalogFields {...props} agent={resolved} />
  ) : (
    <PlainFields {...props} />
  )
}
