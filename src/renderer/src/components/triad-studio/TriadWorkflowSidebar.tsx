import { ChevronDown, ChevronRight, PanelLeftClose, Plus, Upload } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { useTriadPhase2Store } from '@/store/triad-studio/triad-phase2-store'
import { useTriadPlaybookMetaStore } from '@/store/triad-studio/triad-playbook-meta-store'
import {
  createDefaultTriadDagTemplate,
  type TriadDagTemplate
} from '../../../../shared/triad-studio/triad-dag-contract'
import type { TriadPlaybookMeta } from '../../../../shared/triad-studio/triad-playbook-meta'
import type { TriadRoleMap } from '../../../../shared/triad-studio/triad-types'
import { createTriadBuiltinWorkflowTemplates } from '../../../../shared/triad-studio/triad-workflow-templates'
import { TriadPlaybookCard } from './TriadPlaybookCard'

const HEADING = 'text-xs font-semibold tracking-wide text-triad-text-1'
const SUBHEADING = 'px-2 text-2xs font-medium text-triad-text-3'
const BUILTIN_TOGGLE = 'flex w-full items-center gap-1 px-2 text-2xs font-medium text-triad-text-3'
const EMPTY =
  'rounded-md border border-dashed border-triad-border px-2.5 py-3 text-2xs text-triad-text-3'

const matchesQuery = (
  item: TriadDagTemplate,
  meta: TriadPlaybookMeta | undefined,
  needle: string
): boolean =>
  needle.length === 0 ||
  [item.name, meta?.description ?? '', ...(meta?.tags ?? [])]
    .join(' ')
    .toLowerCase()
    .includes(needle)

export type TriadWorkflowSidebarProps = {
  template: TriadDagTemplate
  detectedAgents: readonly string[]
  roles?: TriadRoleMap | undefined
  onCollapseSidebar?: (() => void) | undefined
  onSelectTemplate: (template: TriadDagTemplate) => void
  onNewTemplate: () => void
  onDuplicateTemplate: (template: TriadDagTemplate) => void
  onEditPlaybook: (template: TriadDagTemplate, meta?: TriadPlaybookMeta) => void
  onExportPlaybook: (template: TriadDagTemplate, meta?: TriadPlaybookMeta) => void
  onImportPlaybook: () => void
  onSetDefaultPlaybook: (templateId: string) => void
  onDeleteTemplate: (templateId: string) => void
  currentProjectId?: string | undefined
  boundProjectId?: string | undefined
  onBindToProject?: ((templateId: string, projectId: string) => void) | undefined
  onUnbindFromProject?: ((templateId: string, projectId: string) => void) | undefined
}

export function TriadWorkflowSidebar(props: TriadWorkflowSidebarProps): React.JSX.Element {
  const { template, detectedAgents, roles, onCollapseSidebar } = props
  const { onSelectTemplate, onNewTemplate, onDuplicateTemplate, onEditPlaybook } = props
  const { onExportPlaybook, onImportPlaybook, onSetDefaultPlaybook, onDeleteTemplate } = props
  const { currentProjectId, boundProjectId, onBindToProject, onUnbindFromProject } = props
  const t = useTranslate()
  const [query, setQuery] = useState('')
  const [builtinOverride, setBuiltinOverride] = useState<boolean | null>(null)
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
  const needle = query.trim().toLowerCase()
  const savedMatches = saved.filter((item) => matchesQuery(item, metaMap[item.id], needle))
  const builtinMatches = builtin.filter((item) => matchesQuery(item, undefined, needle))
  const builtinOpen = !(builtinOverride ?? saved.length > 0) || needle.length > 0
  const savedLabel = t('triad.sidebar.saved', 'Saved playbooks')
  const builtinLabel = t('triad.sidebar.builtin', 'Built-in workflows')
  const searchLabel = t('triad.sidebar.searchPlaceholder', 'Search workflows')
  const newFlowLabel = t('triad.sidebar.newFlow', 'New blank flow')
  const importLabel = t('triad.sidebar.importJson', 'Import JSON')
  const collapseLabel = t('triad.sidebar.collapse', 'Collapse sidebar')
  const savedEmpty = t('triad.sidebar.savedEmpty', 'No saved playbooks yet.')
  const agentsText =
    detectedAgents.length === 0
      ? t('triad.sidebar.noAgents', 'No agents detected yet.')
      : detectedAgents.join(' · ')
  const builtinToggleTitle = builtinOpen
    ? t('triad.sidebar.collapseBuiltin', 'Collapse built-in workflows')
    : t('triad.sidebar.expandBuiltin', 'Expand built-in workflows')
  const headerActions: { label: string; Icon: typeof Plus; run: () => void }[] = [
    { label: newFlowLabel, Icon: Plus, run: onNewTemplate },
    { label: importLabel, Icon: Upload, run: onImportPlaybook }
  ]
  if (onCollapseSidebar !== undefined) {
    headerActions.push({ label: collapseLabel, Icon: PanelLeftClose, run: onCollapseSidebar })
  }
  const renderCard = (item: TriadDagTemplate, savedCard: boolean): React.JSX.Element => (
    <li key={item.id}>
      <TriadPlaybookCard
        template={item}
        meta={savedCard ? metaMap[item.id] : undefined}
        roles={roles}
        active={item.id === template.id}
        onSelect={onSelectTemplate}
        onDuplicate={onDuplicateTemplate}
        onEditPlaybook={savedCard ? onEditPlaybook : undefined}
        onExport={onExportPlaybook}
        onSetDefault={savedCard ? onSetDefaultPlaybook : undefined}
        onDelete={savedCard ? onDeleteTemplate : undefined}
        currentProjectId={currentProjectId}
        boundProjectId={boundProjectId}
        onBindToProject={onBindToProject}
        onUnbindFromProject={onUnbindFromProject}
      />
    </li>
  )
  return (
    <aside className="triad-panel-frost flex h-full min-h-0 flex-col border-r border-triad-panel-edge bg-triad-panel">
      <div className="flex shrink-0 items-center gap-1.5 px-3 pt-3 pb-2">
        <h2 className={HEADING}>{t('triad.sidebar.title', 'Workflows')}</h2>
        <span className="text-2xs tabular-nums text-triad-text-3">{saved.length}</span>
        <div className="ml-auto flex items-center gap-0.5">
          {headerActions.map(({ label, Icon, run }) => (
            <Button
              key={label}
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label={label}
              onClick={run}
            >
              <Icon aria-hidden="true" />
            </Button>
          ))}
        </div>
      </div>
      <div className="shrink-0 px-3 pb-2">
        <Input
          density="compact"
          value={query}
          aria-label={searchLabel}
          placeholder={searchLabel}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-2 pb-3 scrollbar-sleek">
        {needle.length > 0 && savedMatches.length === 0 && builtinMatches.length === 0 ? (
          <p className={EMPTY}>{t('triad.sidebar.noMatch', 'No matching workflows.')}</p>
        ) : (
          <>
            <section className="space-y-1" aria-label={savedLabel}>
              <h3 className={SUBHEADING}>{savedLabel}</h3>
              {savedMatches.length === 0 ? (
                needle.length === 0 ? (
                  <p className={EMPTY}>{savedEmpty}</p>
                ) : null
              ) : (
                <ul className="space-y-1.5">
                  {savedMatches.map((item) => renderCard(item, true))}
                </ul>
              )}
            </section>
            <section className="space-y-1" aria-label={builtinLabel}>
              <button
                type="button"
                aria-expanded={builtinOpen}
                title={builtinToggleTitle}
                disabled={needle.length > 0}
                onClick={needle.length === 0 ? () => setBuiltinOverride(builtinOpen) : undefined}
                className={BUILTIN_TOGGLE}
              >
                {builtinOpen ? (
                  <ChevronDown aria-hidden="true" className="size-3 shrink-0" />
                ) : (
                  <ChevronRight aria-hidden="true" className="size-3 shrink-0" />
                )}
                {builtinLabel}
                <span className="ml-auto tabular-nums">{builtinMatches.length}</span>
              </button>
              {builtinOpen ? (
                <ul className="space-y-1.5">
                  {builtinMatches.map((item) => renderCard(item, false))}
                </ul>
              ) : null}
            </section>
          </>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1.5 border-t border-triad-border px-3 py-2">
        <span className="shrink-0 text-2xs font-medium text-triad-text-3">
          {t('triad.sidebar.agents', 'Detected agents')}
        </span>
        <span className="min-w-0 flex-1 truncate text-right text-2xs text-triad-text-2">
          {agentsText}
        </span>
      </div>
    </aside>
  )
}
