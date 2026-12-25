import { Plus, Send, Trash2 } from 'lucide-react'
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import type { Translate } from '@/i18n/use-translate'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useTriadStudioStore } from '@/store/triad-studio/triad-studio-store'
import type {
  TriadRole,
  TriadRunRecord,
  TriadStageStatus
} from '../../../../shared/triad-studio/triad-types'
import { formatRoleSummary, type TriadProjectOption } from './triad-studio-selectors'

type CompetitorSlot = { id: number; choice: string; custom: string }
const ROLE_ORDER: readonly TriadRole[] = ['coordinator', 'executor', 'advisor']
const CUSTOM_AGENT_VALUE = '__custom__'
const MIN_ARENA_SLOTS = 2,
  MAX_ARENA_SLOTS = 3
const HEADING_CLASS = 'text-xs font-semibold tracking-wide text-triad-text-1'
const CARD_CLASS =
  'rounded-md border border-triad-border bg-triad-panel-field p-2 text-2xs text-triad-text-2'
const ERROR_CLASS = 'text-2xs break-words text-triad-danger'

function roleLabel(t: Translate, role: TriadRole): string {
  const labels: Record<TriadRole, string> = {
    coordinator: t('triad.role.coordinator', 'Coordinator'),
    executor: t('triad.role.executor', 'Executor'),
    advisor: t('triad.role.advisor', 'Advisor')
  }
  return labels[role]
}

function statusLabel(t: Translate, status: TriadStageStatus): string {
  const labels: Record<TriadStageStatus, string> = {
    pending: t('triad.status.pending', 'Pending'),
    running: t('triad.status.running', 'Running'),
    awaiting_gate: t('triad.status.awaitingGate', 'Awaiting approval'),
    completed: t('triad.status.completed', 'Completed'),
    failed: t('triad.status.failed', 'Failed'),
    cancelled: t('triad.status.cancelled', 'Cancelled')
  }
  return labels[status]
}

function statusDotClass(status: TriadStageStatus): string {
  const tones: Record<TriadStageStatus, string> = {
    pending: 'bg-triad-text-3',
    running: 'bg-triad-beam',
    awaiting_gate: 'bg-triad-beam',
    completed: 'bg-triad-signal',
    failed: 'bg-triad-ember',
    cancelled: 'bg-triad-text-3'
  }
  return tones[status]
}

type TriadRunRowProps = {
  run: TriadRunRecord
  selected: boolean
  onSelect: (runId: string) => void
}

function TriadRunRow({ run, selected, onSelect }: TriadRunRowProps): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const rowTone = selected
    ? 'border-triad-beam/50 bg-triad-selected'
    : 'border-transparent hover:bg-triad-hover'
  return (
    <button
      type="button"
      aria-current={selected ? 'true' : undefined}
      onClick={() => onSelect(run.id)}
      className={cn(
        'w-full rounded-md border px-2.5 py-2 text-left text-xs transition-colors',
        rowTone
      )}
    >
      <span className="flex items-center gap-1.5">
        <span
          aria-hidden="true"
          className={cn('size-1.5 shrink-0 rounded-full', statusDotClass(run.status))}
        />
        <span className="font-medium text-triad-text-1">
          {run.mode === 'arena'
            ? t('triad.run.modeArena', 'Arena')
            : t('triad.run.modePipeline', 'Pipeline')}
        </span>
        <span className="ml-auto text-2xs text-triad-text-3">{statusLabel(t, run.status)}</span>
      </span>
      <span className="mt-1 block truncate text-triad-text-2">{run.prompt}</span>
      <span className="mt-1 block text-2xs text-triad-text-3">
        {new Date(run.createdAt).toLocaleString(intlLocale)}
      </span>
    </button>
  )
}

export type TriadRunSidebarProps = {
  selectedProject: TriadProjectOption | null
  detectedAgents: readonly string[]
  selectedRunId: string | null
  onSelectRun: (runId: string) => void
}

export function TriadRunSidebar(props: TriadRunSidebarProps): React.JSX.Element {
  const { selectedProject, detectedAgents, selectedRunId, onSelectRun } = props
  const t = useTranslate()
  const snapshot = useTriadStudioStore((state) => state.snapshot)
  const capabilities = useTriadStudioStore((state) => state.capabilities)
  const startPipeline = useTriadStudioStore((state) => state.startPipeline)
  const startArena = useTriadStudioStore((state) => state.startArena)
  const [mode, setMode] = useState('pipeline')
  const [prompt, setPrompt] = useState('')
  const [slots, setSlots] = useState<CompetitorSlot[]>(() => [
    { id: 1, choice: '', custom: '' },
    { id: 2, choice: '', custom: '' }
  ])
  const [working, setWorking] = useState(false)
  const [launchError, setLaunchError] = useState<string | null>(null)

  const runs = [...(snapshot?.runs ?? [])].sort((left, right) => right.createdAt - left.createdAt)
  const unsupported = capabilities?.supported === false
  const folderBlocked = selectedProject?.workspaceKind === 'folder'
  const promptValue = prompt.trim()
  const roles = snapshot?.config.roles
  const flowMode = snapshot?.config.flowMode ?? 'semi-auto'
  const arenaMode = mode === 'arena'
  const unavailable = unsupported || !selectedProject || promptValue.length === 0 || working
  const startDisabled = unavailable || (arenaMode && folderBlocked)
  const flowModeLabel =
    flowMode === 'full-auto'
      ? t('triad.flow.fullAuto', 'Full auto')
      : t('triad.flow.semiAuto', 'Semi auto')
  const roleLine = roles
    ? ROLE_ORDER.map((role) =>
        formatRoleSummary(
          role,
          roles[role],
          t('triad.role.unassigned', 'not assigned'),
          roleLabel(t, role)
        )
      ).join(' · ')
    : ''
  const primaryLabel = arenaMode
    ? t('triad.launcher.arena', 'Start arena')
    : t('triad.launcher.pipeline', 'Start pipeline')

  const updateSlot = (id: number, patch: Partial<CompetitorSlot>): void => {
    setSlots((current) => current.map((slot) => (slot.id === id ? { ...slot, ...patch } : slot)))
  }
  const addSlot = (): void => {
    setSlots((current) => {
      const nextId = Math.max(...current.map((slot) => slot.id)) + 1
      return current.length >= MAX_ARENA_SLOTS
        ? current
        : [...current, { id: nextId, choice: '', custom: '' }]
    })
  }
  const removeSlot = (id: number): void => {
    setSlots((current) =>
      current.length <= MIN_ARENA_SLOTS ? current : current.filter((slot) => slot.id !== id)
    )
  }
  const slotAgent = (slot: CompetitorSlot): string =>
    slot.choice === CUSTOM_AGENT_VALUE ? slot.custom.trim() : slot.choice

  const startRun = async (): Promise<void> => {
    if (!selectedProject || working || promptValue.length === 0 || (arenaMode && folderBlocked)) {
      return
    }
    setWorking(true)
    setLaunchError(null)
    try {
      const base = {
        projectId: selectedProject.id,
        workspaceKind: selectedProject.workspaceKind,
        prompt: promptValue
      }
      const competitors = slots.map((slot) => ({ agent: slotAgent(slot) }))
      const result = arenaMode
        ? await startArena({ ...base, competitors })
        : await startPipeline({ ...base, flowMode })
      if (!result.ok) {
        setLaunchError(`${result.code}: ${result.message}`)
        setWorking(false)
        return
      }
      setPrompt('')
      onSelectRun(result.value.id)
      setWorking(false)
    } catch (error) {
      setLaunchError(errorMessage(error))
      setWorking(false)
    }
  }

  return (
    <aside className="triad-panel-frost flex h-full min-h-0 flex-col border-r border-triad-panel-edge bg-triad-panel">
      <div className="flex shrink-0 items-center justify-between gap-2 px-3 pt-3 pb-1">
        <h2 className={HEADING_CLASS}>{t('triad.runs.title', 'Runs')}</h2>
        <span className="text-2xs tabular-nums text-triad-text-3">{runs.length}</span>
      </div>
      <ScrollArea className="max-h-48 min-h-0 shrink-0">
        <div className="space-y-1 px-2 pb-2">
          {runs.length === 0 ? (
            <p className="rounded-md border border-dashed border-triad-border px-2.5 py-3 text-2xs text-triad-text-3">
              {t('triad.runs.empty', 'No runs yet. Start a pipeline or an arena from below.')}
            </p>
          ) : (
            runs.map((run) => (
              <TriadRunRow
                key={run.id}
                run={run}
                selected={run.id === selectedRunId}
                onSelect={onSelectRun}
              />
            ))
          )}
        </div>
      </ScrollArea>

      <div className="mt-2 flex min-h-0 flex-1 flex-col gap-2 border-t border-triad-border px-3 pt-2 pb-3">
        <h2 className={HEADING_CLASS}>{t('triad.launcher.title', 'Launch')}</h2>
        <Tabs value={mode} onValueChange={setMode}>
          <TabsList size="sm">
            <TabsTrigger value="pipeline">{t('triad.tab.pipeline', 'Pipeline')}</TabsTrigger>
            <TabsTrigger value="arena">{t('triad.tab.arena', 'Arena')}</TabsTrigger>
          </TabsList>
          <div className="mt-2 space-y-2">
            <Textarea
              aria-label={t('triad.launcher.prompt', 'Task prompt')}
              rows={4}
              value={prompt}
              disabled={unsupported}
              onChange={(event) => setPrompt(event.target.value)}
              placeholder={t('triad.launcher.promptHint', 'Describe the task to run...')}
            />
            <TabsContent value="pipeline">
              <div className={cn(CARD_CLASS, 'space-y-2 px-2.5 py-2')}>
                <div className="flex items-center justify-between gap-2">
                  <span>{t('triad.launcher.flow', 'Flow mode')}</span>
                  <span className="font-medium text-triad-text-1">{flowModeLabel}</span>
                </div>
                {roles ? <p className="mt-1.5 truncate font-mono">{roleLine}</p> : null}
              </div>
            </TabsContent>
            <TabsContent value="arena">
              <div className="space-y-2">
                {folderBlocked ? (
                  <p role="note" className={CARD_CLASS}>
                    {t('triad.folderBlocked', 'Arena requires a Git repository.')}
                  </p>
                ) : null}
                <ul className="space-y-1.5">
                  {slots.map((slot, index) => (
                    <li key={slot.id} className={cn(CARD_CLASS, 'space-y-1.5')}>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-2xs font-medium text-triad-text-2">
                          {t('triad.slot.label', 'Slot {{slot}}', { slot: index + 1 })}
                        </span>
                        {slots.length > MIN_ARENA_SLOTS ? (
                          <Button
                            type="button"
                            size="icon-xs"
                            variant="ghost"
                            onClick={() => removeSlot(slot.id)}
                            aria-label={t('triad.slot.remove', 'Remove slot')}
                          >
                            <Trash2 aria-hidden="true" />
                          </Button>
                        ) : null}
                      </div>
                      <Select
                        value={slot.choice}
                        disabled={unsupported}
                        onValueChange={(value) => updateSlot(slot.id, { choice: value })}
                      >
                        <SelectTrigger size="sm">
                          <SelectValue placeholder={t('triad.slot.agent', 'Competitor agent')} />
                        </SelectTrigger>
                        <SelectContent>
                          {detectedAgents.map((agent) => (
                            <SelectItem key={agent} value={agent}>
                              {agent}
                            </SelectItem>
                          ))}
                          <SelectItem value={CUSTOM_AGENT_VALUE}>
                            {t('triad.slot.custom', 'Custom...')}
                          </SelectItem>
                        </SelectContent>
                      </Select>
                      {slot.choice === CUSTOM_AGENT_VALUE ? (
                        <Input
                          value={slot.custom}
                          disabled={unsupported}
                          onChange={(event) => updateSlot(slot.id, { custom: event.target.value })}
                          placeholder={t('triad.slot.customId', 'Agent id')}
                        />
                      ) : null}
                    </li>
                  ))}
                </ul>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={addSlot}
                  disabled={unsupported || slots.length >= MAX_ARENA_SLOTS}
                >
                  <Plus aria-hidden="true" />
                  {t('triad.slot.add', 'Add competitor slot')}
                </Button>
              </div>
            </TabsContent>
            {launchError ? (
              <p role="alert" className={ERROR_CLASS}>
                {launchError}
              </p>
            ) : null}
            <Button
              size="sm"
              disabled={startDisabled}
              onClick={() => {
                void startRun()
              }}
            >
              <Send aria-hidden="true" />
              {primaryLabel}
            </Button>
          </div>
        </Tabs>
      </div>
    </aside>
  )
}
