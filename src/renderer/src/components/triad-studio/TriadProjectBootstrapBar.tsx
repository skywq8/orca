import { ChevronDown, Plus, Sparkles, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import type { TriadDagTemplate } from '../../../../shared/triad-studio/triad-dag-contract'

export type TriadProjectBootstrapBarProps = {
  projectLabel: string
  playbooks: readonly TriadDagTemplate[]
  busy?: boolean | undefined
  error?: string | null | undefined
  onApplyAndBind: (templateId: string) => void
  onNewTeam: () => void
  onDismiss: () => void
}

export function TriadProjectBootstrapBar(props: TriadProjectBootstrapBarProps): React.JSX.Element {
  const { projectLabel, playbooks, busy, error, onApplyAndBind, onNewTeam, onDismiss } = props
  const t = useTranslate()
  const barLabel = t('triad.bootstrap.barAria', 'Project playbook setup')
  const unboundLabel = t('triad.bootstrap.unbound', '{{project}} has no dedicated playbook yet.', {
    project: projectLabel
  })
  const applyLabel = t('triad.bootstrap.applyAndBind', 'Apply & bind playbook')
  const newTeamLabel = t('triad.bootstrap.newTeam', 'New dedicated team')
  const dismissLabel = t('triad.bootstrap.dismiss', 'Dismiss')
  const disabled = busy === true
  return (
    <div
      role="region"
      aria-label={barLabel}
      className="flex min-w-0 shrink-0 items-center gap-2 border-b border-triad-border bg-triad-surface/90 px-3 py-1.5"
    >
      <Sparkles aria-hidden="true" className="size-3.5 shrink-0 text-triad-beam" />
      <span className="min-w-0 flex-1 truncate text-xs text-triad-text-1">{unboundLabel}</span>
      {error ? (
        <span
          role="alert"
          className="hidden max-w-60 truncate text-2xs text-triad-danger sm:inline"
        >
          {error}
        </span>
      ) : null}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={disabled || playbooks.length === 0}
            title={applyLabel}
          >
            {applyLabel}
            <ChevronDown aria-hidden="true" className="size-3 opacity-70" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" sideOffset={4} className="w-60">
          <div className="max-h-64 overflow-y-auto scrollbar-sleek">
            {playbooks.map((template) => (
              <DropdownMenuItem key={template.id} onSelect={() => onApplyAndBind(template.id)}>
                <span className="min-w-0 truncate">{template.name}</span>
              </DropdownMenuItem>
            ))}
          </div>
        </DropdownMenuContent>
      </DropdownMenu>
      <Button type="button" variant="ghost" size="xs" disabled={disabled} onClick={onNewTeam}>
        <Plus aria-hidden="true" />
        <span className="hidden md:inline">{newTeamLabel}</span>
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        disabled={disabled}
        aria-label={dismissLabel}
        title={dismissLabel}
        onClick={onDismiss}
      >
        <X aria-hidden="true" />
      </Button>
    </div>
  )
}
