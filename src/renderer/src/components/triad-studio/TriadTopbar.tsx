import { PanelLeft, Settings2, SlidersHorizontal } from 'lucide-react'
import { hasCustomTitleBar } from '@/app-shell/chrome/app-window-chrome'
import type { AddRepoDialogEntryRequest } from '@/components/sidebar/project-admission/dialog/add-repo-dialog-types'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { TriadLanguageSelect } from './TriadLanguageSelect'
import { TriadModeSwitch } from './TriadModeSwitch'
import { TriadProjectMenuActions } from './TriadProjectMenuActions'
import { TriadQuotaRibbon } from './TriadQuotaRibbon'
import type { TriadProjectOption } from './triad-studio-selectors'

export type TriadTopbarProps = {
  projects: readonly TriadProjectOption[]
  selectedProject: TriadProjectOption | null
  sidebarOpen?: boolean | undefined
  onSelectProject: (projectId: string) => void
  configOpen: boolean
  onToggleConfig: () => void
  onOpenRunSidebar: () => void
  onToggleSidebar?: (() => void) | undefined
  onOpenAddProjectRequest?: ((request: AddRepoDialogEntryRequest) => void) | undefined
  onNewTriadDiscuss?: (() => void) | undefined
  onNewOrcaChat?: (() => void) | undefined
  overviewMenu?: React.ReactNode
}

export function TriadTopbar({
  projects,
  selectedProject,
  sidebarOpen,
  onSelectProject,
  configOpen,
  onToggleConfig,
  onOpenRunSidebar,
  onToggleSidebar,
  onOpenAddProjectRequest,
  onNewTriadDiscuss,
  onNewOrcaChat,
  overviewMenu
}: TriadTopbarProps): React.JSX.Element {
  const t = useTranslate()
  const projectActions =
    onOpenAddProjectRequest !== undefined &&
    onNewTriadDiscuss !== undefined &&
    onNewOrcaChat !== undefined ? (
      <TriadProjectMenuActions
        onOpenAddProjectRequest={onOpenAddProjectRequest}
        onNewTriadDiscuss={onNewTriadDiscuss}
        onNewOrcaChat={onNewOrcaChat}
      />
    ) : null
  const sidebarLabel =
    onToggleSidebar === undefined
      ? t('triad.topbar.openRuns', 'Open Triad runs')
      : sidebarOpen === true
        ? t('triad.sidebar.collapse', 'Collapse sidebar')
        : t('triad.sidebar.expand', 'Expand sidebar')
  const handleSidebar = onToggleSidebar ?? onOpenRunSidebar
  return (
    <header className="right-sidebar-header-drag relative z-10 flex h-(--app-header-height) min-h-(--app-header-height) shrink-0 items-center gap-2 border-b border-triad-border bg-triad-surface/85 px-3">
      <div className="flex min-w-0 items-center gap-2 pl-[var(--mac-traffic-lights-width,0px)]">
        <div className="window-controls-leading-spacer" />
        <div className="right-sidebar-header-no-drag">
          <Button
            type="button"
            variant="ghost"
            size="icon-toolbar"
            onClick={handleSidebar}
            aria-label={sidebarLabel}
            aria-expanded={sidebarOpen ?? true}
            title={sidebarLabel}
          >
            <PanelLeft aria-hidden="true" />
          </Button>
        </div>
        <span className="truncate text-xs font-semibold tracking-wide text-triad-text-1">
          {t('triad.topbar.title', 'Triad Studio')}
        </span>
      </div>

      <div className="right-sidebar-header-no-drag flex min-w-0 flex-1 items-center justify-center gap-1.5">
        <Select value={selectedProject?.id ?? ''} onValueChange={onSelectProject}>
          <SelectTrigger size="sm" aria-label={t('triad.topbar.projectAria', 'Triad project')}>
            <SelectValue placeholder={t('triad.topbar.selectProject', 'Select project')} />
          </SelectTrigger>
          <SelectContent position="popper" align="start">
            {projects.map((project) => (
              <SelectItem key={project.id} value={project.id}>
                <span className="truncate">{project.label}</span>
                <Badge variant="compactOutline" className="ml-1.5">
                  {project.workspaceKind === 'folder'
                    ? t('triad.topbar.kindFolder', 'Folder')
                    : t('triad.topbar.kindGit', 'Git')}
                </Badge>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {projectActions}
      </div>

      <div className="right-sidebar-header-no-drag ml-auto flex shrink-0 items-center gap-2">
        <TriadQuotaRibbon className="hidden md:flex" />
        {overviewMenu}
        <Button
          type="button"
          variant="ghost"
          size="icon-toolbar"
          onClick={onToggleConfig}
          aria-pressed={configOpen}
          aria-label={t('triad.topbar.toggleConfig', 'Toggle Triad configuration')}
        >
          {configOpen ? <SlidersHorizontal aria-hidden="true" /> : <Settings2 aria-hidden="true" />}
        </Button>
        <TriadLanguageSelect />
        <TriadModeSwitch />
        {hasCustomTitleBar ? <div className="window-controls-titlebar-spacer" /> : null}
      </div>
    </header>
  )
}
