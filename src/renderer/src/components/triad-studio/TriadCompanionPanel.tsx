import { useEffect, useRef } from 'react'
import { X } from 'lucide-react'
import { RightSidebarPanelContent } from '@/components/right-sidebar/right-sidebar-panel-content'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTriadPhase2Store } from '@/store/triad-studio/triad-phase2-store'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { TriadDagTemplate } from '../../../../shared/triad-studio/triad-dag-contract'
import type { ActiveRightSidebarTab } from '../../../../shared/ui-chrome/ui-chrome-types'
import {
  isOrcaNativeCompanionTab,
  resolveTriadCompanionWorkspaceKey,
  type TriadCompanionTab
} from './triad-companion-model'
import { TriadCompanionTriadPanels, type TriadCompanionTriadTab } from './TriadCompanionTriadPanels'
import type { TriadProjectOption } from './triad-studio-selectors'

export type TriadCompanionPanelProps = {
  tab: TriadCompanionTab
  project: TriadProjectOption | null
  activeNodeId: string | null
  template: TriadDagTemplate
  onClose: () => void
  className?: string
}

type RightSidebarSnapshot = {
  rightSidebarOpen: boolean
  rightSidebarTab: ActiveRightSidebarTab
  activeWorktreeId: string | null
  activeWorkspaceExecutionHostId: ExecutionHostId | null
}

const noop = (): void => {}
const PANEL_CLASS =
  'flex min-h-0 w-[380px] max-w-[44vw] shrink-0 flex-col overflow-hidden border-l border-triad-border bg-triad-surface text-triad-text-1'
const EMPTY_CLASS =
  'flex min-h-0 flex-1 items-center justify-center p-4 text-center text-xs text-triad-text-3'

function tabTitle(t: Translate, tab: TriadCompanionTab): string {
  switch (tab) {
    case 'source-control':
      return t('triad.overview.review', 'Review')
    case 'explorer':
      return t('triad.overview.files', 'Files')
    case 'checks':
      return t('triad.overview.checks', 'Checks')
    case 'ports':
      return t('triad.overview.ports', 'Ports')
    case 'sub-agents':
      return t('triad.overview.subAgents', 'Sub-agents')
    case 'artifacts':
      return t('triad.overview.artifacts', 'Artifacts')
    case 'tasks':
      return t('triad.overview.tasks', 'Task output')
  }
}

export function TriadCompanionPanel({
  tab,
  project,
  activeNodeId,
  template,
  onClose,
  className
}: TriadCompanionPanelProps): React.JSX.Element {
  const t = useTranslate()
  const nodeWorktreeIds = useTriadPhase2Store((state) => state.nodeWorktreeIds)
  const activeNodeWorktreeId = activeNodeId === null ? undefined : nodeWorktreeIds[activeNodeId]
  const firstRepoWorktreeId = useAppStoreKey('worktreesByRepo', (byRepo) =>
    project?.workspaceKind === 'git' ? (byRepo[project.id]?.[0]?.id ?? null) : null
  )
  const workspace = resolveTriadCompanionWorkspaceKey({
    projectKind: project?.workspaceKind ?? null,
    projectId: project?.id ?? null,
    activeNodeWorktreeId,
    firstRepoWorktreeId
  })
  const workspaceKey = workspace?.workspaceKey ?? null
  const folderWorkspaceId = workspace?.kind === 'folder' ? workspace.folderWorkspaceId : null
  const worktreeId = workspace?.kind === 'worktree' ? workspace.worktreeId : null
  const nativeTab = isOrcaNativeCompanionTab(tab) ? tab : null
  const triadTab: TriadCompanionTriadTab | null = isOrcaNativeCompanionTab(tab) ? null : tab
  const snapshotRef = useRef<RightSidebarSnapshot | null>(null)
  useEffect(() => {
    const state = useAppStore.getState()
    snapshotRef.current = {
      rightSidebarOpen: state.rightSidebarOpen,
      rightSidebarTab: state.rightSidebarTab,
      activeWorktreeId: state.activeWorktreeId,
      activeWorkspaceExecutionHostId: state.activeWorkspaceExecutionHostId
    }
    return () => {
      const snapshot = snapshotRef.current
      if (snapshot === null) {
        return
      }
      appStoreActions.setRightSidebarOpen(snapshot.rightSidebarOpen)
      appStoreActions.setRightSidebarTab(snapshot.rightSidebarTab)
      const current = useAppStore.getState()
      if (
        current.activeWorktreeId === snapshot.activeWorktreeId &&
        current.activeWorkspaceExecutionHostId === snapshot.activeWorkspaceExecutionHostId
      ) {
        return
      }
      if (snapshot.activeWorktreeId === null) {
        appStoreActions.setActiveWorktree(null)
        return
      }
      appStoreActions.setActiveWorktree(
        snapshot.activeWorktreeId,
        snapshot.activeWorkspaceExecutionHostId ?? undefined,
        { skipActivationSpawn: true }
      )
    }
  }, [])
  useEffect(() => {
    if (folderWorkspaceId !== null) {
      appStoreActions.setActiveFolderWorkspace(folderWorkspaceId)
      return
    }
    if (worktreeId !== null) {
      appStoreActions.setActiveWorktree(worktreeId, undefined, { skipActivationSpawn: true })
    }
  }, [folderWorkspaceId, worktreeId])
  useEffect(() => {
    if (nativeTab === null || workspaceKey === null) {
      return
    }
    appStoreActions.setRightSidebarOpen(true)
    appStoreActions.setRightSidebarTab(nativeTab)
  }, [nativeTab, workspaceKey])
  const title = tabTitle(t, tab)
  const closeLabel = t('triad.overview.closePanel', 'Close panel')
  return (
    <aside
      data-triad-companion-panel=""
      data-triad-companion-tab={tab}
      className={cn(PANEL_CLASS, className)}
    >
      <header className="flex shrink-0 items-center gap-2 border-b border-triad-border px-3 py-2">
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-triad-text-1">
          {title}
        </span>
        <Badge variant="compactOutline" className="max-w-[160px] min-w-0 shrink overflow-hidden">
          <span className="truncate" title={workspaceKey ?? undefined}>
            {project?.label ?? workspaceKey ?? t('triad.overview.workspaceLabel', 'Workspace')}
          </span>
        </Badge>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={closeLabel}
          title={closeLabel}
          onClick={onClose}
        >
          <X aria-hidden="true" />
        </Button>
      </header>
      {nativeTab !== null ? (
        workspaceKey === null ? (
          <div data-triad-companion-empty="" className={EMPTY_CLASS}>
            {t('triad.overview.noWorkspace', 'No workspace for the current project.')}
          </div>
        ) : (
          <RightSidebarPanelContent
            effectiveTab={nativeTab}
            tabTitle={title}
            rightSidebarOpen
            focusVaultSearch={false}
            onVaultSearchFocusHandled={noop}
          />
        )
      ) : triadTab !== null ? (
        <ScrollArea className="min-h-0 flex-1">
          <TriadCompanionTriadPanels tab={triadTab} template={template} />
        </ScrollArea>
      ) : null}
    </aside>
  )
}
