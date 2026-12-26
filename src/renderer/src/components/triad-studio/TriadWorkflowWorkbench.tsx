import { useEffect, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useTriadDagRunStore } from '@/store/triad-studio/triad-dag-run-store'
import { useTriadPhase2Store } from '@/store/triad-studio/triad-phase2-store'
import type { TriadDagTemplate } from '../../../../shared/triad-studio/triad-dag-contract'
import { TriadDagRunHistorySheet } from './TriadDagRunHistorySheet'
import { TriadFlowCanvas } from './TriadFlowCanvas'
import { TriadGroupQuickActions } from './TriadGroupQuickActions'
import { TriadNodeInspectorDrawer } from './TriadNodeInspectorDrawer'
import { TriadQuickStartGuide } from './TriadQuickStartGuide'
import { TriadRunClosureBanner } from './TriadRunClosureBanner'
import { TriadTopShadeDrawer } from './TriadTopShadeDrawer'
import { TriadWorkbenchToolbar } from './TriadWorkbenchToolbar'
import type { TriadProjectOption } from './triad-studio-selectors'
import { useTriadWorkflowWorkbench } from './use-triad-workflow-workbench'

export type TriadWorkflowWorkbenchProps = {
  template: TriadDagTemplate
  onChangeTemplate: (template: TriadDagTemplate) => void
  onSaveAsPlaybook?: () => void
  projectId?: string
  project?: TriadProjectOption | null
  onPromoteToDiscuss?: () => void
  onContinuationStarted?: () => void
  onActiveNodeChange?: (nodeId: string | null) => void
  onOpenCompanion?: (tab: 'artifacts' | 'source-control') => void
}

export function TriadWorkflowWorkbench(props: TriadWorkflowWorkbenchProps): React.JSX.Element {
  const { template, onChangeTemplate, onSaveAsPlaybook, projectId, onActiveNodeChange } = props
  const { project = null, onPromoteToDiscuss, onContinuationStarted, onOpenCompanion } = props
  const t = useTranslate()
  const wb = useTriadWorkflowWorkbench(props)
  const [inspectedNodeId, setInspectedNodeId] = useState<string | null>(null)
  const [historyOpen, setHistoryOpen] = useState(false)
  const pendingFlowGoal = useTriadDagRunStore((state) => state.pendingFlowGoal)
  const consumePendingFlowGoal = useTriadDagRunStore((state) => state.consumePendingFlowGoal)
  const nodeWorktreeIds = useTriadPhase2Store((state) => state.nodeWorktreeIds)
  const activeNode = template.nodes.find((node) => node.id === wb.view.activeNodeId)
  const activeWorktreeId =
    (wb.view.activeNodeId ? nodeWorktreeIds[wb.view.activeNodeId] : undefined) ??
    Object.values(nodeWorktreeIds)[0] ??
    null
  const { autoRun, setRunGoal } = wb.run
  const { stopAuto, setAutoRun, setFeedback, setLastAutoRunDispatch } = wb.auto
  useEffect(() => {
    onActiveNodeChange?.(wb.view.activeNodeId)
  }, [onActiveNodeChange, wb.view.activeNodeId])
  useEffect(() => {
    if (!pendingFlowGoal?.trim()) {
      return
    }
    setRunGoal(pendingFlowGoal)
    consumePendingFlowGoal()
    setFeedback(t('triad.discuss.promotedToFlow', 'Goal imported from Discuss.'))
  }, [consumePendingFlowGoal, pendingFlowGoal, setFeedback, setRunGoal, t])
  const changeTemplate = (next: TriadDagTemplate): void => {
    stopAuto()
    onChangeTemplate(next)
  }
  const handleSelectNode = (nodeId: string | null): void => {
    wb.view.setActiveNodeId(nodeId)
    if (nodeId !== null && nodeId.trim().length > 0 && wb.view.stageMode === 'flow') {
      wb.view.setStageMode('split')
    }
  }
  const requestRework = (id: string): void => {
    if (!(template.loopEdges ?? []).some((e) => e.fromNodeId === id || e.toNodeId === id)) {
      setFeedback(t('triad.workbench.reworkNoEdge', 'No loop edge is attached to this node.'))
      return
    }
    setInspectedNodeId(null)
    wb.flow.setReworkNodeId(id)
  }
  const toggleAutoRun = (): void => {
    setLastAutoRunDispatch(null)
    setFeedback(null)
    setAutoRun(!autoRun)
  }
  const flowCanvas = (
    <TriadFlowCanvas
      template={template}
      selectedNodeId={wb.view.activeNodeId}
      busy={wb.run.busy}
      editMode={wb.edit.mode === 'edit'}
      loopCounts={wb.flow.loopCounts}
      durationsMs={wb.flow.durationsMs}
      onChangeTemplate={changeTemplate}
      onSelectNode={handleSelectNode}
      onInspectNode={setInspectedNodeId}
      onApproveGate={(nodeId) => void wb.actions.handleRunStep([nodeId])}
      onRequestRework={requestRework}
    />
  )
  const livePane = (
    <TriadTopShadeDrawer
      template={template}
      selectedNodeId={wb.view.activeNodeId}
      expanded
      fillHeight
      onInspectNode={setInspectedNodeId}
      busy={wb.run.busy}
      onSelectNode={handleSelectNode}
      onApproveGate={(nodeId) => void wb.actions.handleRunStep([nodeId])}
      onRequestRework={requestRework}
    />
  )
  const stage =
    wb.view.stageMode === 'chat' ? (
      livePane
    ) : wb.view.stageMode === 'split' ? (
      <div className="grid min-h-0 min-w-0 flex-1 grid-cols-1 gap-3 lg:grid-cols-2">
        <div className="flex min-h-0 min-w-0 flex-col">{flowCanvas}</div>
        <div className="flex min-h-0 min-w-0 flex-col">{livePane}</div>
      </div>
    ) : (
      flowCanvas
    )
  return (
    <section className="flex h-full min-h-0 min-w-0 flex-1 flex-col gap-3" data-triad-workbench="">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 rounded-lg border border-triad-border bg-triad-surface p-3">
        {wb.flow.canReset ? null : <TriadQuickStartGuide />}
        <TriadWorkbenchToolbar
          template={template}
          onChangeTemplate={changeTemplate}
          onInspectNode={setInspectedNodeId}
          runGoal={wb.run.runGoal}
          onRunGoalChange={wb.run.setRunGoal}
          focusGoalSignal={wb.run.focusGoalSignal}
          goalError={wb.run.goalError}
          stageMode={wb.view.stageMode}
          onStageModeChange={wb.view.setStageMode}
          busy={wb.run.busy}
          onRunStep={() => void wb.actions.handleRunStep([])}
          onRunTeam={() => void wb.actions.handleRunTeam()}
          loopPolicy={wb.run.loopPolicy}
          onLoopPolicyChange={wb.run.setLoopPolicy}
          autoRun={wb.run.autoRun}
          onToggleAutoRun={toggleAutoRun}
          onSave={() => void wb.actions.handleSave()}
          onSaveAsPlaybook={onSaveAsPlaybook}
          canReset={!wb.run.busy && wb.flow.canReset}
          onReset={wb.actions.resetRun}
          onOpenHistory={() => setHistoryOpen(true)}
          reworkNodeId={wb.flow.reworkNodeId}
          onConfirmRework={(note) => {
            if (wb.flow.reworkNodeId !== null) {
              void wb.actions.handleRework(wb.flow.reworkNodeId, note)
            }
            wb.flow.setReworkNodeId(null)
          }}
          onCancelRework={() => wb.flow.setReworkNodeId(null)}
          feedback={wb.run.feedback}
          mode={wb.edit.mode}
          onModeChange={wb.edit.setMode}
        />
        <TriadGroupQuickActions
          project={project}
          activeWorktreeId={activeWorktreeId}
          activeGoal={wb.run.runGoal}
          activeAgent={activeNode?.agent ?? null}
          onPromoteToDiscuss={onPromoteToDiscuss}
          onSessionStarted={onContinuationStarted}
        />
        <TriadRunClosureBanner
          summary={wb.closureSummary}
          onReset={wb.actions.resetRun}
          onOpenCompanion={onOpenCompanion}
        />
        {stage}
        <TriadNodeInspectorDrawer
          template={template}
          nodeId={inspectedNodeId}
          busy={wb.run.busy}
          onClose={() => setInspectedNodeId(null)}
          onChangeTemplate={changeTemplate}
          onRework={requestRework}
        />
      </div>
      <TriadDagRunHistorySheet
        open={historyOpen}
        projectId={projectId}
        onOpenChange={setHistoryOpen}
        onRestoreRun={wb.actions.handleRestoreRun}
      />
    </section>
  )
}
