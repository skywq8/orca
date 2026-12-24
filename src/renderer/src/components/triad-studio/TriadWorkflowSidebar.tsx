import { Plus, Upload } from 'lucide-react'
import { useEffect, useMemo } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useTriadPhase2Store } from '@/store/triad-studio/triad-phase2-store'
import { useTriadPlaybookMetaStore } from '@/store/triad-studio/triad-playbook-meta-store'
import {
  createDefaultTriadDagTemplate,
  type TriadDagTemplate
} from '../../../../shared/triad-studio/triad-dag-contract'
import type { TriadPlaybookMeta } from '../../../../shared/triad-studio/triad-playbook-meta'
import { createTriadBuiltinWorkflowTemplates } from '../../../../shared/triad-studio/triad-workflow-templates'
import { TriadPlaybookCard } from './TriadPlaybookCard'

const HEADING = 'text-xs font-semibold tracking-wide text-triad-text-1'
const SUBHEADING = 'px-2 text-2xs font-medium text-triad-text-3'
const EMPTY =
  'rounded-md border border-dashed border-triad-border px-2.5 py-3 text-2xs text-triad-text-3'

export type TriadWorkflowSidebarProps = {
  template: TriadDagTemplate
  detectedAgents: readonly string[]
  onSelectTemplate: (template: TriadDagTemplate) => void
  onAddNode: () => void
  onNewTemplate: () => void
  onDuplicateTemplate: (template: TriadDagTemplate) => void
  onEditPlaybook: (template: TriadDagTemplate, meta?: TriadPlaybookMeta) => void
  onExportPlaybook: (template: TriadDagTemplate, meta?: TriadPlaybookMeta) => void
  onImportPlaybook: () => void
  onSetDefaultPlaybook: (templateId: string) => void
  onDeleteTemplate: (templateId: string) => void
}

export function TriadWorkflowSidebar(props: TriadWorkflowSidebarProps): React.JSX.Element {
  const { template, detectedAgents, onSelectTemplate, onAddNode, onNewTemplate } = props
  const { onDuplicateTemplate, onEditPlaybook, onExportPlaybook } = props
  const { onImportPlaybook, onSetDefaultPlaybook, onDeleteTemplate } = props
  const t = useTranslate()
  const saved = useTriadPhase2Store((state) => state.templates)
  const loadTemplates = useTriadPhase2Store((state) => state.loadTemplates)
  const metaMap = useTriadPlaybookMetaStore((state) => state.metaMap)
  const loadMeta = useTriadPlaybookMetaStore((state) => state.loadPlaybookMeta)

  useEffect(() => {
    void loadTemplates()
    void loadMeta()
  }, [loadTemplates, loadMeta])

  const builtin = useMemo(
    () => [createDefaultTriadDagTemplate(), ...createTriadBuiltinWorkflowTemplates()],
    []
  )
  const savedLabel = t('triad.sidebar.saved', 'Saved playbooks')
  const builtinLabel = t('triad.sidebar.builtin', 'Built-in workflows')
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
        <Button type="button" size="xs" variant="outline" onClick={onImportPlaybook}>
          <Upload aria-hidden="true" />
          {t('triad.sidebar.importJson', 'Import JSON')}
        </Button>
      </div>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-2 pb-3 scrollbar-sleek">
        <section className="space-y-1" aria-label={savedLabel}>
          <h3 className={SUBHEADING}>{savedLabel}</h3>
          {saved.length === 0 ? (
            <p className={EMPTY}>{t('triad.sidebar.savedEmpty', 'No saved playbooks yet.')}</p>
          ) : (
            <ul className="space-y-1.5">
              {saved.map((item) => (
                <li key={item.id}>
                  <TriadPlaybookCard
                    template={item}
                    meta={metaMap[item.id]}
                    active={item.id === template.id}
                    onSelect={onSelectTemplate}
                    onDuplicate={onDuplicateTemplate}
                    onEditPlaybook={onEditPlaybook}
                    onExport={onExportPlaybook}
                    onSetDefault={onSetDefaultPlaybook}
                    onDelete={onDeleteTemplate}
                  />
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="space-y-1" aria-label={builtinLabel}>
          <h3 className={SUBHEADING}>{builtinLabel}</h3>
          <ul className="space-y-1.5">
            {builtin.map((item) => (
              <li key={item.id}>
                <TriadPlaybookCard
                  template={item}
                  active={item.id === template.id}
                  onSelect={onSelectTemplate}
                  onDuplicate={onDuplicateTemplate}
                  onExport={onExportPlaybook}
                />
              </li>
            ))}
          </ul>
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
