import { useEffect, useRef } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useTriadPhase2Store } from '@/store/triad-studio/triad-phase2-store'
import {
  TRIAD_DAG_MAX_NODES,
  type TriadDagTemplate
} from '../../../../shared/triad-studio/triad-dag-contract'
import { TriadAutoLoopPolicySelect } from './TriadAutoLoopPolicySelect'
import type { TriadAutoLoopPolicy } from './triad-auto-loop'
import { useTriadMissingAgentCount } from './TriadFlowCanvas'
import { computeDagWaves } from './triad-dag-waves'
import type { TriadStageMode } from './use-triad-workflow-workbench'

const ALERT = 'rounded-md border border-triad-border p-2.5 text-2xs break-words text-triad-text-2'
const ERR = cn(ALERT, 'border-triad-ember/60 bg-triad-surface/95 text-triad-danger')
const WARN = cn(ALERT, 'border-triad-ember/60 bg-triad-surface/95')
const FEEDBACK = 'text-2xs break-words text-triad-text-2'

function addWorkflowNode(template: TriadDagTemplate, t: Translate): TriadDagTemplate {
  if (template.nodes.length >= TRIAD_DAG_MAX_NODES) {
    return template
  }
  let i = template.nodes.length + 1
  while (template.nodes.some((n) => n.id === `node-${i}`)) {
    i += 1
  }
  const label = t('triad.dag.nodeHeading', 'Node {{index}}', { index: i })
  const nodes: TriadDagTemplate['nodes'] = [
    ...template.nodes,
    { id: `node-${i}`, label, kind: 'agent', dependsOn: [], worktreePolicy: 'isolated' }
  ]
  return { ...template, nodes }
}

export type TriadWorkbenchToolbarProps = {
  template: TriadDagTemplate
  onChangeTemplate: (template: TriadDagTemplate) => void
  onInspectNode: (nodeId: string) => void
  runGoal: string
  onRunGoalChange: (value: string) => void
  focusGoalSignal?: number
  goalError?: string | null
  stageMode: TriadStageMode
  onStageModeChange: (mode: TriadStageMode) => void
  busy: boolean
  onRunStep: () => void
  onRunTeam: () => void
  loopPolicy: TriadAutoLoopPolicy
  onLoopPolicyChange: (policy: TriadAutoLoopPolicy) => void
  autoRun: boolean
  onToggleAutoRun: () => void
  onSave: () => void
  onSaveAsPlaybook?: (() => void) | undefined
  canReset: boolean
  onReset: () => void
  onOpenHistory: () => void
  mode?: 'run' | 'edit'
  onModeChange?: (mode: 'run' | 'edit') => void
  reworkNodeId: string | null
  onConfirmRework: (note: string) => void
  onCancelRework: () => void
  feedback: string | null
}

export function TriadWorkbenchToolbar(props: TriadWorkbenchToolbarProps): React.JSX.Element {
  const { template, runGoal, busy, autoRun, stageMode, goalError, reworkNodeId } = props
  const t = useTranslate()
  const edit = (props.mode ?? 'run') === 'edit'
  const toggleMode = (): void => props.onModeChange?.(edit ? 'run' : 'edit')
  const reworkInputRef = useRef<HTMLInputElement>(null)
  const goalInputRef = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if ((props.focusGoalSignal ?? 0) > 0) {
      goalInputRef.current?.focus()
    }
  }, [props.focusGoalSignal])
  const states = useTriadPhase2Store((s) => s.dagStates)
  const dagPaused = useTriadPhase2Store((s) => s.dagPaused)
  const storeError = useTriadPhase2Store((s) => s.error)
  const warnings = useTriadPhase2Store((s) => s.dagWarnings).join(' · ')
  const nodes = template.nodes
  const missingCli = useTriadMissingAgentCount(nodes)
  const waves = computeDagWaves(nodes)
  const statusById = new Map(states.map((s) => [s.nodeId, s.status]))
  const done = states.filter((s) => s.status === 'completed').length
  const running = states.filter((s) => s.status === 'running').length
  const failed = states.filter((s) => s.status === 'failed').length
  const progressPct = nodes.length === 0 ? 0 : Math.round((done / nodes.length) * 100)
  const nextWave = waves.findIndex((w) =>
    w.nodeIds.some((id) => !['completed', 'cancelled'].includes(statusById.get(id) ?? ''))
  )
  const current = waves.length === 0 ? 0 : nextWave === -1 ? waves.length : nextWave + 1
  const waveText = t('triad.workbench.waveProgress', 'Wave {{current}} / {{total}}', {
    current,
    total: waves.length
  })
  const countsText = `${t('triad.workbench.doneCount', 'Done {{count}}', { count: done })} · ${t('triad.workbench.runningCount', 'Running {{count}}', { count: running })} · ${t('triad.workbench.failedCount', 'Failed {{count}}', { count: failed })}`
  const stageModes: readonly { id: TriadStageMode; label: string }[] = [
    { id: 'flow', label: t('triad.workbench.stageFlow', 'Flow') },
    { id: 'chat', label: t('triad.workbench.stageChat', 'Live chat') },
    { id: 'split', label: t('triad.workbench.stageSplit', 'Split') }
  ]
  const onGoalKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !autoRun) {
      e.preventDefault()
      props.onRunTeam()
    }
  }
  const addNode = (): void => {
    const next = addWorkflowNode(template, t)
    if (next !== template) {
      props.onChangeTemplate(next)
      props.onInspectNode(next.nodes.at(-1)?.id ?? '')
    }
  }
  const alertError = goalError ?? storeError
  const onRunClick = autoRun ? props.onToggleAutoRun : props.onRunTeam
  const onConfirmRework = (): void => props.onConfirmRework(reworkInputRef.current?.value ?? '')
  const runText = autoRun
    ? t('triad.dag.pauseAutoRun', 'Pause')
    : t('triad.workbench.runTeam', 'Run team')
  const editText = edit
    ? t('triad.workbench.doneEditing', 'Done editing')
    : t('triad.workbench.editFlow', 'Edit flow')
  const pausedHint = t('triad.dag.pausedHint', 'The run is paused until a gate is approved.')
  const goalPlaceholder = t(
    'triad.workbench.goalPlaceholder',
    'Describe the goal for the next run step'
  )
  const cliWarn = t('triad.health.missingCount', '{{count}} missing CLI', { count: missingCli })
  const editBar = !edit ? null : (
    <div className="flex flex-wrap items-center gap-1.5 rounded-md border border-triad-border bg-triad-panel-field px-2 py-1">
      <Button size="xs" variant="outline" disabled={busy} onClick={props.onRunStep}>
        {t('triad.workbench.runStep', 'Run step')}
      </Button>
      <TriadAutoLoopPolicySelect value={props.loopPolicy} onChange={props.onLoopPolicyChange} />
      <Button size="xs" variant="outline" disabled={busy} onClick={props.onSave}>
        {t('triad.workbench.save', 'Save')}
      </Button>
      {props.onSaveAsPlaybook && (
        <Button size="xs" variant="outline" onClick={props.onSaveAsPlaybook}>
          {t('triad.workbench.saveAsPlaybook', 'Save as playbook')}
        </Button>
      )}
      <Button size="xs" variant="ghost" disabled={!props.canReset} onClick={props.onReset}>
        {t('triad.workbench.reset', 'Reset')}
      </Button>
      <Button size="xs" variant="outline" disabled={busy} onClick={addNode}>
        {t('triad.workbench.addNode', 'Add node')}
      </Button>
    </div>
  )
  const emptyGoal = !autoRun && runGoal.trim().length === 0
  return (
    <>
      <div className="flex flex-wrap items-start gap-2">
        <Textarea
          ref={goalInputRef}
          rows={2}
          className="min-w-56 flex-1 resize-none"
          value={runGoal}
          disabled={busy}
          aria-invalid={Boolean(goalError)}
          aria-label={t('triad.workbench.goalLabel', 'Run goal')}
          placeholder={goalPlaceholder}
          onChange={(e) => props.onRunGoalChange(e.target.value)}
          onKeyDown={onGoalKeyDown}
        />
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            size="sm"
            variant={emptyGoal ? 'secondary' : 'default'}
            aria-description={emptyGoal ? goalPlaceholder : undefined}
            disabled={!autoRun && busy}
            onClick={onRunClick}
          >
            {runText}
          </Button>
          <Button
            size="sm"
            variant="outline"
            aria-pressed={edit}
            data-triad-compose-toggle=""
            onClick={toggleMode}
          >
            {editText}
          </Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={props.onOpenHistory}>
            {t('triad.runHistory.open', 'Run history')}
          </Button>
        </div>
      </div>
      {editBar}
      {reworkNodeId === null ? null : (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-triad-border bg-triad-panel-field px-2.5 py-1.5">
          <Input
            key={reworkNodeId}
            ref={reworkInputRef}
            className="min-w-48 flex-1"
            aria-label={t('triad.workbench.reworkNoteLabel', 'Rework note')}
            placeholder={t('triad.workbench.reworkNotePlaceholder', 'Add an optional note')}
          />
          <Button size="xs" disabled={busy} onClick={onConfirmRework}>
            {t('triad.workbench.reworkConfirm', 'Confirm rework')}
          </Button>
          <Button size="xs" variant="outline" onClick={props.onCancelRework}>
            {t('triad.workbench.reworkCancel', 'Cancel')}
          </Button>
        </div>
      )}
      <div className="space-y-1 rounded-md border border-triad-border bg-triad-panel-field px-2.5 py-2">
        <div className="flex flex-wrap items-center justify-between gap-2 text-2xs">
          <span className="font-medium text-triad-text-1">{waveText}</span>
          <div
            role="group"
            data-triad-stage-mode={stageMode}
            className="inline-flex items-center gap-0.5 rounded-md border border-triad-border bg-triad-bg p-0.5"
          >
            {stageModes.map((item) => (
              <Button
                key={item.id}
                type="button"
                size="xs"
                variant={stageMode === item.id ? 'secondary' : 'ghost'}
                aria-pressed={stageMode === item.id}
                onClick={() => props.onStageModeChange(item.id)}
              >
                {item.label}
              </Button>
            ))}
          </div>
          <span className="flex items-center gap-2 text-triad-text-2">
            {missingCli > 0 ? <span className="text-triad-ember">{cliWarn}</span> : null}
            <span>{countsText}</span>
          </span>
        </div>
        <div
          role="progressbar"
          aria-label={t('triad.workbench.waveBarLabel', 'Wave progress')}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={progressPct}
          className="h-1.5 overflow-hidden rounded-full bg-triad-bg"
        >
          <div className="h-full rounded-full bg-triad-beam" style={{ width: `${progressPct}%` }} />
        </div>
      </div>
      {props.feedback ? <output className={FEEDBACK}>{props.feedback}</output> : null}
      {dagPaused ? <p className="text-2xs text-triad-text-3">{pausedHint}</p> : null}
      {alertError ? (
        <p role="alert" className={ERR}>
          {alertError}
        </p>
      ) : null}
      {warnings ? (
        <p role="alert" className={WARN}>
          {warnings}
        </p>
      ) : null}
    </>
  )
}
