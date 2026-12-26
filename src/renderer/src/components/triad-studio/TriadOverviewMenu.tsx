import {
  ChevronDown,
  ClipboardList,
  FileText,
  FolderTree,
  GitPullRequest,
  LayoutGrid,
  ListChecks,
  RadioTower,
  SquareTerminal,
  Users
} from 'lucide-react'
import type { ReactNode } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { useTriadDagRunStore } from '@/store/triad-studio/triad-dag-run-store'
import { useTriadPhase2Store } from '@/store/triad-studio/triad-phase2-store'
import type { TriadDagTemplate } from '../../../../shared/triad-studio/triad-dag-contract'
import { buildTriadCompanionCounts, type TriadCompanionTab } from './triad-companion-model'
import { buildTriadRunClosureSummary } from './triad-run-closure'

export type TriadOverviewMenuProps = {
  template: TriadDagTemplate
  onSelectTab: (tab: TriadCompanionTab) => void
}

type OverviewAction = {
  id: string
  label: string
  icon: ReactNode
  count: number | undefined
  onSelect: () => void
}

export function TriadOverviewMenu({
  template,
  onSelectTab
}: TriadOverviewMenuProps): React.JSX.Element {
  const t = useTranslate()
  const nodeSummaries = useTriadPhase2Store((state) => state.nodeSummaries)
  const nodeWorktreeIds = useTriadPhase2Store((state) => state.nodeWorktreeIds)
  const nodeSessionIds = useTriadPhase2Store((state) => state.nodeSessionIds)
  const liveDeltas = useTriadPhase2Store((state) => state.liveDeltas)
  const dagStates = useTriadPhase2Store((state) => state.dagStates)
  const diffByWorktreeId = useTriadDagRunStore((state) => state.diffByWorktreeId)
  const closure = buildTriadRunClosureSummary({
    template,
    states: dagStates,
    nodeSummaries,
    nodeWorktreeIds,
    diffByWorktreeId
  })
  const counts = buildTriadCompanionCounts({
    template,
    states: dagStates,
    nodeSummaries,
    nodeSessionIds,
    liveDeltas,
    closure
  })
  const title = t('triad.overview.title', 'Overview')
  const action = (id: string, text: string, icon: ReactNode, run: () => void, count?: number) => ({
    id,
    label: text,
    icon,
    count,
    onSelect: run
  })
  const nativeActions: OverviewAction[] = [
    action(
      'source-control',
      t('triad.overview.review', 'Review'),
      <GitPullRequest aria-hidden="true" />,
      () => onSelectTab('source-control')
    ),
    action('explorer', t('triad.overview.files', 'Files'), <FolderTree aria-hidden="true" />, () =>
      onSelectTab('explorer')
    ),
    action(
      'terminal',
      t('triad.overview.terminal', 'Terminal'),
      <SquareTerminal aria-hidden="true" />,
      () => appStoreActions.openFloatingWorkspaceForWindow()
    ),
    action('checks', t('triad.overview.checks', 'Checks'), <ListChecks aria-hidden="true" />, () =>
      onSelectTab('checks')
    ),
    action('ports', t('triad.overview.ports', 'Ports'), <RadioTower aria-hidden="true" />, () =>
      onSelectTab('ports')
    )
  ]
  const triadActions: OverviewAction[] = [
    action(
      'sub-agents',
      t('triad.overview.subAgents', 'Sub-agents'),
      <Users aria-hidden="true" />,
      () => onSelectTab('sub-agents'),
      counts.subAgents
    ),
    action(
      'artifacts',
      t('triad.overview.artifacts', 'Artifacts'),
      <FileText aria-hidden="true" />,
      () => onSelectTab('artifacts'),
      counts.artifacts
    ),
    action(
      'tasks',
      t('triad.overview.tasks', 'Task output'),
      <ClipboardList aria-hidden="true" />,
      () => onSelectTab('tasks'),
      counts.tasks
    )
  ]
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="xs"
          data-triad-overview-trigger=""
          aria-label={title}
        >
          <LayoutGrid aria-hidden="true" />
          <span className="hidden lg:inline">{title}</span>
          <ChevronDown aria-hidden="true" className="size-3 opacity-70" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" sideOffset={6} className="w-60">
        {nativeActions.map((action) => (
          <DropdownMenuItem key={action.id} onSelect={action.onSelect}>
            {action.icon}
            <span className="flex-1 truncate">{action.label}</span>
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        {triadActions.map((action) => (
          <DropdownMenuItem key={action.id} onSelect={action.onSelect}>
            {action.icon}
            <span className="flex-1 truncate">{action.label}</span>
            <Badge variant="compactOutline">{action.count ?? 0}</Badge>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
