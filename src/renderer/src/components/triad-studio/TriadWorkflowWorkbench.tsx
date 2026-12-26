import { useEffect, useEffectEvent, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useTriadPhase2Store } from '@/store/triad-studio/triad-phase2-store'
import { useTriadDagRunStore } from '@/store/triad-studio/triad-dag-run-store'
import { validateTriadDagTemplate } from '../../../../shared/triad-studio/triad-dag-contract'
import type { TriadDagTemplate } from '../../../../shared/triad-studio/triad-dag-contract'
import type { TriadDagRunRecord } from '../../../../shared/triad-studio/triad-dag-run-history'
import { applyTriadLoopRework as applyRework } from '../../../../shared/triad-studio/triad-workflow-graph'
import { autoRunSignature, withRunGoal } from './TriadDagTemplateSettings'
import { TriadDagRunHistorySheet } from './TriadDagRunHistorySheet'
import { TriadFlowCanvas } from './TriadFlowCanvas'
import { TriadNodeInspectorDrawer } from './TriadNodeInspectorDrawer'
import { TriadTopShadeDrawer } from './TriadTopShadeDrawer'
import { TriadWorkbenchToolbar } from './TriadWorkbenchToolbar'
import { TriadRunClosureBanner } from './TriadRunClosureBanner'
import { refreshTriadRunDiffs, useTriadDagRunSync } from './use-triad-dag-run-sync'
import { evaluateDagAutoRun } from './triad-dag-waves'
import { withReworkNote } from './triad-flow-presets'
import { decideTriadAutoLoopAction } from './triad-auto-loop'
import { buildTriadRunClosureSummary, prepareTriadRunTeamStart } from './triad-run-closure'

export type TriadWorkflowWorkbenchProps = {
  template: TriadDagTemplate
  onChangeTemplate: (template: TriadDagTemplate) => void
  onSaveAsPlaybook?: () => void
  projectId?: string
}

export function TriadWorkflowWorkbench(props: TriadWorkflowWorkbenchProps): React.JSX.Element {
  const { template, onChangeTemplate, onSaveAsPlaybook, projectId } = props
  const t = useTranslate()
  const nodeSummaries = useTriadPhase2Store((state) => state.nodeSummaries)
  const nodeWorktreeIds = useTriadPhase2Store((state) => state.nodeWorktreeIds)
  const dagStates = useTriadPhase2Store((state) => state.dagStates)
  type DagStates = typeof dagStates
  const saveTemplate = useTriadPhase2Store((state) => state.saveTemplate)
  const runDagStep = useTriadPhase2Store((state) => state.runDagStep)
  const resetDagStates = useTriadPhase2Store((state) => state.resetDagStates)
  const hydrateDagRun = useTriadPhase2Store((state) => state.hydrateDagRun)
  const [activeSessionNodeId, setActiveSessionNodeId] = useState<string | null>(null)
  const [inspectedNodeId, setInspectedNodeId] = useState<string | null>(null)
  const [shadeExpanded, setShadeExpanded] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [runGoal, setRunGoal] = useState('')
  const [runId, setRunId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<string | null>(null)
  const [autoRun, setAutoRun] = useState(false)
  const pendingFlowGoal = useTriadDagRunStore((state) => state.pendingFlowGoal)
  const diffByWorktreeId = useTriadDagRunStore((state) => state.diffByWorktreeId)
  const [loopPolicy, setLoopPolicy] = useState<'off' | 'on-failure' | 'failure-and-reject'>('off')
  const [lastAutoRunDispatch, setLastAutoRunDispatch] = useState<string | null>(null)
  const [loopCounts, setLoopCounts] = useState<Record<string, number>>({})
  const [reworkNodeId, setReworkNodeId] = useState<string | null>(null)
  const syncInput = { projectId, template, runGoal, runId, loopCounts }
  const [durationsMs, replaceDurations, markRestored] = useTriadDagRunSync(syncInput)
  const noEdge = t('triad.workbench.reworkNoEdge', 'No loop edge is attached to this node.')
  const failStop = (r: { code?: string; message?: string }): void => {
    setAutoRun(false)
    setFeedback(`${r.code ?? 'error'}: ${r.message ?? ''}`)
  }
  const stopAuto = (): void => {
    setAutoRun(false)
    setLastAutoRunDispatch(null)
  }
  const changeTemplate = (next: TriadDagTemplate): void => {
    stopAuto()
    onChangeTemplate(next)
  }
  const handleSelectNode = (nodeId: string | null): void => {
    setActiveSessionNodeId(nodeId)
    setShadeExpanded((expanded) => expanded || (nodeId !== null && nodeId.trim().length > 0))
  }
  const dispatchStep = async (tpl: TriadDagTemplate, id: string, s: DagStates, gates: string[]) => {
    setBusy(true)
    setFeedback(null)
    const base = { template: tpl, runId: id, states: s, approvedGateIds: gates }
    const result = await runDagStep({ ...base, ...(projectId ? { projectId } : {}) })
    setRunId(id)
    setBusy(false)
    return result
  }
  const applyStepOutcome = (
    result: Awaited<ReturnType<typeof dispatchStep>>,
    focusAny = false
  ): void => {
    const running = result.states.find((state) => state.status === 'running')
    const locked =
      !focusAny && activeSessionNodeId !== null && activeSessionNodeId !== running?.nodeId
    if (running !== undefined && !locked) {
      setActiveSessionNodeId(running.nodeId)
      setShadeExpanded(true)
    }
    if (result.stalled) {
      setFeedback(t('triad.dag.stalled', 'Some pending nodes are blocked.'))
    } else if (result.paused) {
      setFeedback(t('triad.dag.paused', 'Run is waiting for approval.'))
    }
  }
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
    const result = await dispatchStep(nextTemplate, nextRunId, dagStates, approvedGateIds)
    if (!result.ok) {
      return failStop(result)
    }
    applyStepOutcome(result)
  }

  const handleRunTeam = async (): Promise<void> => {
    if (busy) {
      return
    }
    const checked = validateTriadDagTemplate(template)
    if (!checked.ok) {
      return failStop(checked)
    }
    setLastAutoRunDispatch(null)
    const dag = checked.value.template
    const nextTemplate = runGoal.trim() ? withRunGoal(dag, runGoal.trim()) : dag
    if (!prepareTriadRunTeamStart(dag.nodes, dagStates).restartFresh) {
      setAutoRun(true)
      if (!dagStates.some((state) => state.status === 'running')) {
        void handleRunStep([])
      }
      return
    }
    resetRun()
    setAutoRun(true)
    const nextRunId = `dag-${dag.id}-${Date.now().toString(36)}`
    const result = await dispatchStep(nextTemplate, nextRunId, [], [])
    if (!result.ok) {
      return failStop(result)
    }
    applyStepOutcome(result, true)
  }

  const handleSave = async (): Promise<void> => {
    const checked = validateTriadDagTemplate(template)
    if (!checked.ok) {
      return failStop(checked)
    }
    setAutoRun(false)
    setBusy(true)
    const result = await saveTemplate(checked.value.template)
    setBusy(false)
    if (!result.ok) {
      return failStop(result)
    }
    onChangeTemplate(result.value)
    setFeedback(t('triad.workbench.saved', 'Workflow saved.'))
  }

  const resetRun = (): void => {
    stopAuto()
    setRunId(null)
    setActiveSessionNodeId(null)
    setLoopCounts({})
    replaceDurations()
    setReworkNodeId(null)
    resetDagStates()
    setFeedback(null)
  }
  const handleRestoreRun = (record: TriadDagRunRecord, resume: boolean): void => {
    stopAuto()
    onChangeTemplate(record.templateSnapshot)
    setRunGoal(record.runGoal)
    setLoopCounts({ ...record.loopCounts })
    replaceDurations({ ...record.durationsMs })
    setRunId(record.runId)
    markRestored(record.runId)
    hydrateDagRun(record, resume)
    refreshTriadRunDiffs(record.nodeWorktreeIds)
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
    const result = await dispatchStep(runTemplate, nextRunId, reworked.value.states, [])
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
      setFeedback(t('triad.dag.pausedHint', 'The run is paused until a gate is approved.'))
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
    setInspectedNodeId(null)
    setReworkNodeId(id)
  }
  const closureSummary = buildTriadRunClosureSummary({
    goal: runGoal,
    template,
    states: dagStates,
    nodeSummaries,
    nodeWorktreeIds,
    diffByWorktreeId
  })

  return (
    <section className="flex h-full min-h-0 min-w-0 flex-1 flex-col gap-3" data-triad-workbench="">
      <TriadTopShadeDrawer
        template={template}
        selectedNodeId={activeSessionNodeId}
        expanded={shadeExpanded}
        onExpandedChange={setShadeExpanded}
        onInspectNode={setInspectedNodeId}
        busy={busy}
        onSelectNode={handleSelectNode}
        onApproveGate={(nodeId) => void handleRunStep([nodeId])}
        onRequestRework={requestRework}
      />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 rounded-lg border border-triad-border bg-triad-surface p-3">
        <TriadWorkbenchToolbar
          template={template}
          onChangeTemplate={changeTemplate}
          onInspectNode={setInspectedNodeId}
          runGoal={runGoal}
          onRunGoalChange={setRunGoal}
          busy={busy}
          onRunStep={() => void handleRunStep([])}
          onRunTeam={() => void handleRunTeam()}
          loopPolicy={loopPolicy}
          onLoopPolicyChange={setLoopPolicy}
          autoRun={autoRun}
          onToggleAutoRun={() => {
            setLastAutoRunDispatch(null)
            setFeedback(null)
            setAutoRun(!autoRun)
          }}
          onSave={() => void handleSave()}
          onSaveAsPlaybook={onSaveAsPlaybook}
          canReset={!busy && dagStates.length > 0}
          onReset={resetRun}
          onOpenHistory={() => setHistoryOpen(true)}
          reworkNodeId={reworkNodeId}
          onConfirmRework={(note) => {
            if (reworkNodeId !== null) {
              void handleRework(reworkNodeId, note)
            }
            setReworkNodeId(null)
          }}
          onCancelRework={() => setReworkNodeId(null)}
          feedback={feedback}
        />
        <TriadRunClosureBanner summary={closureSummary} onReset={resetRun} />
        <TriadFlowCanvas
          template={template}
          selectedNodeId={activeSessionNodeId}
          busy={busy}
          loopCounts={loopCounts}
          durationsMs={durationsMs}
          onChangeTemplate={changeTemplate}
          onSelectNode={handleSelectNode}
          onInspectNode={setInspectedNodeId}
          onApproveGate={(nodeId) => void handleRunStep([nodeId])}
          onRequestRework={requestRework}
        />
        <TriadNodeInspectorDrawer
          template={template}
          nodeId={inspectedNodeId}
          busy={busy}
          onClose={() => setInspectedNodeId(null)}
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
