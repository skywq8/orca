import { useRef } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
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

const ALERT = 'rounded-md border border-triad-border p-2.5 text-2xs break-words text-triad-text-2'
const ERR = cn(ALERT, 'border-triad-ember/60 bg-triad-surface/95 text-triad-danger')
const WARN = cn(ALERT, 'border-triad-ember/60 bg-triad-surface/95')
const FEEDBACK = 'text-2xs break-words text-triad-text-2'

function addWorkflowNode(template: TriadDagTemplate, t: Translate): TriadDagTemplate {
  if (template.nodes.length >= TRIAD_DAG_MAX_NODES) {
    return template
  }
  let index = template.nodes.length + 1
  while (template.nodes.some((node) => node.id === `node-${index}`)) {
    index += 1
  }
  const label = t('triad.dag.nodeHeading', 'Node {{index}}', { index })
  const nodes: TriadDagTemplate['nodes'] = [
    ...template.nodes,
    { id: `node-${index}`, label, kind: 'agent', dependsOn: [], worktreePolicy: 'isolated' }
  ]
  return { ...template, nodes }
}

export type TriadWorkbenchToolbarProps = {
  template: TriadDagTemplate
  onChangeTemplate: (template: TriadDagTemplate) => void
  onInspectNode: (nodeId: string) => void
  runGoal: string
  onRunGoalChange: (value: string) => void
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
  const t = useTranslate()
  const edit = (props.mode ?? 'run') === 'edit'
  const toggleMode = (): void => props.onModeChange?.(edit ? 'run' : 'edit')
  const reworkInputRef = useRef<HTMLInputElement>(null)
  const states = useTriadPhase2Store((state) => state.dagStates)
  const dagPaused = useTriadPhase2Store((state) => state.dagPaused)
  const error = useTriadPhase2Store((state) => state.error)
  const warnings = useTriadPhase2Store((state) => state.dagWarnings).join(' · ')
  const nodes = props.template.nodes
  const missingCli = useTriadMissingAgentCount(nodes)
  const waves = computeDagWaves(nodes)
  const statusById = new Map(states.map((state) => [state.nodeId, state.status]))
  const completedCount = states.filter((state) => state.status === 'completed').length
  const runningCount = states.filter((state) => state.status === 'running').length
  const failedCount = states.filter((state) => state.status === 'failed').length
  const progressPct = nodes.length === 0 ? 0 : Math.round((completedCount / nodes.length) * 100)
  const barStyle = { width: `${progressPct}%` }
  const nextWave = waves.findIndex((wave) =>
    wave.nodeIds.some((id) => !['completed', 'cancelled'].includes(statusById.get(id) ?? ''))
  )
  const currentWave = waves.length === 0 ? 0 : nextWave === -1 ? waves.length : nextWave + 1
  const waveText = t('triad.workbench.waveProgress', 'Wave {{current}} / {{total}}', {
    current: currentWave,
    total: waves.length
  })
  const countsText = `${t('triad.workbench.doneCount', 'Done {{count}}', { count: completedCount })} · ${t('triad.workbench.runningCount', 'Running {{count}}', { count: runningCount })} · ${t('triad.workbench.failedCount', 'Failed {{count}}', { count: failedCount })}`
  const cliWarn = t('triad.health.missingCount', '{{count}} missing CLI', { count: missingCli })
  const addNode = (): void => {
    const next = addWorkflowNode(props.template, t)
    if (next === props.template) {
      return
    }
    props.onChangeTemplate(next)
    props.onInspectNode(next.nodes.at(-1)?.id ?? '')
  }
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          className="min-w-48 flex-1"
          value={props.runGoal}
          disabled={props.busy}
          aria-label={t('triad.workbench.goalLabel', 'Run goal')}
          placeholder={t(
            'triad.workbench.goalPlaceholder',
            'Describe the goal for the next run step'
          )}
          onChange={(event) => props.onRunGoalChange(event.target.value)}
        />
        <Button
          size="sm"
          disabled={!props.autoRun && props.busy}
          onClick={props.autoRun ? props.onToggleAutoRun : props.onRunTeam}
        >
          {props.autoRun
            ? t('triad.dag.pauseAutoRun', 'Pause')
            : t('triad.workbench.runTeam', 'Run team')}
        </Button>
        <Button
          size="sm"
          variant="outline"
          aria-pressed={edit}
          data-triad-compose-toggle=""
          onClick={toggleMode}
        >
          {edit
            ? t('triad.workbench.doneEditing', 'Done editing')
            : t('triad.workbench.editFlow', 'Edit flow')}
        </Button>
        <Button size="sm" variant="outline" disabled={props.busy} onClick={props.onOpenHistory}>
          {t('triad.runHistory.open', 'Run history')}
        </Button>
      </div>
      {edit ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" disabled={props.busy} onClick={props.onRunStep}>
            {t('triad.workbench.runStep', 'Run step')}
          </Button>
          <TriadAutoLoopPolicySelect value={props.loopPolicy} onChange={props.onLoopPolicyChange} />
          <Button size="sm" variant="outline" disabled={props.busy} onClick={props.onSave}>
            {t('triad.workbench.save', 'Save')}
          </Button>
          {props.onSaveAsPlaybook === undefined ? null : (
            <Button size="sm" variant="outline" onClick={props.onSaveAsPlaybook}>
              {t('triad.workbench.saveAsPlaybook', 'Save as playbook')}
            </Button>
          )}
          <Button size="sm" variant="ghost" disabled={!props.canReset} onClick={props.onReset}>
            {t('triad.workbench.reset', 'Reset')}
          </Button>
          <Button size="sm" variant="outline" disabled={props.busy} onClick={addNode}>
            {t('triad.workbench.addNode', 'Add node')}
          </Button>
        </div>
      ) : null}
      {props.reworkNodeId === null ? null : (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-triad-border bg-triad-panel-field px-2.5 py-1.5">
          <Input
            key={props.reworkNodeId}
            ref={reworkInputRef}
            className="min-w-48 flex-1"
            aria-label={t('triad.workbench.reworkNoteLabel', 'Rework note')}
            placeholder={t('triad.workbench.reworkNotePlaceholder', 'Add an optional note')}
          />
          <Button
            size="xs"
            disabled={props.busy}
            onClick={() => props.onConfirmRework(reworkInputRef.current?.value ?? '')}
          >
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
          <span className="flex items-center gap-2 text-triad-text-2">
            {missingCli > 0 ? <span className="text-triad-ember">{cliWarn}</span> : null}
            <span>{countsText}</span>
          </span>
        </div>
        <div
          role="progressbar"
          aria-label={t('triad.workbench.waveBarLabel', 'Wave progress')}
          aria-valuenow={progressPct}
          className="h-1.5 overflow-hidden rounded-full bg-triad-bg"
        >
          <div className="h-full rounded-full bg-triad-beam" style={barStyle} />
        </div>
      </div>
      {props.feedback ? <output className={FEEDBACK}>{props.feedback}</output> : null}
      {dagPaused ? (
        <p className="text-2xs text-triad-text-3">
          {t('triad.dag.pausedHint', 'The run is paused until a gate is approved.')}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className={ERR}>
          {error}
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
