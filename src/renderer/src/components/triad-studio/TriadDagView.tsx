import { Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import type { Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  emptyDagNodeDraft as newNodeDraft,
  toDagTemplate as toTemplate,
  toDagTemplateDraft as toDraft,
  useTriadPhase2Store,
  type DagNodeDraft as NodeDraft,
  type DagTemplateDraft as TemplateDraft
} from '@/store/triad-studio/triad-phase2-store'
import * as dag from '../../../../shared/triad-studio/triad-dag-contract'
import type { TriadDagNodeRuntimePayload } from '../../../../shared/triad-studio/triad-phase2-channels'
import type { TriadStageStatus } from '../../../../shared/triad-studio/triad-types'

const CARD = 'rounded-lg border border-triad-border triad-panel-frost bg-triad-surface/85'
const ALERT = 'rounded-md border border-triad-border p-2.5 text-2xs break-words text-triad-text-2'
const ERR = cn(ALERT, 'border-triad-ember/60 bg-triad-surface/95 text-triad-danger')
const WARN = cn(ALERT, 'border-triad-ember/60 bg-triad-surface/95')
const FIELD_ROW = 'grid gap-2 sm:grid-cols-2'
const CHECK_ROW = 'flex items-center gap-1.5 text-2xs text-triad-text-2'
const MUTED = 'text-2xs text-triad-text-3'
const H3 = 'text-xs font-medium text-triad-text-1'
const TEXT_2 = 'text-2xs text-triad-text-2'
const FEEDBACK = 'text-2xs break-words text-triad-text-2'
const DANGER_TEXT = 'text-2xs break-words text-triad-danger'
const STATE_ROW = 'space-y-1.5 rounded-md border triad-panel-frost bg-triad-surface/90 p-2.5'
const EMPTY = cn(CARD, 'border-dashed p-5 text-center text-xs text-triad-text-2')
const BORDER_TONE: Record<TriadStageStatus, string> = {
  pending: 'border-triad-border',
  running: 'border-triad-beam',
  awaiting_gate: 'border-triad-beam',
  completed: 'border-triad-signal',
  failed: 'border-triad-ember',
  cancelled: 'border-triad-border'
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

function withNewNode(current: TemplateDraft, t: Translate): TemplateDraft {
  const index = current.nodes.length
  if (index >= dag.TRIAD_DAG_MAX_NODES) {
    return current
  }
  const label = t('triad.dag.nodeHeading', 'Node {{index}}', { index: index + 1 })
  return { ...current, nodes: [...current.nodes, newNodeDraft(index, label)] }
}

type FieldProps = { v: string; l: string; d: boolean; set: (v: string) => void; num?: boolean }

function Field({ v, l, d, set, num }: FieldProps): React.JSX.Element {
  return (
    <Input
      value={v}
      disabled={d}
      aria-label={l}
      placeholder={l}
      inputMode={num ? 'numeric' : undefined}
      onChange={(event) => set(event.target.value)}
    />
  )
}

type ActOptions = {
  on: () => void
  d?: boolean
  v?: 'default' | 'outline' | 'ghost'
  s?: 'xs' | 'sm' | 'icon-xs'
  a?: string
}

type ActProps = { p: ActOptions; children?: React.ReactNode }

function Act({ p, children }: ActProps): React.JSX.Element {
  const { on, d, v, s, a } = p
  return (
    <Button size={s ?? 'sm'} variant={v ?? 'default'} disabled={d} aria-label={a} onClick={on}>
      {children}
    </Button>
  )
}

type CheckRowProps = {
  id: string
  l: string
  c: boolean
  d: boolean
  set: (v: boolean) => void
}

function CheckRow({ id, l, c, d, set }: CheckRowProps): React.JSX.Element {
  return (
    <label htmlFor={id} className={CHECK_ROW}>
      <Checkbox id={id} checked={c} disabled={d} onCheckedChange={(c) => set(c === true)} />
      {l}
    </label>
  )
}

type EditorOps = {
  d: boolean
  patch: (i: number, p: Partial<NodeDraft>) => void
  remove: (i: number) => void
}
type NodeEditorProps = { node: NodeDraft; index: number; ops: EditorOps }

function NodeEditor({ node, index, ops }: NodeEditorProps): React.JSX.Element {
  const t = useTranslate()
  const key = node.rowKey
  const agent = node.kind === 'agent'
  const retry = node.maxRetries === '1'
  const patch = (p: Partial<NodeDraft>): void => ops.patch(index, p)
  const remove = (): void => ops.remove(index)
  const setRetry = (c: boolean): void => patch({ maxRetries: c ? '1' : '0' })
  const setGate = (c: boolean): void => patch({ gateBefore: c })
  const setKind = (c: boolean): void => patch({ kind: c ? 'gate' : 'agent' })
  const L = {
    id: t('triad.dag.nodeId', 'Node id'),
    label: t('triad.dag.nodeLabel', 'Label'),
    agent: t('triad.dag.nodeAgent', 'Agent'),
    deps: t('triad.dag.nodeDependsOn', 'Depends on (comma separated)'),
    heading: t('triad.dag.nodeHeading', 'Node {{index}}', { index: index + 1 }),
    remove: t('triad.dag.removeNode', 'Remove node'),
    retry: t('triad.dag.retryOnce', 'Retry once'),
    gateBefore: t('triad.dag.gateBefore', 'Wait for approval before running this node'),
    gateNode: t('triad.dag.kindGate', 'Gate node')
  }
  return (
    <li className="space-y-2 rounded-md border border-triad-border bg-triad-panel-field p-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-2xs font-medium text-triad-text-2">{L.heading}</span>
        <Act p={{ s: 'icon-xs', v: 'ghost', a: L.remove, d: ops.d, on: remove }}>
          <Trash2 aria-hidden="true" />
        </Act>
      </div>
      <div className={FIELD_ROW}>
        <Field v={node.id} l={L.id} d={ops.d} set={(v) => patch({ id: v })} />
        <Field v={node.label} l={L.label} d={ops.d} set={(v) => patch({ label: v })} />
      </div>
      <div className={FIELD_ROW}>
        <Field v={node.agent} l={L.agent} d={ops.d} set={(v) => patch({ agent: v })} />
        <Field v={node.dependsOn} l={L.deps} d={ops.d} set={(v) => patch({ dependsOn: v })} />
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <CheckRow id={`dag-kind-${key}`} l={L.gateNode} c={!agent} d={ops.d} set={setKind} />
        {agent ? (
          <CheckRow id={`dag-retry-${key}`} l={L.retry} c={retry} d={ops.d} set={setRetry} />
        ) : null}
        {agent ? (
          <CheckRow
            id={`dag-gate-${key}`}
            l={L.gateBefore}
            c={node.gateBefore}
            d={ops.d}
            set={setGate}
          />
        ) : null}
      </div>
    </li>
  )
}

type StateRowProps = {
  nodeId: string
  state: TriadDagNodeRuntimePayload | undefined
  busy: boolean
  onApprove: () => void
}

function StateRow({ nodeId, state, busy, onApprove }: StateRowProps): React.JSX.Element {
  const t = useTranslate()
  const status: TriadStageStatus = state?.status ?? 'pending'
  const approve = t('triad.pipeline.approve', 'Approve gate')
  const delivery = state?.deliveryStatus
  return (
    <li className={cn(STATE_ROW, BORDER_TONE[status])}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-mono text-xs break-all text-triad-text-1">{nodeId}</span>
        <div className="flex items-center gap-1.5">
          {delivery ? <Badge variant="compactOutline">{delivery}</Badge> : null}
          <span className={TEXT_2}>{statusLabel(t, status)}</span>
        </div>
      </div>
      {state?.reason ? <p className={DANGER_TEXT}>{state.reason}</p> : null}
      {status === 'awaiting_gate' ? <Act p={{ d: busy, on: onApprove }}>{approve}</Act> : null}
    </li>
  )
}

export function TriadDagView(): React.JSX.Element {
  const t = useTranslate()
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
  const [draft, setDraft] = useState<TemplateDraft | null>(null)
  const [runId, setRunId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<string | null>(null)

  useEffect(() => {
    void loadTemplates()
  }, [loadTemplates])

  const modifyDraft = (fn: (d: TemplateDraft) => TemplateDraft): void => {
    setDraft((current) => (current === null ? current : fn(current)))
  }

  const patchDraft = (patch: Partial<TemplateDraft>): void => {
    modifyDraft((current) => ({ ...current, ...patch }))
  }

  const patchNode = (index: number, patch: Partial<NodeDraft>): void => {
    modifyDraft((current) => ({
      ...current,
      nodes: current.nodes.map((node, pos) => (pos === index ? { ...node, ...patch } : node))
    }))
  }

  const addNode = (): void => {
    modifyDraft((current) => withNewNode(current, t))
  }

  const removeNode = (index: number): void => {
    modifyDraft((c) => ({ ...c, nodes: c.nodes.filter((_, pos) => pos !== index) }))
  }

  const beginDraft = (template: dag.TriadDagTemplate): void => {
    setDraft(toDraft(template))
    setRunId(null)
    setFeedback(null)
    resetDagStates()
  }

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
    setBusy(true)
    const result = await saveTemplate(checked.value.template)
    setBusy(false)
    if (result.ok) {
      setDraft(toDraft(result.value))
      setFeedback(t('triad.dag.saved', 'DAG template saved.'))
      return
    }
    fail(result)
  }

  const handleDeleteTemplate = async (templateId: string): Promise<void> => {
    if (busy) {
      return
    }
    setBusy(true)
    const result = await deleteTemplate(templateId)
    setBusy(false)
    if (result.ok && draft?.id === templateId) {
      setDraft(null)
      setRunId(null)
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
    const template = checked.value.template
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
      fail(result)
    } else if (result.stalled) {
      setFeedback(t('triad.dag.stalled', 'Some pending nodes are blocked.'))
    } else if (result.paused) {
      setFeedback(t('triad.dag.paused', 'Run is waiting for approval.'))
    }
  }

  const stateById = new Map(dagStates.map((state) => [state.nodeId, state]))
  const draftNodes = draft?.nodes ?? []
  const ops: EditorOps = { d: busy, patch: patchNode, remove: removeNode }
  const atLimit = draftNodes.length >= dag.TRIAD_DAG_MAX_NODES
  const delLabel = t('triad.dag.deleteTemplate', 'Delete template')
  const loadDefaultLabel = t('triad.dag.loadDefault', 'Load default template')
  const pausedHint = t('triad.dag.pausedHint', 'The run is paused until a gate is approved.')
  const templateIdLabel = t('triad.dag.templateId', 'Template id')
  const templateNameLabel = t('triad.dag.templateName', 'Template name')
  const maxConcLabel = t('triad.dag.maxConcurrency', 'Max concurrency')
  const hint = t('triad.dag.hint', 'Up to 12 nodes; concurrency 1–3.')
  const emptyLabel = t(
    'triad.dag.empty',
    'Pick a saved template or load the default to edit its nodes.'
  )
  const addNodeLabel = t('triad.dag.addNode', 'Add node')
  const saveLabel = t('triad.dag.save', 'Save template')
  const runStepLabel = t('triad.dag.runStep', 'Run step')
  const resetRunLabel = t('triad.dag.resetRun', 'Reset run')
  const noStates = dagStates.length === 0
  const runStep = (): void => void handleRunStep([])
  const loadDefault = (): void => beginDraft(dag.createDefaultTriadDagTemplate())
  const resetRun = (): void => {
    setRunId(null)
    resetDagStates()
    setFeedback(null)
  }
  const setId = (v: string): void => patchDraft({ id: v })
  const setName = (v: string): void => patchDraft({ name: v })
  const setMaxConc = (v: string): void => patchDraft({ maxConcurrency: v })

  return (
    <section className="space-y-3" data-triad-dag-view="">
      <header className={cn(CARD, 'space-y-1 p-3')}>
        <p className={TEXT_2}>{hint}</p>
      </header>
      {error ? <p className={ERR}>{error}</p> : null}
      {dagWarnings.length > 0 ? <p className={WARN}>{dagWarnings.join(' · ')}</p> : null}
      <div className="flex flex-wrap items-center gap-1.5">
        <Act p={{ v: 'outline', s: 'xs', d: busy, on: loadDefault }}>{loadDefaultLabel}</Act>
      </div>
      {templates.length > 0 ? (
        <div className={cn(CARD, 'space-y-1.5 p-2.5')}>
          <h3 className={H3}>{t('triad.dag.templatesHeading', 'Saved templates')}</h3>
          <ul className="space-y-1.5">
            {templates.map((template) => {
              const pick = (): void => beginDraft(template)
              const remove = (): void => void handleDeleteTemplate(template.id)
              return (
                <li key={template.id} className="flex items-center gap-1.5">
                  <Act p={{ s: 'xs', d: busy, on: pick }}>{template.name}</Act>
                  <Act p={{ s: 'icon-xs', v: 'ghost', a: delLabel, d: busy, on: remove }}>
                    <Trash2 aria-hidden="true" />
                  </Act>
                </li>
              )
            })}
          </ul>
        </div>
      ) : null}
      {draft === null ? (
        <p className={EMPTY}>{emptyLabel}</p>
      ) : (
        <div className={cn(CARD, 'space-y-3 p-3')}>
          <h3 className={H3}>{t('triad.dag.editorHeading', 'Edit template')}</h3>
          <div className="grid gap-2 sm:grid-cols-3">
            <Field v={draft.id} l={templateIdLabel} d={busy} set={setId} />
            <Field v={draft.name} l={templateNameLabel} d={busy} set={setName} />
            <Field v={draft.maxConcurrency} l={maxConcLabel} d={busy} set={setMaxConc} num />
          </div>
          <ul className="space-y-2">
            {draft.nodes.map((node, index) => (
              <NodeEditor key={node.rowKey} node={node} index={index} ops={ops} />
            ))}
          </ul>
          <Act p={{ v: 'outline', d: busy || atLimit, on: addNode }}>{addNodeLabel}</Act>
          <div className="flex flex-wrap items-center gap-1.5">
            <Act p={{ d: busy, on: () => void handleSave() }}>{saveLabel}</Act>
            <Act p={{ v: 'outline', d: busy, on: runStep }}>{runStepLabel}</Act>
            <Act p={{ v: 'ghost', d: busy || noStates, on: resetRun }}>{resetRunLabel}</Act>
          </div>
          {feedback ? <p className={FEEDBACK}>{feedback}</p> : null}
          {dagPaused ? <p className={MUTED}>{pausedHint}</p> : null}
          <div className="space-y-1.5">
            <h3 className={H3}>{t('triad.dag.runHeading', 'Node states')}</h3>
            <ul className="space-y-1.5">
              {draftNodes.map((node) => (
                <StateRow
                  key={`state-${node.id}`}
                  nodeId={node.id.trim()}
                  state={stateById.get(node.id.trim())}
                  busy={busy}
                  onApprove={() => void handleRunStep([node.id.trim()])}
                />
              ))}
            </ul>
          </div>
        </div>
      )}
    </section>
  )
}
