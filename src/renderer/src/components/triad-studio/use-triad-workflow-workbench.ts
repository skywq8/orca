import { useEffect, useEffectEvent, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useTriadPhase2Store } from '@/store/triad-studio/triad-phase2-store'
import { useTriadDagRunStore } from '@/store/triad-studio/triad-dag-run-store'
import {
  validateTriadDagTemplate,
  type TriadDagTemplate
} from '../../../../shared/triad-studio/triad-dag-contract'
import type { TriadDagRunRecord } from '../../../../shared/triad-studio/triad-dag-run-history'
import type { TriadDagNodeRuntimePayload } from '../../../../shared/triad-studio/triad-phase2-channels'
import { applyTriadLoopRework as applyRework } from '../../../../shared/triad-studio/triad-workflow-graph'
import { refreshTriadRunDiffs, useTriadDagRunSync } from './use-triad-dag-run-sync'
import { evaluateDagAutoRun } from './triad-dag-waves'
import { withReworkNote } from './triad-flow-presets'
import { decideTriadAutoLoopAction } from './triad-auto-loop'
import {
  buildTriadRunClosureSummary as buildClosure,
  prepareTriadRunTeamStart as prepareStart,
  requiresTriadRunGoal
} from './triad-run-closure'
import type { TriadWorkflowWorkbenchProps } from './TriadWorkflowWorkbench'

export type TriadStageMode = 'flow' | 'chat' | 'split'

function withRunGoal(template: TriadDagTemplate, goal: string): TriadDagTemplate {
  const nodes = template.nodes.map((node) => {
    if (node.kind !== 'agent' || node.dependsOn.length > 0) {
      return node
    }
    const base = node.promptTemplate?.trim() ?? ''
    return { ...node, promptTemplate: base.length === 0 ? goal : `${base}\n\nTask:\n${goal}` }
  })
  return { ...template, nodes }
}

const autoRunSignature = (states: readonly TriadDagNodeRuntimePayload[]): string =>
  states.map((s) => `${s.nodeId}:${s.status}:${s.operationId ?? ''}:${s.attemptCount}`).join('|')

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
  const [stageMode, setStageMode] = useState<TriadStageMode>('flow')
  const [activeNodeId, setActiveNodeId] = useState<string | null>(null)
  const [runGoal, setRunGoal] = useState('')
  const [focusGoalSignal, setFocusGoalSignal] = useState(0)
  const [goalError, setGoalError] = useState<string | null>(null)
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
  const checkDag = (): TriadDagTemplate | null => {
    const checked = validateTriadDagTemplate(template)
    if (!checked.ok) {
      failStop(checked)
      return null
    }
    return checked.value.template
  }
  type StepResult = Awaited<ReturnType<typeof dispatchStep>>
  const dispatchStep = async (tpl: TriadDagTemplate, id: string, s: DagStates, g: string[]) => {
    setBusy(true)
    setFeedback(null)
    const input = { template: tpl, runId: id, states: s, approvedGateIds: g }
    const result = await runDagStep(projectId ? { ...input, projectId } : input)
    setRunId(id)
    setBusy(false)
    return result
  }
  const updateRunGoal = (value: string): void => {
    setRunGoal(value)
    setGoalError(value.trim() ? null : goalError)
  }
  const setEditMode = (next: 'run' | 'edit'): void => {
    setMode(next)
    setStageMode((c) => (next === 'edit' ? 'flow' : c))
  }
  const rejectEmptyGoal = (nodes: TriadDagTemplate['nodes'], states: DagStates): boolean => {
    if (!requiresTriadRunGoal(nodes, states) || runGoal.trim()) {
      return false
    }
    setGoalError(t('triad.workbench.goalRequired', 'Enter a goal before starting the team.'))
    setFocusGoalSignal((v) => v + 1)
    return true
  }
  const applyStepOutcome = (result: StepResult, focusAny = false): void => {
    const running = result.states.find((state) => state.status === 'running')
    const locked = !focusAny && activeNodeId !== null && activeNodeId !== running?.nodeId
    if (running !== undefined && !locked) {
      setActiveNodeId(running.nodeId)
      setStageMode((current) => (current === 'flow' ? 'split' : current))
    }
    if (result.stalled) {
      setFeedback(t('triad.dag.stalled', 'Some pending nodes are blocked.'))
    } else if (result.paused) {
      setFeedback(t('triad.dag.paused', 'Run is waiting for approval.'))
    }
  }
  const handleRunStep = async (gates: string[], overrideRunId?: string): Promise<void> => {
    const dag = busy ? null : checkDag()
    const effectiveStates = overrideRunId ? [] : dagStates
    if (dag === null || rejectEmptyGoal(dag.nodes, effectiveStates)) {
      return
    }
    const goal = runGoal.trim()
    const tpl = goal ? withRunGoal(dag, goal) : dag
    const nextRunId = overrideRunId ?? runId ?? `dag-${tpl.id}-${Date.now().toString(36)}`
    const result = await dispatchStep(tpl, nextRunId, effectiveStates, gates)
    if (!result.ok) {
      return failStop(result)
    }
    applyStepOutcome(result, overrideRunId !== undefined)
  }
  const handleRunTeam = async (): Promise<void> => {
    const dag = busy ? null : checkDag()
    if (dag === null || rejectEmptyGoal(dag.nodes, dagStates)) {
      return
    }
    setLastAutoRunDispatch(null)
    if (!prepareStart(dag.nodes, dagStates).restartFresh) {
      setAutoRun(true)
      if (!dagStates.some((state) => state.status === 'running')) {
        void handleRunStep([])
      }
      return
    }
    resetRun()
    setAutoRun(true)
    await handleRunStep([], `dag-${dag.id}-${Date.now().toString(36)}`)
  }
  const handleSave = async (): Promise<void> => {
    const dag = checkDag()
    if (dag === null) {
      return
    }
    setAutoRun(false)
    setBusy(true)
    const result = await saveTemplate(dag)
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
    setGoalError(null)
    setFeedback(null)
    setFocusGoalSignal((value) => value + 1)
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
    const dag = checkDag()
    if (dag === null) {
      return
    }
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
    const dag = !autoRun || busy ? null : checkDag()
    if (dag === null) {
      return
    }
    const decision = evaluateDagAutoRun(dag.nodes, dagStates)
    if (decision.action !== 'wait') {
      const loopInput = { ...syncInput, policy: loopPolicy, states: dagStates, nodeSummaries }
      const loop = decideTriadAutoLoopAction({ ...loopInput, template: dag })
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
  const closureSummary = buildClosure({
    goal: runGoal,
    template,
    states: dagStates,
    nodeSummaries,
    nodeWorktreeIds,
    diffByWorktreeId
  })
  return {
    edit: { mode, setMode: setEditMode },
    view: { activeNodeId, setActiveNodeId, stageMode, setStageMode },
    run: {
      runGoal,
      setRunGoal: updateRunGoal,
      focusGoalSignal,
      goalError,
      busy,
      feedback,
      autoRun,
      loopPolicy,
      setLoopPolicy
    },
    flow: { loopCounts, durationsMs, reworkNodeId, setReworkNodeId, canReset: !!dagStates.length },
    auto: { stopAuto, setAutoRun, setFeedback, setLastAutoRunDispatch },
    actions: { handleRunStep, handleRunTeam, handleSave, resetRun, handleRestoreRun, handleRework },
    closureSummary
  }
}
