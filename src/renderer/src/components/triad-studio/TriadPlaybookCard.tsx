import { Copy, Download, Pencil, Star, Trash2 } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { TriadDagTemplate } from '../../../../shared/triad-studio/triad-dag-contract'
import {
  summarizeTriadPlaybook,
  type TriadPlaybookMeta
} from '../../../../shared/triad-studio/triad-playbook-meta'

const CARD = 'rounded-md border px-2.5 py-2 transition-colors'

export type TriadPlaybookCardProps = {
  template: TriadDagTemplate
  meta?: TriadPlaybookMeta | undefined
  active: boolean
  onSelect: (template: TriadDagTemplate) => void
  onDuplicate: (template: TriadDagTemplate) => void
  onExport: (template: TriadDagTemplate, meta?: TriadPlaybookMeta) => void
  onSetDefault?: ((templateId: string) => void) | undefined
  onEditPlaybook?: ((template: TriadDagTemplate, meta?: TriadPlaybookMeta) => void) | undefined
  onDelete?: ((templateId: string) => void) | undefined
}

export function TriadPlaybookCard(props: TriadPlaybookCardProps): React.JSX.Element {
  const { template, meta, active, onSelect, onDuplicate, onExport } = props
  const { onSetDefault, onEditPlaybook, onDelete } = props
  const t = useTranslate()
  const summary = summarizeTriadPlaybook(template)
  const nodeCount = t('triad.sidebar.nodeCount', '{{count}} nodes', { count: summary.nodeCount })
  const loopCount = t('triad.playbook.loopCount', '{{count}} loops', {
    count: summary.loopEdgeCount
  })
  const roles = summary.roleSummaries.filter(
    (item) => item.role.length > 0 || item.agent.length > 0
  )
  const moreRoles = roles.length - 3
  const isDefault = meta?.isDefault === true
  const defaultBadge = t('triad.playbook.defaultBadge', 'Default')
  const setDefaultLabel = t('triad.playbook.setDefault', 'Set default')
  const editLabel = t('triad.playbook.editMeta', 'Edit details')
  const duplicateLabel = t('triad.playbook.duplicate', 'Duplicate')
  const exportLabel = t('triad.playbook.exportJson', 'Export JSON')
  const deleteLabel = t('triad.playbook.delete', 'Delete')
  const action = (
    name: string,
    Icon: typeof Star,
    onClick: () => void,
    disabled = false
  ): React.JSX.Element => (
    <Button
      type="button"
      size="icon-xs"
      variant="ghost"
      aria-label={name}
      title={name}
      disabled={disabled}
      onClick={onClick}
    >
      <Icon aria-hidden="true" />
    </Button>
  )
  return (
    <article
      className={cn(
        CARD,
        active ? 'border-triad-beam bg-triad-selected' : 'border-triad-border bg-triad-panel-field'
      )}
    >
      <button
        type="button"
        aria-current={active ? 'true' : undefined}
        onClick={() => onSelect(template)}
        className="block w-full min-w-0 text-left"
      >
        <div className="flex items-center gap-1.5">
          <span className="min-w-0 flex-1 truncate text-xs font-medium text-triad-text-1">
            {template.name}
          </span>
          {isDefault ? (
            <Badge variant="compactOutline">
              <Star aria-hidden="true" />
              {defaultBadge}
            </Badge>
          ) : null}
        </div>
        {meta?.description ? (
          <p className="mt-0.5 truncate text-2xs text-triad-text-2">{meta.description}</p>
        ) : null}
        {meta?.tags && meta.tags.length > 0 ? (
          <div className="mt-1 flex flex-wrap gap-1">
            {meta.tags.map((tag) => (
              <Badge key={tag} variant="compactSubtle">
                {tag}
              </Badge>
            ))}
          </div>
        ) : null}
        <div className="mt-1 flex flex-wrap gap-1">
          <Badge variant="compactMuted">{nodeCount}</Badge>
          <Badge variant="compactMuted">{loopCount}</Badge>
        </div>
        {roles.length > 0 ? (
          <div className="mt-1 flex flex-wrap gap-1">
            {roles.slice(0, 3).map((item) => (
              <Badge key={item.nodeId} variant="compactSubtle">
                {item.agent.length > 0 ? `${item.role} → ${item.agent}` : item.role}
              </Badge>
            ))}
            {moreRoles > 0 ? <Badge variant="compactSubtle">{`+${moreRoles}`}</Badge> : null}
          </div>
        ) : null}
      </button>
      <div className="mt-1.5 flex items-center gap-0.5">
        {onSetDefault === undefined
          ? null
          : action(setDefaultLabel, Star, () => onSetDefault(template.id), isDefault)}
        {onEditPlaybook === undefined
          ? null
          : action(editLabel, Pencil, () => onEditPlaybook(template, meta))}
        {action(duplicateLabel, Copy, () => onDuplicate(template))}
        {action(exportLabel, Download, () => onExport(template, meta))}
        {onDelete === undefined ? null : action(deleteLabel, Trash2, () => onDelete(template.id))}
      </div>
    </article>
  )
}
