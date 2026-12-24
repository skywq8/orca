import { Plus, Trash2 } from 'lucide-react'
import { useEffect, useMemo } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useTriadPhase2Store } from '@/store/triad-studio/triad-phase2-store'
import {
  createDefaultTriadDagTemplate,
  type TriadDagTemplate
} from '../../../../shared/triad-studio/triad-dag-contract'
import { createTriadBuiltinWorkflowTemplates } from '../../../../shared/triad-studio/triad-workflow-templates'

const HEADING = 'text-xs font-semibold tracking-wide text-triad-text-1'
const SUBHEADING = 'px-2 text-2xs font-medium text-triad-text-3'

type WorkflowRowProps = {
  template: TriadDagTemplate
  active: boolean
  onSelect: (template: TriadDagTemplate) => void
  onDelete?: (templateId: string) => void
  deleteLabel?: string
}

function WorkflowRow(props: WorkflowRowProps): React.JSX.Element {
  const { template, active, onSelect, onDelete, deleteLabel } = props
  const t = useTranslate()
  return (
    <li className="flex items-center gap-1">
      <button
        type="button"
        aria-current={active ? 'true' : undefined}
        onClick={() => onSelect(template)}
        className={cn(
          'min-w-0 flex-1 rounded-md border px-2.5 py-2 text-left text-xs transition-colors',
          active
            ? 'border-triad-beam bg-triad-selected text-triad-text-1'
            : 'border-transparent text-triad-text-2 hover:bg-triad-hover'
        )}
      >
        <span className="block truncate font-medium">{template.name}</span>
        <span className="mt-0.5 block truncate text-2xs text-triad-text-3">
          {t('triad.sidebar.nodeCount', '{{count}} nodes', { count: template.nodes.length })}
        </span>
      </button>
      {onDelete === undefined ? null : (
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label={deleteLabel}
          onClick={() => onDelete(template.id)}
        >
          <Trash2 aria-hidden="true" />
        </Button>
      )}
    </li>
  )
}

export type TriadWorkflowSidebarProps = {
  template: TriadDagTemplate
  detectedAgents: readonly string[]
  onSelectTemplate: (template: TriadDagTemplate) => void
  onAddNode: () => void
  onNewTemplate: () => void
  onDeleteTemplate: (templateId: string) => void
}

export function TriadWorkflowSidebar(props: TriadWorkflowSidebarProps): React.JSX.Element {
  const { template, detectedAgents, onSelectTemplate, onAddNode, onNewTemplate, onDeleteTemplate } =
    props
  const t = useTranslate()
  const saved = useTriadPhase2Store((state) => state.templates)
  const loadTemplates = useTriadPhase2Store((state) => state.loadTemplates)

  useEffect(() => void loadTemplates(), [loadTemplates])

  const builtin = useMemo(
    () => [createDefaultTriadDagTemplate(), ...createTriadBuiltinWorkflowTemplates()],
    []
  )
  const deleteLabel = t('triad.sidebar.deleteTemplate', 'Delete saved workflow')

  return (
    <aside className="triad-panel-frost flex h-full min-h-0 flex-col border-r border-triad-panel-edge bg-triad-panel">
      <div className="flex shrink-0 items-center justify-between gap-2 px-3 pt-3 pb-2">
        <h2 className={HEADING}>{t('triad.sidebar.title', 'Workflows')}</h2>
        <span className="text-2xs tabular-nums text-triad-text-3">{saved.length}</span>
      </div>
      <div className="flex shrink-0 flex-wrap gap-1.5 px-3 pb-2">
        <Button type="button" size="xs" variant="outline" onClick={onAddNode}>
          <Plus aria-hidden="true" />
          {t('triad.sidebar.addNode', 'New node')}
        </Button>
        <Button type="button" size="xs" variant="outline" onClick={onNewTemplate}>
          {t('triad.sidebar.newFlow', 'New blank flow')}
        </Button>
      </div>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-2 pb-3 scrollbar-sleek">
        <section
          className="space-y-1"
          aria-label={t('triad.sidebar.builtin', 'Built-in workflows')}
        >
          <h3 className={SUBHEADING}>{t('triad.sidebar.builtin', 'Built-in workflows')}</h3>
          <ul className="space-y-1">
            {builtin.map((item) => (
              <WorkflowRow
                key={item.id}
                template={item}
                active={item.id === template.id}
                onSelect={onSelectTemplate}
              />
            ))}
          </ul>
        </section>
        <section className="space-y-1" aria-label={t('triad.sidebar.saved', 'Saved workflows')}>
          <h3 className={SUBHEADING}>{t('triad.sidebar.saved', 'Saved workflows')}</h3>
          {saved.length === 0 ? (
            <p className="rounded-md border border-dashed border-triad-border px-2.5 py-3 text-2xs text-triad-text-3">
              {t('triad.sidebar.savedEmpty', 'No saved workflows yet.')}
            </p>
          ) : (
            <ul className="space-y-1">
              {saved.map((item) => (
                <WorkflowRow
                  key={item.id}
                  template={item}
                  active={item.id === template.id}
                  onSelect={onSelectTemplate}
                  onDelete={onDeleteTemplate}
                  deleteLabel={deleteLabel}
                />
              ))}
            </ul>
          )}
        </section>
      </div>
      <div className="shrink-0 space-y-1.5 border-t border-triad-border px-3 py-2">
        <h3 className="text-2xs font-medium text-triad-text-3">
          {t('triad.sidebar.agents', 'Detected agents')}
        </h3>
        {detectedAgents.length === 0 ? (
          <p className="text-2xs text-triad-text-3">
            {t('triad.sidebar.noAgents', 'No agents detected yet.')}
          </p>
        ) : (
          <div className="flex max-h-24 flex-wrap gap-1 overflow-y-auto scrollbar-sleek">
            {detectedAgents.map((agent) => (
              <Badge key={agent} variant="compactOutline">
                {agent}
              </Badge>
            ))}
          </div>
        )}
      </div>
    </aside>
  )
}
