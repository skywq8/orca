import { Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import * as SelectUI from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import type { DagNodeDraft as NodeDraft } from '@/store/triad-studio/triad-phase2-store'
import * as dag from '../../../../shared/triad-studio/triad-dag-contract'

const FIELD_ROW = 'grid gap-2 sm:grid-cols-2'
const CHECK_ROW = 'flex items-center gap-1.5 text-2xs text-triad-text-2'

type FieldProps = { v: string; l: string; d: boolean; set: (v: string) => void; num?: boolean }

export function Field({ v, l, d, set, num }: FieldProps): React.JSX.Element {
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

export function Act({ p, children }: ActProps): React.JSX.Element {
  const { on, d, v, s, a } = p
  return (
    <Button size={s ?? 'sm'} variant={v ?? 'default'} disabled={d} aria-label={a} onClick={on}>
      {children}
    </Button>
  )
}

type CheckRowProps = { id: string; l: string; c: boolean; d: boolean; set: (v: boolean) => void }

function CheckRow({ id, l, c, d, set }: CheckRowProps): React.JSX.Element {
  return (
    <label htmlFor={id} className={CHECK_ROW}>
      <Checkbox id={id} checked={c} disabled={d} onCheckedChange={(c) => set(c === true)} />
      {l}
    </label>
  )
}

export type EditorOps = {
  d: boolean
  patch: (i: number, p: Partial<NodeDraft>) => void
  remove: (i: number) => void
}
type NodeEditorProps = { node: NodeDraft; index: number; ops: EditorOps }

export function TriadDagNodeEditor({ node, index, ops }: NodeEditorProps): React.JSX.Element {
  const t = useTranslate()
  const key = node.rowKey
  const agent = node.kind === 'agent'
  const retry = node.maxRetries === '1'
  const patch = (p: Partial<NodeDraft>): void => ops.patch(index, p)
  const remove = (): void => ops.remove(index)
  const setRetry = (c: boolean): void => patch({ maxRetries: c ? '1' : '0' })
  const setGate = (c: boolean): void => patch({ gateBefore: c })
  const setKind = (c: boolean): void => patch({ kind: c ? 'gate' : 'agent' })
  const setPolicy = (value: string): void => {
    if (dag.isTriadWorktreePolicy(value)) {
      patch({ worktreePolicy: value })
    }
  }
  const L = {
    id: t('triad.dag.nodeId', 'Node id'),
    label: t('triad.dag.nodeLabel', 'Label'),
    agent: t('triad.dag.nodeAgent', 'Agent'),
    deps: t('triad.dag.nodeDependsOn', 'Depends on (comma separated)'),
    heading: t('triad.dag.nodeHeading', 'Node {{index}}', { index: index + 1 }),
    remove: t('triad.dag.removeNode', 'Remove node'),
    retry: t('triad.dag.retryOnce', 'Retry once'),
    gateBefore: t('triad.dag.gateBefore', 'Wait for approval before running this node'),
    gateNode: t('triad.dag.kindGate', 'Gate node'),
    policy: t('triad.arena.worktree', 'Worktree'),
    prompt: t('triad.dag.nodePrompt', 'Prompt / role instructions')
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
      {agent ? (
        <>
          <SelectUI.Select value={node.worktreePolicy} disabled={ops.d} onValueChange={setPolicy}>
            <SelectUI.SelectTrigger size="sm" aria-label={L.policy}>
              <SelectUI.SelectValue placeholder={L.policy} />
            </SelectUI.SelectTrigger>
            <SelectUI.SelectContent>
              {(['isolated', 'shared'] as const).map((policy) => (
                <SelectUI.SelectItem key={policy} value={policy}>
                  {policy}
                </SelectUI.SelectItem>
              ))}
            </SelectUI.SelectContent>
          </SelectUI.Select>
          <Textarea
            rows={2}
            value={node.promptTemplate}
            disabled={ops.d}
            aria-label={L.prompt}
            placeholder={L.prompt}
            onChange={(event) => patch({ promptTemplate: event.target.value })}
          />
        </>
      ) : null}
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
