import { useEffect, useEffectEvent, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useTriadPhase2Store } from '@/store/triad-studio/triad-phase2-store'
import { useTriadDagRunStore } from '@/store/triad-studio/triad-dag-run-store'
import { validateTriadDagTemplate } from '../../../../shared/triad-studio/triad-dag-contract'
import type { TriadDagTemplate } from '../../../../shared/triad-studio/triad-dag-contract'
import type { TriadDagRunRecord } from '../../../../shared/triad-studio/triad-dag-run-history'
import { applyTriadLoopRework as applyRework } from '../../../../shared/triad-studio/triad-workflow-graph'
import { autoRunSignature, withRunGoal } from './TriadDagTemplateSettings'
import { refreshTriadRunDiffs, useTriadDagRunSync } from './use-triad-dag-run-sync'
import { evaluateDagAutoRun } from './triad-dag-waves'
import { withReworkNote } from './triad-flow-presets'
import { decideTriadAutoLoopAction } from './triad-auto-loop'
import { buildTriadRunClosureSummary, prepareTriadRunTeamStart } from './triad-run-closure'
import type { TriadWorkflowWorkbenchProps } from './TriadWorkflowWorkbench'

export function useTriadWorkflowWorkbench(props: TriadWorkflowWorkbenchProps) {
  const { template, onChangeTemplate, projectId } = props
  const t = useTranslate()
  const nodeSummaries = useTriadPhase2Store((state) => state.nodeSummaries)
  const nodeWorktreeIds = useTriadPhase2Store((state) => state.nodeWorktreeIds)
  const dagStates = useTriadPhase2Store((state) => state.dagStates)
  type DagStates = typeof dagStates
  const saveTemplate = useTriadPhase2Store((state) => state.saveTemplate)
  const runDagStep = useTriadPhase2Store((state) => state.runDagStep)
  const resetDagStates = useTriadPhase2Store((state) => state.resetDagStates)
  const hydrateDagRun = useTriadPhase2Store((state) => state.hydrateDagRun)
  const [mode, setMode] = useState<'run' | 'edit'>('run')
  const [activeNodeId, setActiveNodeId] = useState<string | null>(null)
  const [shadeExpanded, setShadeExpanded] = useState(false)
  const [runGoal, setRunGoal] = useState('')
  const [runId, setRunId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<string | null>(null)
  const [autoRun, setAutoRun] = useState(false)
  const diffByWorktreeId = useTriadDagRunStore((state) => state.diffByWorktreeId)
  const [loopPolicy, setLoopPolicy] = useState<'off' | 'on-failure' | 'failure-and-reject'>('off')
  const [lastAutoRunDispatch, setLastAutoRunDispatch] = useState<string | null>(null)
  const [loopCounts, setLoopCounts] = useState<Record<string, number>>({})
  const [reworkNodeId, setReworkNodeId] = useState<string | null>(null)
  const syncInput = { projectId, template, runGoal, runId, loopCounts }
  const [durationsMs, replaceDurations, markRestored] = useTriadDagRunSync(syncInput)
  const noEdge = t('triad.workbench.reworkNoEdge', 'No loop edge is attached to this node.')
  const stopWith = (message: string | null): void => {
    setAutoRun(false)
    setFeedback(message)
  }
  const failStop = (r: { code?: string; message?: string }): void =>
    stopWith(`${r.code ?? 'error'}: ${r.message ?? ''}`)
  const stopAuto = (): void => {
    setAutoRun(false)
    setLastAutoRunDispatch(null)
  }
  type StepResult = Awaited<ReturnType<typeof dispatchStep>>
  const dispatchStep = async (tpl: TriadDagTemplate, id: string, s: DagStates, g: string[]) => {
    setBusy(true)
    setFeedback(null)
    const base = { template: tpl, runId: id, states: s, approvedGateIds: g }
    const result = await runDagStep({ ...base, ...(projectId ? { projectId } : {}) })
    setRunId(id)
    setBusy(false)
    return result
  }
  const applyStepOutcome = (result: StepResult, focusAny = false): void => {
    const running = result.states.find((state) => state.status === 'running')
    const locked = !focusAny && activeNodeId !== null && activeNodeId !== running?.nodeId
    if (running !== undefined && !locked) {
      setActiveNodeId(running.nodeId)
      setShadeExpanded(true)
    }
    if (result.stalled) {
      setFeedback(t('triad.dag.stalled', 'Some pending nodes are blocked.'))
    } else if (result.paused) {
      setFeedback(t('triad.dag.paused', 'Run is waiting for approval.'))
    }
  }
  const handleRunStep = async (gates: string[], overrideRunId?: string): Promise<void> => {
    if (busy) {
      return
    }
    const checked = validateTriadDagTemplate(template)
    if (!checked.ok) {
      return failStop(checked)
    }
    const goal = runGoal.trim()
    const tpl = goal ? withRunGoal(checked.value.template, goal) : checked.value.template
    const nextRunId = overrideRunId ?? runId ?? `dag-${tpl.id}-${Date.now().toString(36)}`
    const result = await dispatchStep(tpl, nextRunId, overrideRunId ? [] : dagStates, gates)
    if (!result.ok) {
      return failStop(result)
    }
    applyStepOutcome(result, overrideRunId !== undefined)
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
    if (!prepareTriadRunTeamStart(checked.value.template.nodes, dagStates).restartFresh) {
      setAutoRun(true)
      if (!dagStates.some((state) => state.status === 'running')) {
        void handleRunStep([])
      }
      return
    }
    resetRun()
    setAutoRun(true)
    const nextRunId = `dag-${checked.value.template.id}-${Date.now().toString(36)}`
    await handleRunStep([], nextRunId)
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
    setActiveNodeId(null)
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
    const edge =
      (template.loopEdges ?? []).find((e) => e.id === edgeId) ??
      (template.loopEdges ?? []).find((e) => e.fromNodeId === id || e.toNodeId === id)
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
    if (decision.action !== 'wait') {
      const loopInput = { ...syncInput, policy: loopPolicy, states: dagStates, nodeSummaries }
      const loop = decideTriadAutoLoopAction({ ...loopInput, template: checked.value.template })
      if (loop.action !== 'none') {
        if (loop.action === 'rework') {
          void handleRework(loop.fromNodeId ?? '', loop.note ?? '', loop.edgeId, true)
          return
        }
        stopWith(t('triad.autoLoop.limitReached', 'Max loops reached. Decide next step.'))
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
      stopWith(
        decision.action === 'paused_gate'
          ? t('triad.dag.pausedHint', 'The run is paused until a gate is approved.')
          : decision.action === 'paused_failed'
            ? t('triad.dag.autoRunStopped', 'Auto-run stopped: a node failed or is blocked.')
            : t('triad.dag.autoRunDone', 'All DAG waves completed.')
      )
    }
  })
  useEffect(() => void advanceAutoRun(), [autoRun, busy, dagStates])
  const closureSummary = buildTriadRunClosureSummary({
    goal: runGoal,
    template,
    states: dagStates,
    nodeSummaries,
    nodeWorktreeIds,
    diffByWorktreeId
  })
  return {
    edit: { mode, setMode },
    view: { activeNodeId, setActiveNodeId, shadeExpanded, setShadeExpanded },
    run: { runGoal, setRunGoal, busy, feedback, autoRun, loopPolicy, setLoopPolicy },
    flow: { loopCounts, durationsMs, reworkNodeId, setReworkNodeId, canReset: !!dagStates.length },
    auto: { stopAuto, setAutoRun, setFeedback, setLastAutoRunDispatch },
    actions: { handleRunStep, handleRunTeam, handleSave, resetRun, handleRestoreRun, handleRework },
    closureSummary
  }
}
