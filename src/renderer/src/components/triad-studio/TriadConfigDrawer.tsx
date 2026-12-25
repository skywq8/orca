import { RefreshCw, Save, Sparkles, Undo2 } from 'lucide-react'
import { errorMessage } from '../../../../shared/errors/error-message'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import type { Translate } from '@/i18n/use-translate'
import { useTranslate } from '@/i18n/use-translate'
import { useTriadStudioStore } from '@/store/triad-studio/triad-studio-store'
import {
  buildRecommendedRoleConfig,
  createDefaultTriadConfig
} from '../../../../shared/triad-studio/triad-config-codec'
import type {
  TriadPersistedConfig,
  TriadRole,
  TriadRoleAssignment,
  TriadRoleMap
} from '../../../../shared/triad-studio/triad-types'

const ROLE_ORDER: readonly TriadRole[] = ['coordinator', 'executor', 'advisor']
const NOTICE_CLASS =
  'rounded-md border border-triad-ember/50 bg-triad-ember/10 p-2.5 text-2xs text-triad-text-2'

type Feedback = { text: string; kind: 'error' | 'info' }

function roleLabel(t: Translate, role: TriadRole): string {
  const labels: Record<TriadRole, string> = {
    coordinator: t('triad.role.coordinator', 'Coordinator'),
    executor: t('triad.role.executor', 'Executor'),
    advisor: t('triad.role.advisor', 'Advisor')
  }
  return labels[role]
}

type RoleCardProps = {
  role: TriadRole
  assignment: TriadRoleAssignment
  agents: readonly string[]
  disabled: boolean
  onChange: (role: TriadRole, patch: Partial<TriadRoleAssignment>) => void
}

function TriadRoleCard(props: RoleCardProps): React.JSX.Element {
  const { role, assignment, agents, disabled, onChange } = props
  const t = useTranslate()
  const label = roleLabel(t, role)
  const agentOptions =
    assignment.agent.length > 0 && !agents.includes(assignment.agent)
      ? [assignment.agent, ...agents]
      : agents
  const setEnabled = (checked: boolean): void => onChange(role, { enabled: checked })
  const setAgent = (value: string): void => onChange(role, { agent: value })
  const setModel = (event: React.ChangeEvent<HTMLInputElement>): void =>
    onChange(role, { model: event.target.value })
  const setEffort = (event: React.ChangeEvent<HTMLInputElement>): void =>
    onChange(role, { reasoningEffort: event.target.value })
  return (
    <div className="space-y-2 rounded-md border border-triad-border bg-triad-panel-field p-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-triad-text-1">{label}</span>
        <Switch checked={assignment.enabled} disabled={disabled} onCheckedChange={setEnabled} />
      </div>
      <Select value={assignment.agent} disabled={disabled} onValueChange={setAgent}>
        <SelectTrigger size="sm">
          <SelectValue placeholder={t('triad.config.agentPick', 'Pick agent')} />
        </SelectTrigger>
        <SelectContent>
          {agentOptions.map((agent) => (
            <SelectItem key={agent} value={agent}>
              {agent}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Input
        value={assignment.model ?? ''}
        disabled={disabled}
        onChange={setModel}
        aria-label={t('triad.config.model', 'Model')}
        placeholder={t('triad.config.model', 'Model')}
      />
      <Input
        value={assignment.reasoningEffort ?? ''}
        disabled={disabled}
        onChange={setEffort}
        aria-label={t('triad.config.effort', 'Reasoning effort')}
        placeholder={t('triad.config.effort', 'Reasoning effort')}
      />
    </div>
  )
}

export type TriadConfigDrawerProps = { detectedAgents: readonly string[] }

export function TriadConfigDrawer({ detectedAgents }: TriadConfigDrawerProps): React.JSX.Element {
  const t = useTranslate()
  const snapshot = useTriadStudioStore((state) => state.snapshot)
  const refreshSnapshot = useTriadStudioStore((state) => state.refreshSnapshot)
  const saveConfig = useTriadStudioStore((state) => state.saveConfig)
  const [draftState, setDraftState] = useState<{
    source: TriadPersistedConfig | null
    value: TriadPersistedConfig | null
  }>(() => {
    const initial = snapshot?.config ?? null
    return { source: initial, value: initial }
  })
  const [saving, setSaving] = useState(false)
  const [feedback, setFeedback] = useState<Feedback | null>(null)

  const source = snapshot?.config ?? null
  const diagnostics = snapshot?.configDiagnostics
  const loadFailed = diagnostics?.loadFailed === true
  const warnings = diagnostics?.warnings ?? []
  const draft = draftState.source === source ? draftState.value : source
  const dirty = draft !== null && draft !== source
  const locked = loadFailed || saving

  const updateDraft = (next: TriadPersistedConfig): void => {
    setDraftState({ source, value: next })
    setFeedback(null)
  }
  const updateRole = (role: TriadRole, patch: Partial<TriadRoleAssignment>): void => {
    if (!draft) {
      return
    }
    const roles: TriadRoleMap = { ...draft.roles, [role]: { ...draft.roles[role], ...patch } }
    updateDraft({ ...draft, roles })
  }
  const applyRecommended = (): void => {
    updateDraft(buildRecommendedRoleConfig(detectedAgents))
    setFeedback({
      text: t('triad.config.recommended', 'Recommended roles filled in. Review and save.'),
      kind: 'info'
    })
  }
  const resetDefaults = (): void => {
    updateDraft(createDefaultTriadConfig())
  }
  const persist = async (confirm: boolean): Promise<void> => {
    if (!draft || saving || loadFailed) {
      return
    }
    setSaving(true)
    setFeedback(null)
    try {
      const result = await saveConfig(confirm ? { ...draft, confirmedByUser: true } : draft)
      if (!result.ok) {
        setFeedback({ text: `${result.code}: ${result.message}`, kind: 'error' })
        setSaving(false)
        return
      }
      setFeedback({ text: t('triad.config.saved', 'Configuration saved.'), kind: 'info' })
      void refreshSnapshot()
      setSaving(false)
    } catch (error) {
      setFeedback({ text: errorMessage(error), kind: 'error' })
      setSaving(false)
    }
  }

  if (!draft) {
    return (
      <aside className="triad-panel-frost flex h-full min-h-0 flex-col border-l border-triad-panel-edge bg-triad-panel">
        <p className="p-3 text-xs text-triad-text-3">
          {t('triad.config.loading', 'Loading configuration...')}
        </p>
      </aside>
    )
  }

  const unconfirmed = !loadFailed && !draft.confirmedByUser
  const update = (patch: Partial<TriadPersistedConfig>): void => {
    updateDraft({ ...draft, ...patch })
  }
  const changeFlowMode = (value: string): void => {
    if (value === 'semi-auto' || value === 'full-auto') {
      update({ flowMode: value })
    }
  }
  const changeConcurrency = (value: string): void => {
    if (value === '2' || value === '3') {
      update({ arenaMaxConcurrency: Number(value) })
    }
  }
  const changeTemplate = (event: React.ChangeEvent<HTMLTextAreaElement>): void => {
    update({ advisorPromptTemplate: event.target.value })
  }
  const changeDotWave = (checked: boolean): void => {
    update({ dotWaveEnabled: checked })
  }
  const feedbackClass =
    feedback?.kind === 'error'
      ? 'text-2xs break-words text-triad-danger'
      : 'text-2xs break-words text-triad-text-2'
  const concurrencyValue = String(draft.arenaMaxConcurrency)

  return (
    <aside className="triad-panel-frost flex h-full min-h-0 flex-col border-l border-triad-panel-edge bg-triad-panel">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-triad-border px-3 py-2">
        <h2 className="text-xs font-semibold tracking-wide text-triad-text-1">
          {t('triad.config.title', 'Configuration')}
        </h2>
        {dirty ? (
          <span className="text-2xs text-triad-ember">{t('triad.config.dirty', 'Unsaved')}</span>
        ) : null}
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <div className="space-y-3 p-3 pb-5">
          {loadFailed ? (
            <div
              role="alert"
              data-triad-config-load-failed=""
              className="space-y-1.5 rounded-md border border-triad-ember/60 bg-triad-ember/10 p-2.5 text-2xs text-triad-text-2"
            >
              <p className="font-medium text-triad-text-1">
                {t('triad.shell.configDiagnosticsTitle', 'Triad config needs attention')}
              </p>
              <p>
                {t(
                  'triad.shell.configLoadFailed',
                  'The saved Triad config could not be loaded; saving is disabled until the file is fixed.'
                )}
              </p>
              <Button
                size="xs"
                variant="outline"
                onClick={() => {
                  void refreshSnapshot()
                }}
              >
                <RefreshCw aria-hidden="true" />
                {t('triad.config.reloadDisk', 'Reload from disk')}
              </Button>
            </div>
          ) : null}
          {unconfirmed ? (
            <p className={NOTICE_CLASS}>
              {t(
                'triad.config.firstRun',
                'Review the role assignments, then save and confirm to turn on Triad Mode.'
              )}
            </p>
          ) : null}
          {!loadFailed && warnings.length > 0 ? (
            <div
              role="status"
              className="rounded-md border border-triad-border bg-triad-panel-field p-2.5 text-2xs text-triad-text-2"
            >
              <ul className="list-disc space-y-1 pl-4">
                {warnings.map((warning, index) => (
                  <li key={`${index}:${warning}`}>{warning}</li>
                ))}
              </ul>
            </div>
          ) : null}
          <div className="space-y-1">
            <span className="text-2xs text-triad-text-3">
              {t('triad.config.flowMode', 'Flow mode')}
            </span>
            <Select value={draft.flowMode} disabled={locked} onValueChange={changeFlowMode}>
              <SelectTrigger size="sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="semi-auto">{t('triad.flow.semiAuto', 'Semi auto')}</SelectItem>
                <SelectItem value="full-auto">{t('triad.flow.fullAuto', 'Full auto')}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <span className="text-2xs text-triad-text-3">
              {t('triad.config.concurrency', 'Arena max concurrency')}
            </span>
            <Select value={concurrencyValue} disabled={locked} onValueChange={changeConcurrency}>
              <SelectTrigger size="sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="2">2</SelectItem>
                <SelectItem value="3">3</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {ROLE_ORDER.map((role) => (
            <TriadRoleCard
              key={role}
              role={role}
              assignment={draft.roles[role]}
              agents={detectedAgents}
              disabled={locked}
              onChange={updateRole}
            />
          ))}
          <div className="space-y-1">
            <span className="text-2xs text-triad-text-3">
              {t('triad.config.advisorPrompt', 'Advisor prompt template')}
            </span>
            <Textarea
              aria-label={t('triad.config.advisorPrompt', 'Advisor prompt template')}
              rows={4}
              value={draft.advisorPromptTemplate}
              disabled={locked}
              onChange={changeTemplate}
            />
          </div>
          <div className="flex items-center justify-between gap-2 rounded-md border border-triad-border bg-triad-panel-field p-2.5">
            <span className="text-xs text-triad-text-1">
              {t('triad.config.dotWave', 'Dot wave background')}
            </span>
            <Switch
              checked={draft.dotWaveEnabled}
              disabled={locked}
              onCheckedChange={changeDotWave}
            />
          </div>
          <div className="flex flex-wrap gap-1.5">
            <Button size="xs" variant="outline" disabled={locked} onClick={applyRecommended}>
              <Sparkles aria-hidden="true" />
              {t('triad.config.applyRecommended', 'Use recommended roles')}
            </Button>
            <Button size="xs" variant="ghost" disabled={locked} onClick={resetDefaults}>
              <Undo2 aria-hidden="true" />
              {t('triad.config.resetDefaults', 'Reset to defaults')}
            </Button>
          </div>
        </div>
      </ScrollArea>
      <div className="shrink-0 space-y-2 border-t border-triad-border p-3">
        {feedback ? (
          <p role={feedback.kind === 'error' ? 'alert' : 'status'} className={feedbackClass}>
            {feedback.text}
          </p>
        ) : null}
        <div className="grid grid-cols-2 gap-2">
          <Button
            className="w-full whitespace-nowrap"
            size="sm"
            variant="outline"
            disabled={locked}
            onClick={() => {
              void persist(false)
            }}
          >
            {t('triad.config.save', 'Save configuration')}
          </Button>
          <Button
            className="w-full whitespace-nowrap"
            size="sm"
            disabled={locked}
            onClick={() => {
              void persist(true)
            }}
          >
            <Save aria-hidden="true" />
            {t('triad.config.saveAndConfirm', 'Save and confirm')}
          </Button>
        </div>
      </div>
    </aside>
  )
}
