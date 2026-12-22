import { Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  emptyDagNodeDraft as newNodeDraft,
  type DagTemplateDraft as TemplateDraft
} from '@/store/triad-studio/triad-phase2-store'
import * as dag from '../../../../shared/triad-studio/triad-dag-contract'
import type { TriadDagNodeRuntimePayload } from '../../../../shared/triad-studio/triad-phase2-channels'
import { Act, Field } from './TriadDagNodeEditor'

const CARD = 'rounded-lg border border-triad-border triad-panel-frost bg-triad-surface/85'
const MUTED = 'text-2xs text-triad-text-3'
const H3 = 'text-xs font-medium text-triad-text-1'

export function withNewNode(current: TemplateDraft, t: Translate): TemplateDraft {
  const index = current.nodes.length
  if (index >= dag.TRIAD_DAG_MAX_NODES) {
    return current
  }
  const label = t('triad.dag.nodeHeading', 'Node {{index}}', { index: index + 1 })
  return { ...current, nodes: [...current.nodes, newNodeDraft(index, label)] }
}

export function withRunGoal(template: dag.TriadDagTemplate, goal: string): dag.TriadDagTemplate {
  const nodes = template.nodes.map((node) => {
    if (node.kind !== 'agent' || node.dependsOn.length > 0) {
      return node
    }
    const base = node.promptTemplate?.trim() ?? ''
    return { ...node, promptTemplate: base.length === 0 ? goal : `${base}\n\nTask:\n${goal}` }
  })
  return { ...template, nodes }
}

export const autoRunSignature = (states: readonly TriadDagNodeRuntimePayload[]): string =>
  states.map((s) => `${s.nodeId}:${s.status}:${s.operationId ?? ''}:${s.attemptCount}`).join('|')

export type TriadDagTemplateSettingsProps = {
  draft: TemplateDraft
  busy: boolean
  open: boolean
  onToggle: () => void
  onPatch: (patch: Partial<TemplateDraft>) => void
  onAddNode: () => void
  onSave: () => void
  onDelete: () => void
}

export function TriadDagTemplateSettings({
  draft,
  busy,
  open,
  onToggle,
  onPatch,
  onAddNode,
  onSave,
  onDelete
}: TriadDagTemplateSettingsProps): React.JSX.Element {
  const t = useTranslate()
  const fields = [
    {
      label: t('triad.dag.templateId', 'Template id'),
      value: draft.id,
      set: (value: string) => onPatch({ id: value }),
      num: false
    },
    {
      label: t('triad.dag.templateName', 'Template name'),
      value: draft.name,
      set: (value: string) => onPatch({ name: value }),
      num: false
    },
    {
      label: t('triad.dag.maxConcurrency', 'Max concurrency'),
      value: draft.maxConcurrency,
      set: (value: string) => onPatch({ maxConcurrency: value }),
      num: true
    }
  ]
  return (
    <div className={cn(CARD, 'space-y-2 p-2.5')}>
      <Button variant="ghost" size="xs" aria-expanded={open} onClick={onToggle}>
        {t('triad.dag.toggleTemplateEditor', 'Template settings')}
      </Button>
      {open ? (
        <div className="space-y-2">
          <h3 className={H3}>{t('triad.dag.editorHeading', 'Edit template')}</h3>
          <div className="grid gap-2 sm:grid-cols-3">
            {fields.map((field) => (
              <label key={field.label} className="space-y-1">
                <span className={MUTED}>{field.label}</span>
                <Field v={field.value} l={field.label} d={busy} set={field.set} num={field.num} />
              </label>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Act
              p={{
                v: 'outline',
                d: busy || draft.nodes.length >= dag.TRIAD_DAG_MAX_NODES,
                on: onAddNode
              }}
            >
              {t('triad.dag.addNode', 'Add node')}
            </Act>
            <Act p={{ d: busy, on: onSave }}>{t('triad.dag.save', 'Save template')}</Act>
            <Act p={{ v: 'outline', d: busy, on: onDelete }}>
              <Trash2 aria-hidden="true" />
              {t('triad.dag.deleteTemplate', 'Delete template')}
            </Act>
          </div>
        </div>
      ) : null}
    </div>
  )
}
