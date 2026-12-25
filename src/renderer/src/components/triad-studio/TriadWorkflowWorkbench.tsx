import { useEffect, useEffectEvent, useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useTriadPhase2Store } from '@/store/triad-studio/triad-phase2-store'
import { useTriadDagRunStore } from '@/store/triad-studio/triad-dag-run-store'
import {
  TRIAD_DAG_MAX_NODES,
  validateTriadDagTemplate,
  type TriadDagTemplate
} from '../../../../shared/triad-studio/triad-dag-contract'
import type { TriadDagRunRecord } from '../../../../shared/triad-studio/triad-dag-run-history'
import { applyTriadLoopRework as applyRework } from '../../../../shared/triad-studio/triad-workflow-graph'
import { autoRunSignature, withRunGoal } from './TriadDagTemplateSettings'
import { TriadDagRunHistorySheet } from './TriadDagRunHistorySheet'
import { TriadFlowCanvas, useTriadMissingAgentCount } from './TriadFlowCanvas'
import { TriadNodeInspectorDrawer } from './TriadNodeInspectorDrawer'
import { TriadTopShadeDrawer } from './TriadTopShadeDrawer'
import { refreshTriadRunDiffs, useTriadDagRunSync } from './use-triad-dag-run-sync'
import { computeDagWaves, evaluateDagAutoRun } from './triad-dag-waves'
import { withReworkNote } from './triad-flow-presets'
import { TriadAutoLoopPolicySelect } from './TriadAutoLoopPolicySelect'
import { decideTriadAutoLoopAction, TRIAD_DEFAULT_AUTO_LOOP_POLICY } from './triad-auto-loop'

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

export type TriadWorkflowWorkbenchProps = {
  template: TriadDagTemplate
  onChangeTemplate: (template: TriadDagTemplate) => void
  onSaveAsPlaybook?: () => void
  projectId?: string
}

export function TriadWorkflowWorkbench(props: TriadWorkflowWorkbenchProps): React.JSX.Element {
  const { template, onChangeTemplate, onSaveAsPlaybook, projectId } = props
  const t = useTranslate()
  const dagWarnings = useTriadPhase2Store((state) => state.dagWarnings)
  const nodeSummaries = useTriadPhase2Store((state) => state.nodeSummaries)
  const dagStates = useTriadPhase2Store((state) => state.dagStates)
  const dagPaused = useTriadPhase2Store((state) => state.dagPaused)
  const error = useTriadPhase2Store((state) => state.error)
  const saveTemplate = useTriadPhase2Store((state) => state.saveTemplate)
  const runDagStep = useTriadPhase2Store((state) => state.runDagStep)
  const resetDagStates = useTriadPhase2Store((state) => state.resetDagStates)
  const hydrateDagRun = useTriadPhase2Store((state) => state.hydrateDagRun)
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [runGoal, setRunGoal] = useState('')
  const [runId, setRunId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<string | null>(null)
  const [autoRun, setAutoRun] = useState(false)
  const pendingFlowGoal = useTriadDagRunStore((state) => state.pendingFlowGoal)
  const [loopPolicy, setLoopPolicy] = useState<'off' | 'on-failure' | 'failure-and-reject'>(
    TRIAD_DEFAULT_AUTO_LOOP_POLICY
  )
  const [lastAutoRunDispatch, setLastAutoRunDispatch] = useState<string | null>(null)
  const [loopCounts, setLoopCounts] = useState<Record<string, number>>({})
  const [reworkNodeId, setReworkNodeId] = useState<string | null>(null)
  const [reworkNote, setReworkNote] = useState('')
  const syncInput = { projectId, template, runGoal, runId, loopCounts }
  const [durationsMs, replaceDurations, markRestored] = useTriadDagRunSync(syncInput)
  const missingCli = useTriadMissingAgentCount(template.nodes)
  const waves = useMemo(() => computeDagWaves(template.nodes), [template.nodes])
  const statusById = new Map(dagStates.map((state) => [state.nodeId, state.status]))
  const completedCount = dagStates.filter((state) => state.status === 'completed').length
  const runningCount = dagStates.filter((state) => state.status === 'running').length
  const failedCount = dagStates.filter((state) => state.status === 'failed').length
  const totalNodes = template.nodes.length
  const progressPct = totalNodes === 0 ? 0 : Math.round((completedCount / totalNodes) * 100)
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
  const pausedHint = t('triad.dag.pausedHint', 'The run is paused until a gate is approved.')
  const goalHint = t('triad.workbench.goalPlaceholder', 'Describe the goal for the next run step')
  const cliWarn = t('triad.health.missingCount', '{{count}} missing CLI', { count: missingCli })
  const noEdge = t('triad.workbench.reworkNoEdge', 'No loop edge is attached to this node.')
  const warnText = dagWarnings.join(' · ')
  const failStop = (r: { code?: string; message?: string }): void => {
    setAutoRun(false)
    setFeedback(`${r.code ?? 'error'}: ${r.message ?? ''}`)
  }
  const changeTemplate = (next: TriadDagTemplate): void => {
    setAutoRun(false)
    setLastAutoRunDispatch(null)
    onChangeTemplate(next)
  }
  const addNode = (): void => changeTemplate(addWorkflowNode(template, t))
  const dispatchStep = (tpl: TriadDagTemplate, id: string, s: typeof dagStates, gates: string[]) =>
    runDagStep({ template: tpl, runId: id, states: s, approvedGateIds: gates })
  const handleRunStep = async (approvedGateIds: string[]): Promise<void> => {
    if (busy) {
      return
    }
    const checked = validateTriadDagTemplate(template)
    if (!checked.ok) {
      return failStop(checked)
    }
    const goal = runGoal.trim()
    const nextTemplate = goal ? withRunGoal(checked.value.template, goal) : checked.value.template
    const nextRunId = runId ?? `dag-${nextTemplate.id}-${Date.now().toString(36)}`
    setBusy(true)
    setFeedback(null)
    const result = await dispatchStep(nextTemplate, nextRunId, dagStates, approvedGateIds)
    setRunId(nextRunId)
    setBusy(false)
    if (!result.ok) {
      failStop(result)
    } else if (result.stalled) {
      setFeedback(t('triad.dag.stalled', 'Some pending nodes are blocked.'))
    } else if (result.paused) {
      setFeedback(t('triad.dag.paused', 'Run is waiting for approval.'))
    }
  }

  const handleSave = async (): Promise<void> => {
    const checked = validateTriadDagTemplate(template)
    if (!checked.ok) {
      setFeedback(`${checked.code ?? 'error'}: ${checked.message ?? ''}`)
      return
    }
    setAutoRun(false)
    setLastAutoRunDispatch(null)
    setBusy(true)
    const result = await saveTemplate(checked.value.template)
    setBusy(false)
    if (!result.ok) {
      setFeedback(`${result.code ?? 'error'}: ${result.message ?? ''}`)
      return
    }
    onChangeTemplate(result.value)
    setFeedback(t('triad.workbench.saved', 'Workflow saved.'))
  }

  const resetRun = (): void => {
    setLastAutoRunDispatch(null)
    setAutoRun(false)
    setRunId(null)
    setLoopCounts({})
    replaceDurations()
    setReworkNodeId(null)
    setReworkNote('')
    resetDagStates()
    setFeedback(null)
  }
  const handleRestoreRun = (record: TriadDagRunRecord, resume: boolean): void => {
    setAutoRun(false)
    setLastAutoRunDispatch(null)
    onChangeTemplate(record.templateSnapshot)
    setRunGoal(record.runGoal)
    setLoopCounts({ ...record.loopCounts })
    replaceDurations({ ...record.durationsMs })
    setRunId(record.runId)
    markRestored(record.runId)
    hydrateDagRun(record, resume)
    refreshTriadRunDiffs(record.nodeWorktreeIds)
  }
  const toggleAutoRun = (): void => {
    setLastAutoRunDispatch(null)
    setFeedback(null)
    setAutoRun(!autoRun)
  }
  const handleRework = async (id: string, note = '', edgeId = '', keep = false): Promise<void> => {
    const edges = template.loopEdges ?? []
    const edge =
      edges.find((e) => e.id === edgeId) ??
      edges.find((e) => e.fromNodeId === id || e.toNodeId === id)
    if (edge === undefined) {
      return failStop({ code: 'no_loop_edge', message: noEdge })
    }
    const checked = validateTriadDagTemplate(template)
    if (!checked.ok) {
      return failStop(checked)
    }
    const dag = checked.value.template
    const reworked = applyRework({ template: dag, edgeId: edge.id, states: dagStates, loopCounts })
    if (!reworked.ok) {
      return failStop(reworked)
    }
    const runTemplate = withReworkNote(dag, edge.toNodeId, note)
    const nextRunId = `dag-${dag.id}-${Date.now().toString(36)}`
    setAutoRun(keep && autoRun)
    setLastAutoRunDispatch(null)
    setRunId(null)
    setLoopCounts(reworked.value.loopCounts)
    setBusy(true)
    setFeedback(null)
    const result = await dispatchStep(runTemplate, nextRunId, reworked.value.states, [])
    setRunId(nextRunId)
    setBusy(false)
    if (!result.ok) {
      return failStop(result)
    }
    setFeedback(t('triad.workbench.reworkRequested', 'Rework requested.'))
  }

  const advanceAutoRun = useEffectEvent(() => {
    if (!autoRun || busy) {
      return
    }
    const checked = validateTriadDagTemplate(template)
    if (!checked.ok) {
      return failStop(checked)
    }
    const decision = evaluateDagAutoRun(checked.value.template.nodes, dagStates)
    if (decision.action === 'wait') {
      return
    }
    const loopInput = { ...syncInput, policy: loopPolicy, states: dagStates, nodeSummaries }
    const loop = decideTriadAutoLoopAction({ ...loopInput, template: checked.value.template })
    if (loop.action !== 'none') {
      if (loop.action === 'rework') {
        void handleRework(loop.fromNodeId ?? '', loop.note ?? '', loop.edgeId, true)
        return
      }
      setAutoRun(false)
      setFeedback(t('triad.autoLoop.limitReached', 'Max loops reached. Decide next step.'))
      return
    }
    if (decision.action === 'advance') {
      const signature = autoRunSignature(dagStates)
      if (lastAutoRunDispatch !== signature) {
        setLastAutoRunDispatch(signature)
        void handleRunStep([])
      }
      return
    }
    setAutoRun(false)
    if (decision.action === 'paused_gate') {
      setFeedback(pausedHint)
    } else if (decision.action === 'paused_failed') {
      setFeedback(t('triad.dag.autoRunStopped', 'Auto-run stopped: a node failed or is blocked.'))
    } else {
      setFeedback(t('triad.dag.autoRunDone', 'All DAG waves completed.'))
    }
  })
  useEffect(() => void advanceAutoRun(), [autoRun, busy, dagStates])
  useEffect(() => {
    if (pendingFlowGoal?.trim()) {
      setRunGoal(pendingFlowGoal)
      useTriadDagRunStore.getState().consumePendingFlowGoal()
      setFeedback(t('triad.discuss.promotedToFlow', 'Goal imported from Discuss.'))
    }
  }, [pendingFlowGoal, t])

  const requestRework = (id: string): void => {
    if (!(template.loopEdges ?? []).some((e) => e.fromNodeId === id || e.toNodeId === id)) {
      setFeedback(noEdge)
      return
    }
    setSelectedNodeId(null)
    setReworkNote('')
    setReworkNodeId(id)
  }

  const confirmRework = (): void => {
    if (reworkNodeId !== null) {
      void handleRework(reworkNodeId, reworkNote)
    }
    setReworkNodeId(null)
  }

  const canReset = !busy && dagStates.length > 0

  return (
    <section className="flex h-full min-h-0 min-w-0 flex-1 flex-col gap-3" data-triad-workbench="">
      <TriadTopShadeDrawer
        template={template}
        selectedNodeId={selectedNodeId}
        busy={busy}
        onSelectNode={setSelectedNodeId}
        onApproveGate={(nodeId) => void handleRunStep([nodeId])}
        onRequestRework={requestRework}
        defaultExpanded={false}
      />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 rounded-lg border border-triad-border bg-triad-surface p-3">
        <div className="flex flex-wrap items-center gap-2">
          <Input
            className="min-w-48 flex-1"
            value={runGoal}
            disabled={busy}
            aria-label={t('triad.workbench.goalLabel', 'Run goal')}
            placeholder={goalHint}
            onChange={(event) => setRunGoal(event.target.value)}
          />
          <Button size="sm" disabled={busy} onClick={() => void handleRunStep([])}>
            {t('triad.workbench.runStep', 'Run step')}
          </Button>
          <TriadAutoLoopPolicySelect value={loopPolicy} onChange={setLoopPolicy} />
          {missingCli > 0 ? <span className="text-2xs text-triad-ember">{cliWarn}</span> : null}
          <Button size="sm" variant="outline" onClick={toggleAutoRun}>
            {autoRun ? t('triad.dag.pauseAutoRun', 'Pause') : t('triad.dag.autoRun', 'Auto-run')}
          </Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void handleSave()}>
            {t('triad.workbench.save', 'Save')}
          </Button>
          {onSaveAsPlaybook === undefined ? null : (
            <Button size="sm" variant="outline" onClick={onSaveAsPlaybook}>
              {t('triad.workbench.saveAsPlaybook', 'Save as playbook')}
            </Button>
          )}
          <Button size="sm" variant="ghost" disabled={!canReset} onClick={resetRun}>
            {t('triad.workbench.reset', 'Reset')}
          </Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={addNode}>
            {t('triad.workbench.addNode', 'Add node')}
          </Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => setHistoryOpen(true)}>
            {t('triad.runHistory.open', 'Run history')}
          </Button>
        </div>
        {reworkNodeId === null ? null : (
          <div className="flex flex-wrap items-center gap-2 rounded-md border border-triad-border bg-triad-panel-field px-2.5 py-1.5">
            <Input
              className="min-w-48 flex-1"
              value={reworkNote}
              aria-label={t('triad.workbench.reworkNoteLabel', 'Rework note')}
              placeholder={t('triad.workbench.reworkNotePlaceholder', 'Add an optional note')}
              onChange={(event) => setReworkNote(event.target.value)}
            />
            <Button size="xs" disabled={busy} onClick={confirmRework}>
              {t('triad.workbench.reworkConfirm', 'Confirm rework')}
            </Button>
            <Button size="xs" variant="outline" onClick={() => setReworkNodeId(null)}>
              {t('triad.workbench.reworkCancel', 'Cancel')}
            </Button>
          </div>
        )}
        <div className="space-y-1 rounded-md border border-triad-border bg-triad-panel-field px-2.5 py-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-2xs">
            <span className="font-medium text-triad-text-1">{waveText}</span>
            <span className="text-triad-text-2">{countsText}</span>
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
        {feedback ? <output className={FEEDBACK}>{feedback}</output> : null}
        {dagPaused ? <p className="text-2xs text-triad-text-3">{pausedHint}</p> : null}
        {error ? (
          <p role="alert" className={ERR}>
            {error}
          </p>
        ) : null}
        {warnText ? (
          <p role="alert" className={WARN}>
            {warnText}
          </p>
        ) : null}
        <TriadFlowCanvas
          template={template}
          selectedNodeId={selectedNodeId}
          busy={busy}
          loopCounts={loopCounts}
          durationsMs={durationsMs}
          onChangeTemplate={changeTemplate}
          onSelectNode={setSelectedNodeId}
          onApproveGate={(nodeId) => void handleRunStep([nodeId])}
          onRequestRework={requestRework}
        />
        <TriadNodeInspectorDrawer
          template={template}
          nodeId={selectedNodeId}
          busy={busy}
          onClose={() => setSelectedNodeId(null)}
          onChangeTemplate={changeTemplate}
          onRework={requestRework}
        />
      </div>
      <TriadDagRunHistorySheet
        open={historyOpen}
        projectId={projectId}
        onOpenChange={setHistoryOpen}
        onRestoreRun={handleRestoreRun}
      />
    </section>
  )
}
