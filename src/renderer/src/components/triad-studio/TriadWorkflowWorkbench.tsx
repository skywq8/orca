import { useEffect, useEffectEvent, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useTriadPhase2Store } from '@/store/triad-studio/triad-phase2-store'
import {
  validateTriadDagTemplate,
  type TriadDagTemplate
} from '../../../../shared/triad-studio/triad-dag-contract'
import {
  applyTriadLoopRework,
  type TriadLoopEdgeCountMap
} from '../../../../shared/triad-studio/triad-workflow-graph'
import { autoRunSignature, withRunGoal } from './TriadDagTemplateSettings'
import { TriadFlowCanvas } from './TriadFlowCanvas'
import { TriadNodeInspectorDrawer } from './TriadNodeInspectorDrawer'
import { TriadTopShadeDrawer } from './TriadTopShadeDrawer'
import { evaluateDagAutoRun } from './triad-dag-waves'

const ALERT = 'rounded-md border border-triad-border p-2.5 text-2xs break-words text-triad-text-2'
const ERR = cn(ALERT, 'border-triad-ember/60 bg-triad-surface/95 text-triad-danger')
const WARN = cn(ALERT, 'border-triad-ember/60 bg-triad-surface/95')
const FEEDBACK = 'text-2xs break-words text-triad-text-2'
const MUTED = 'text-2xs text-triad-text-3'

export type TriadWorkflowWorkbenchProps = {
  template: TriadDagTemplate
  onChangeTemplate: (template: TriadDagTemplate) => void
  onAddNode: () => void
}

export function TriadWorkflowWorkbench(props: TriadWorkflowWorkbenchProps): React.JSX.Element {
  const { template, onChangeTemplate, onAddNode } = props
  const t = useTranslate()
  const dagWarnings = useTriadPhase2Store((state) => state.dagWarnings)
  const dagStates = useTriadPhase2Store((state) => state.dagStates)
  const dagPaused = useTriadPhase2Store((state) => state.dagPaused)
  const error = useTriadPhase2Store((state) => state.error)
  const saveTemplate = useTriadPhase2Store((state) => state.saveTemplate)
  const runDagStep = useTriadPhase2Store((state) => state.runDagStep)
  const resetDagStates = useTriadPhase2Store((state) => state.resetDagStates)
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null)
  const [runGoal, setRunGoal] = useState('')
  const [runId, setRunId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<string | null>(null)
  const [autoRun, setAutoRun] = useState(false)
  const [lastAutoRunDispatch, setLastAutoRunDispatch] = useState<string | null>(null)
  const [loopCounts, setLoopCounts] = useState<TriadLoopEdgeCountMap>({})

  const fail = (result: { code?: string; message?: string }): void => {
    setFeedback(`${result.code ?? 'error'}: ${result.message ?? ''}`)
  }
  const changeTemplate = (next: TriadDagTemplate): void => {
    setAutoRun(false)
    setLastAutoRunDispatch(null)
    onChangeTemplate(next)
  }

  const handleRunStep = async (approvedGateIds: string[]): Promise<void> => {
    if (busy) {
      return
    }
    const checked = validateTriadDagTemplate(template)
    if (!checked.ok) {
      setAutoRun(false)
      fail(checked)
      return
    }
    const goal = runGoal.trim()
    const nextTemplate =
      goal.length === 0 ? checked.value.template : withRunGoal(checked.value.template, goal)
    const nextRunId = runId ?? `dag-${nextTemplate.id}-${Date.now().toString(36)}`
    setBusy(true)
    setFeedback(null)
    const result = await runDagStep({
      template: nextTemplate,
      runId: nextRunId,
      states: dagStates,
      approvedGateIds
    })
    setRunId(nextRunId)
    setBusy(false)
    if (!result.ok) {
      setAutoRun(false)
      fail(result)
    } else if (result.stalled) {
      setFeedback(t('triad.dag.stalled', 'Some pending nodes are blocked.'))
    } else if (result.paused) {
      setFeedback(t('triad.dag.paused', 'Run is waiting for approval.'))
    }
  }

  const handleSave = async (): Promise<void> => {
    const checked = validateTriadDagTemplate(template)
    if (!checked.ok) {
      fail(checked)
      return
    }
    setAutoRun(false)
    setLastAutoRunDispatch(null)
    setBusy(true)
    const result = await saveTemplate(checked.value.template)
    setBusy(false)
    if (!result.ok) {
      fail(result)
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
    resetDagStates()
    setFeedback(null)
  }
  const toggleAutoRun = (): void => {
    if (autoRun) {
      setAutoRun(false)
      return
    }
    setLastAutoRunDispatch(null)
    setFeedback(null)
    setAutoRun(true)
  }

  const advanceAutoRun = useEffectEvent(() => {
    if (!autoRun || busy) {
      return
    }
    const checked = validateTriadDagTemplate(template)
    if (!checked.ok) {
      setAutoRun(false)
      fail(checked)
      return
    }
    const decision = evaluateDagAutoRun(checked.value.template.nodes, dagStates)
    if (decision.action === 'wait') {
      return
    }
    if (decision.action === 'advance') {
      const signature = autoRunSignature(dagStates)
      if (lastAutoRunDispatch === signature) {
        return
      }
      setLastAutoRunDispatch(signature)
      void handleRunStep([])
      return
    }
    setAutoRun(false)
    if (decision.action === 'paused_gate') {
      setFeedback(t('triad.dag.pausedHint', 'The run is paused until a gate is approved.'))
    } else if (decision.action === 'paused_failed') {
      setFeedback(t('triad.dag.autoRunStopped', 'Auto-run stopped: a node failed or is blocked.'))
    } else {
      setFeedback(t('triad.dag.autoRunDone', 'All DAG waves completed.'))
    }
  })
  useEffect(() => void advanceAutoRun(), [autoRun, busy, dagStates])

  const handleRework = async (nodeId: string): Promise<void> => {
    const edges = template.loopEdges ?? []
    const edge =
      edges.find((item) => item.fromNodeId === nodeId) ??
      edges.find((item) => item.toNodeId === nodeId)
    if (edge === undefined) {
      setFeedback(
        `no_loop_edge: ${t('triad.workbench.reworkNoEdge', 'No loop edge is attached to this node.')}`
      )
      return
    }
    const checked = validateTriadDagTemplate(template)
    if (!checked.ok) {
      fail(checked)
      return
    }
    const reworked = applyTriadLoopRework({
      template: checked.value.template,
      edgeId: edge.id,
      states: dagStates,
      loopCounts
    })
    if (!reworked.ok) {
      fail(reworked)
      return
    }
    const nextRunId = `dag-${checked.value.template.id}-${Date.now().toString(36)}`
    setAutoRun(false)
    setLastAutoRunDispatch(null)
    setRunId(null)
    setLoopCounts(reworked.value.loopCounts)
    setBusy(true)
    setFeedback(null)
    const result = await runDagStep({
      template: checked.value.template,
      runId: nextRunId,
      states: reworked.value.states,
      approvedGateIds: []
    })
    setRunId(nextRunId)
    setBusy(false)
    if (!result.ok) {
      fail(result)
      return
    }
    setFeedback(t('triad.workbench.reworkRequested', 'Rework requested.'))
  }

  const canReset = !busy && dagStates.length > 0

  return (
    <section className="flex min-w-0 flex-col gap-3" data-triad-workbench="">
      <TriadTopShadeDrawer
        template={template}
        selectedNodeId={selectedNodeId}
        onSelectNode={setSelectedNodeId}
        defaultExpanded={false}
      />
      <div className="flex min-w-0 flex-col gap-3 rounded-lg border border-triad-border bg-triad-surface p-3">
        <div className="flex flex-wrap items-center gap-2">
          <Input
            className="min-w-48 flex-1"
            value={runGoal}
            disabled={busy}
            aria-label={t('triad.workbench.goalLabel', 'Run goal')}
            placeholder={t(
              'triad.workbench.goalPlaceholder',
              'Describe the goal for the next run step'
            )}
            onChange={(event) => setRunGoal(event.target.value)}
          />
          <Button size="sm" disabled={busy} onClick={() => void handleRunStep([])}>
            {t('triad.workbench.runStep', 'Run step')}
          </Button>
          <Button size="sm" variant="outline" onClick={toggleAutoRun}>
            {autoRun ? t('triad.dag.pauseAutoRun', 'Pause') : t('triad.dag.autoRun', 'Auto-run')}
          </Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void handleSave()}>
            {t('triad.workbench.save', 'Save')}
          </Button>
          <Button size="sm" variant="ghost" disabled={!canReset} onClick={resetRun}>
            {t('triad.workbench.reset', 'Reset')}
          </Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={onAddNode}>
            {t('triad.workbench.addNode', 'Add node')}
          </Button>
        </div>
        {feedback ? (
          <p role="status" className={FEEDBACK}>
            {feedback}
          </p>
        ) : null}
        {dagPaused ? (
          <p className={MUTED}>
            {t('triad.dag.pausedHint', 'The run is paused until a gate is approved.')}
          </p>
        ) : null}
        {error ? (
          <p role="alert" className={ERR}>
            {error}
          </p>
        ) : null}
        {dagWarnings.length > 0 ? (
          <p role="alert" className={WARN}>
            {dagWarnings.join(' · ')}
          </p>
        ) : null}
        <TriadFlowCanvas
          template={template}
          selectedNodeId={selectedNodeId}
          busy={busy}
          onChangeTemplate={changeTemplate}
          onSelectNode={setSelectedNodeId}
        />
        <TriadNodeInspectorDrawer
          template={template}
          nodeId={selectedNodeId}
          busy={busy}
          onClose={() => setSelectedNodeId(null)}
          onChangeTemplate={changeTemplate}
          onRework={(nodeId) => void handleRework(nodeId)}
        />
      </div>
    </section>
  )
}
