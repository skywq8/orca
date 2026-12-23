import { useEffect, useEffectEvent, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  toDagTemplate as toTemplate,
  toDagTemplateDraft as toDraft,
  useTriadPhase2Store,
  type DagNodeDraft as NodeDraft,
  type DagTemplateDraft as TemplateDraft
} from '@/store/triad-studio/triad-phase2-store'
import * as dag from '../../../../shared/triad-studio/triad-dag-contract'
import {
  autoRunSignature,
  TriadDagTemplateSettings,
  withNewNode,
  withRunGoal
} from './TriadDagTemplateSettings'
import { TriadDagTemplatePicker, TriadDagWaveBoard } from './TriadDagWaveBoard'
import { Act } from './TriadDagNodeEditor'
import type { EditorOps } from './TriadDagNodeEditor'
import { computeDagWaves, evaluateDagAutoRun } from './triad-dag-waves'

const CARD = 'rounded-lg border border-triad-border triad-panel-frost bg-triad-surface/85'
const ALERT = 'rounded-md border border-triad-border p-2.5 text-2xs break-words text-triad-text-2'
const ERR = cn(ALERT, 'border-triad-ember/60 bg-triad-surface/95 text-triad-danger')
const WARN = cn(ALERT, 'border-triad-ember/60 bg-triad-surface/95')
const MUTED = 'text-2xs text-triad-text-3'
const FEEDBACK = 'text-2xs break-words text-triad-text-2'

export function TriadDagView(): React.JSX.Element {
  const t = useTranslate()
  const goalLabel = t('triad.dag.runGoal', 'Task goal for this DAG run')
  const pausedHint = t('triad.dag.pausedHint', 'The run is paused until a gate is approved.')
  const templates = useTriadPhase2Store((s) => s.templates)
  const dagWarnings = useTriadPhase2Store((s) => s.dagWarnings)
  const dagStates = useTriadPhase2Store((s) => s.dagStates)
  const dagPaused = useTriadPhase2Store((s) => s.dagPaused)
  const error = useTriadPhase2Store((s) => s.error)
  const loadTemplates = useTriadPhase2Store((s) => s.loadTemplates)
  const saveTemplate = useTriadPhase2Store((s) => s.saveTemplate)
  const deleteTemplate = useTriadPhase2Store((s) => s.deleteTemplate)
  const runDagStep = useTriadPhase2Store((s) => s.runDagStep)
  const resetDagStates = useTriadPhase2Store((s) => s.resetDagStates)
  const nodeWorktreeIds = useTriadPhase2Store((s) => s.nodeWorktreeIds)
  const markManualNodeCompleted = useTriadPhase2Store((s) => s.markManualNodeCompleted)
  const [draft, setDraft] = useState<TemplateDraft | null>(null)
  const [runId, setRunId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<string | null>(null)
  const [runGoal, setRunGoal] = useState('')
  const [editingIndex, setEditingIndex] = useState<number | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [autoRun, setAutoRun] = useState(false)
  const [lastAutoRunDispatch, setLastAutoRunDispatch] = useState<string | null>(null)

  useEffect(() => void loadTemplates(), [loadTemplates])

  const modifyDraft = (fn: (d: TemplateDraft) => TemplateDraft): void => {
    setLastAutoRunDispatch(null)
    setAutoRun(false)
    setDraft((d) => (d === null ? d : fn(d)))
  }
  const patchDraft = (patch: Partial<TemplateDraft>): void =>
    modifyDraft((d) => ({ ...d, ...patch }))
  const patchNode = (index: number, patch: Partial<NodeDraft>): void =>
    modifyDraft((d) => ({
      ...d,
      nodes: d.nodes.map((node, pos) => (pos === index ? { ...node, ...patch } : node))
    }))
  const addNode = (): void => modifyDraft((d) => withNewNode(d, t))
  const removeNode = (index: number): void =>
    modifyDraft((d) => ({ ...d, nodes: d.nodes.filter((_, pos) => pos !== index) }))

  const beginDraft = (template: dag.TriadDagTemplate): void => {
    setLastAutoRunDispatch(null)
    setDraft(toDraft(template))
    setRunId(null)
    setFeedback(null)
    setAutoRun(false)
    setSettingsOpen(false)
    setEditingIndex(null)
    resetDagStates()
  }
  const loadDefault = (): void => beginDraft(dag.createDefaultTriadDagTemplate())

  const fail = (result: { code?: string; message?: string }): void => {
    setFeedback(`${result.code ?? 'error'}: ${result.message ?? ''}`)
  }

  const handleSave = async (): Promise<void> => {
    if (draft === null || busy) {
      return
    }
    const checked = dag.validateTriadDagTemplate(toTemplate(draft))
    if (!checked.ok) {
      return fail(checked)
    }
    setAutoRun(false)
    setLastAutoRunDispatch(null)
    setBusy(true)
    const result = await saveTemplate(checked.value.template)
    setBusy(false)
    if (result.ok) {
      setDraft(toDraft(result.value))
      setEditingIndex(null)
      setFeedback(t('triad.dag.saved', 'DAG template saved.'))
      return
    }
    fail(result)
  }

  const handleDeleteTemplate = async (templateId: string): Promise<void> => {
    if (busy) {
      return
    }
    setAutoRun(false)
    setLastAutoRunDispatch(null)
    setBusy(true)
    const result = await deleteTemplate(templateId)
    setBusy(false)
    if (result.ok && draft?.id === templateId) {
      setDraft(null)
      setRunId(null)
      setEditingIndex(null)
      resetDagStates()
    }
    if (!result.ok) {
      fail(result)
    }
  }

  const handleRunStep = async (approvedGateIds: string[]): Promise<void> => {
    if (draft === null || busy) {
      return
    }
    const checked = dag.validateTriadDagTemplate(toTemplate(draft))
    if (!checked.ok) {
      return fail(checked)
    }
    const goal = runGoal.trim()
    const template =
      goal.length === 0 ? checked.value.template : withRunGoal(checked.value.template, goal)
    const nextRunId = runId ?? `dag-${template.id}-${Date.now().toString(36)}`
    setBusy(true)
    setFeedback(null)
    const result = await runDagStep({
      template,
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

  const stateById = new Map(dagStates.map((state) => [state.nodeId, state]))
  const handleMarkCompleted = async (nodeId: string): Promise<void> => {
    if (runId === null || busy) {
      return
    }
    setBusy(true)
    const result = await markManualNodeCompleted({
      runId,
      nodeId,
      worktreeId: nodeWorktreeIds[nodeId],
      operationId: stateById.get(nodeId)?.operationId
    })
    setBusy(false)
    if (!result.ok) {
      fail(result)
    }
  }
  const ops: EditorOps = {
    d: busy,
    patch: patchNode,
    remove: (index) => {
      removeNode(index)
      setEditingIndex(null)
    }
  }
  const draftTemplate = draft === null ? null : toTemplate(draft)
  const waves = draftTemplate === null ? [] : computeDagWaves(draftTemplate.nodes)
  const doneCount =
    draftTemplate === null ? 0 : evaluateDagAutoRun(draftTemplate.nodes, dagStates).completedCount
  const editNode = editingIndex === null ? undefined : draft?.nodes[editingIndex]

  const resetRun = (): void => {
    setLastAutoRunDispatch(null)
    setAutoRun(false)
    setRunId(null)
    resetDagStates()
    setFeedback(null)
  }
  const toggleAutoRun = (): void => {
    if (draft === null) {
      return
    }
    if (autoRun) {
      setAutoRun(false)
      return
    }
    setLastAutoRunDispatch(null)
    setFeedback(null)
    setAutoRun(true)
  }

  const advanceAutoRun = useEffectEvent(() => {
    if (!autoRun || busy || draft === null) {
      return
    }
    const checked = dag.validateTriadDagTemplate(toTemplate(draft))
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
      setFeedback(pausedHint)
    } else if (decision.action === 'paused_failed') {
      setFeedback(t('triad.dag.autoRunStopped', 'Auto-run stopped: a node failed or is blocked.'))
    } else {
      setFeedback(t('triad.dag.autoRunDone', 'All DAG waves completed.'))
    }
  })

  useEffect(() => void advanceAutoRun(), [autoRun, busy, draft, dagStates])

  return (
    <section className="min-w-0 space-y-3" data-triad-dag-view="">
      <header className={cn(CARD, 'space-y-2.5 p-3')}>
        <div className="flex flex-wrap items-center gap-1.5">
          <Act p={{ v: 'outline', s: 'xs', d: busy, on: loadDefault }}>
            {t('triad.dag.loadDefault', 'Load default template')}
          </Act>
          <span className="ml-auto">
            <Badge variant="compactOutline">
              {t('triad.dag.progress', '{{done}}/{{total}} done', {
                done: doneCount,
                total: draft?.nodes.length ?? 0
              })}
            </Badge>
          </span>
        </div>
        <p className={FEEDBACK}>{t('triad.dag.hint', 'Up to 12 nodes; concurrency 1–3.')}</p>
        <TriadDagTemplatePicker
          templates={templates}
          activeTemplateId={draft?.id}
          busy={busy}
          onPick={beginDraft}
        />
        <label className="block space-y-1">
          <span className={MUTED}>{goalLabel}</span>
          <Textarea
            rows={2}
            value={runGoal}
            disabled={busy}
            placeholder={goalLabel}
            onChange={(event) => setRunGoal(event.target.value)}
          />
        </label>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            size="sm"
            data-triad-dag-autorun=""
            disabled={draft === null}
            onClick={toggleAutoRun}
          >
            {autoRun ? t('triad.dag.pauseAutoRun', 'Pause') : t('triad.dag.autoRun', 'Auto-run')}
          </Button>
          <Act p={{ v: 'outline', d: busy || draft === null, on: () => void handleRunStep([]) }}>
            {t('triad.dag.runStep', 'Run step')}
          </Act>
          <Act p={{ v: 'ghost', d: busy || dagStates.length === 0, on: resetRun }}>
            {t('triad.dag.resetRun', 'Reset run')}
          </Act>
        </div>
        {feedback ? <p className={FEEDBACK}>{feedback}</p> : null}
        {dagPaused ? <p className={MUTED}>{pausedHint}</p> : null}
      </header>
      {error ? <p className={ERR}>{error}</p> : null}
      {dagWarnings.length > 0 ? <p className={WARN}>{dagWarnings.join(' · ')}</p> : null}
      {draft === null ? (
        <p className="rounded-lg border border-dashed border-triad-border triad-panel-frost bg-triad-surface/85 p-5 text-center text-xs text-triad-text-2">
          {t('triad.dag.empty', 'Pick a saved template or load the default to edit its nodes.')}
        </p>
      ) : (
        <>
          <TriadDagWaveBoard
            nodes={draft.nodes}
            waves={waves}
            busy={busy}
            editingIndex={editingIndex}
            editNode={editNode}
            ops={ops}
            onEditNode={setEditingIndex}
            onCloseEditor={() => setEditingIndex(null)}
            onApprove={(nodeId) => void handleRunStep([nodeId])}
            onMarkCompleted={(nodeId) => void handleMarkCompleted(nodeId)}
            onSave={() => void handleSave()}
          />
          <TriadDagTemplateSettings
            draft={draft}
            busy={busy}
            open={settingsOpen}
            onToggle={() => setSettingsOpen((open) => !open)}
            onPatch={patchDraft}
            onAddNode={addNode}
            onSave={() => void handleSave()}
            onDelete={() => void handleDeleteTemplate(draft.id)}
          />
        </>
      )}{' '}
    </section>
  )
}
