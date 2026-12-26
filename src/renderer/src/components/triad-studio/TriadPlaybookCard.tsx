import { Copy, Download, MoreHorizontal, Pencil, Pin, Star, Trash2, Unlink } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { TriadDagTemplate } from '../../../../shared/triad-studio/triad-dag-contract'
import {
  summarizeTriadPlaybook,
  type TriadPlaybookMeta,
  type TriadPlaybookSummary
} from '../../../../shared/triad-studio/triad-playbook-meta'
import type { TriadRole, TriadRoleMap } from '../../../../shared/triad-studio/triad-types'

const CARD = 'group rounded-md border px-2.5 py-2 transition-colors'
const REVEAL =
  'shrink-0 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-within:opacity-100 has-[[data-state=open]]:opacity-100'

const isTriadRole = (value: string): value is TriadRole =>
  value === 'coordinator' || value === 'executor' || value === 'advisor'

function resolveAgent(agent: string, roles: TriadRoleMap | undefined): string {
  if (roles === undefined || !isTriadRole(agent)) {
    return agent
  }
  const mapped = roles[agent].agent.trim()
  return mapped.length > 0 ? mapped : agent
}

function roleFlowText(
  summaries: TriadPlaybookSummary['roleSummaries'],
  roles: TriadRoleMap | undefined
): string {
  const segments = summaries
    .filter((item) => item.role.length > 0 || item.agent.length > 0)
    .map((item) =>
      item.agent.length > 0 ? `${item.role}(${resolveAgent(item.agent, roles)})` : item.role
    )
  const shown = segments.slice(0, 3)
  const flow = shown.join(' → ')
  const extra = segments.length - shown.length
  return extra > 0 ? `${flow} +${extra}` : flow
}

export type TriadPlaybookCardProps = {
  template: TriadDagTemplate
  meta?: TriadPlaybookMeta | undefined
  roles?: TriadRoleMap | undefined
  active: boolean
  onSelect: (template: TriadDagTemplate) => void
  onDuplicate: (template: TriadDagTemplate) => void
  onExport: (template: TriadDagTemplate, meta?: TriadPlaybookMeta) => void
  onSetDefault?: ((templateId: string) => void) | undefined
  onEditPlaybook?: ((template: TriadDagTemplate, meta?: TriadPlaybookMeta) => void) | undefined
  onDelete?: ((templateId: string) => void) | undefined
  currentProjectId?: string | undefined
  boundProjectId?: string | undefined
  onBindToProject?: ((templateId: string, projectId: string) => void) | undefined
  onUnbindFromProject?: ((templateId: string, projectId: string) => void) | undefined
}

export function TriadPlaybookCard(props: TriadPlaybookCardProps): React.JSX.Element {
  const { template, meta, roles, active, onSelect, onDuplicate, onExport } = props
  const { onSetDefault, onEditPlaybook, onDelete } = props
  const { currentProjectId, boundProjectId, onBindToProject, onUnbindFromProject } = props
  const t = useTranslate()
  const summary = summarizeTriadPlaybook(template)
  const counts = [
    t('triad.sidebar.nodeCount', '{{count}} nodes', { count: summary.nodeCount }),
    t('triad.playbook.loopCount', '{{count}} loops', { count: summary.loopEdgeCount })
  ].join(' · ')
  const tags = (meta?.tags ?? []).slice(0, 2).map((tag) => `#${tag}`)
  const metaLine = tags.length > 0 ? `${counts} · ${tags.join(' ')}` : counts
  const flow = active ? roleFlowText(summary.roleSummaries, roles) : ''
  const isDefault = meta?.isDefault === true
  const isBound = currentProjectId !== undefined && boundProjectId === template.id
  const defaultLabel = t('triad.playbook.defaultBadge', 'Default')
  const moreLabel = t('triad.playbook.more', 'More actions')
  const setDefaultLabel = t('triad.playbook.setDefault', 'Set default')
  const editLabel = t('triad.playbook.editMeta', 'Edit details')
  const duplicateLabel = t('triad.playbook.duplicate', 'Duplicate')
  const exportLabel = t('triad.playbook.exportJson', 'Export JSON')
  const deleteLabel = t('triad.playbook.delete', 'Delete')
  const boundLabel = t('triad.playbook.currentProjectBadge', 'Current project')
  const bindLabel = t('triad.playbook.bindToProject', 'Set as current project playbook')
  const unbindLabel = t('triad.playbook.unbindFromProject', 'Unbind from project')
  return (
    <article
      className={cn(
        CARD,
        active ? 'border-triad-beam bg-triad-selected' : 'border-triad-border bg-triad-panel-field'
      )}
    >
      <div className="flex items-start gap-1">
        <button
          type="button"
          aria-current={active ? 'true' : undefined}
          title={meta?.description}
          onClick={() => onSelect(template)}
          className="block min-w-0 flex-1 text-left"
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="min-w-0 truncate text-xs font-medium text-triad-text-1">
              {template.name}
            </span>
            {isDefault ? (
              <span title={defaultLabel} className="flex shrink-0 items-center">
                <Star aria-hidden="true" className="size-3 fill-triad-beam text-triad-beam" />
              </span>
            ) : null}
            {isBound ? (
              <Badge variant="compactOutline" className="shrink-0">
                {boundLabel}
              </Badge>
            ) : null}
          </span>
          <span className="mt-0.5 block truncate text-2xs text-triad-text-2">{metaLine}</span>
          {flow.length > 0 ? (
            <span className="mt-1 block truncate text-2xs text-triad-text-3">{flow}</span>
          ) : null}
        </button>
        <span className={cn(REVEAL, active && 'opacity-100')}>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={moreLabel}
                title={moreLabel}
                onClick={(event) => event.stopPropagation()}
              >
                <MoreHorizontal aria-hidden="true" className="size-3.5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" sideOffset={4}>
              {onSetDefault === undefined ? null : (
                <DropdownMenuItem disabled={isDefault} onSelect={() => onSetDefault(template.id)}>
                  <Star aria-hidden="true" className="size-3.5" />
                  {setDefaultLabel}
                </DropdownMenuItem>
              )}
              {onEditPlaybook === undefined ? null : (
                <DropdownMenuItem onSelect={() => onEditPlaybook(template, meta)}>
                  <Pencil aria-hidden="true" className="size-3.5" />
                  {editLabel}
                </DropdownMenuItem>
              )}
              <DropdownMenuItem onSelect={() => onDuplicate(template)}>
                <Copy aria-hidden="true" className="size-3.5" />
                {duplicateLabel}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => onExport(template, meta)}>
                <Download aria-hidden="true" className="size-3.5" />
                {exportLabel}
              </DropdownMenuItem>
              {currentProjectId !== undefined && onBindToProject !== undefined ? (
                <DropdownMenuItem
                  disabled={isBound}
                  onSelect={() => onBindToProject(template.id, currentProjectId)}
                >
                  <Pin aria-hidden="true" className="size-3.5" />
                  {bindLabel}
                </DropdownMenuItem>
              ) : null}
              {currentProjectId !== undefined && isBound && onUnbindFromProject !== undefined ? (
                <DropdownMenuItem
                  onSelect={() => onUnbindFromProject(template.id, currentProjectId)}
                >
                  <Unlink aria-hidden="true" className="size-3.5" />
                  {unbindLabel}
                </DropdownMenuItem>
              ) : null}
              {onDelete === undefined ? null : (
                <DropdownMenuItem variant="destructive" onSelect={() => onDelete(template.id)}>
                  <Trash2 aria-hidden="true" className="size-3.5" />
                  {deleteLabel}
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </span>
      </div>
    </article>
  )
}
