import { Suspense, useEffect, useState } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import * as SheetUI from '@/components/ui/sheet'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useMediaQuery } from '@/hooks/use-media-query'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTriadDagRunStore } from '@/store/triad-studio/triad-dag-run-store'
import { useTriadPhase2Store } from '@/store/triad-studio/triad-phase2-store'
import { useTriadPlaybookMetaStore } from '@/store/triad-studio/triad-playbook-meta-store'
import { useTriadStudioStore } from '@/store/triad-studio/triad-studio-store'
import type { TriadDagTemplate } from '../../../../shared/triad-studio/triad-dag-contract'
import type { TriadGroupRecord } from '../../../../shared/triad-studio/triad-group-contract'
import type { TriadRoleMap, TriadRunRecord } from '../../../../shared/triad-studio/triad-types'
import { createTriadTierWorkflowTemplate } from '../../../../shared/triad-studio/triad-workflow-templates'
import { TriadArenaStage } from './TriadArenaStage'
import { TriadCompanionPanel } from './TriadCompanionPanel'
import { TriadConfigDrawer } from './TriadConfigDrawer'
import { TriadDiscussView } from './TriadDiscussView'
import { TriadDotWave } from './TriadDotWave'
import { resolveTriadSheetMeta, TriadLeftSidebarPane } from './TriadLeftSidebarPane'
import { TriadOverviewMenu } from './TriadOverviewMenu'
import { TriadPipelineStage } from './TriadPipelineStage'
import { TriadPlaybookDialog } from './TriadPlaybookDialog'
import { TriadProjectBootstrapBar } from './TriadProjectBootstrapBar'
import { TriadShellDiagnosticsBanner, TriadShellStatusCard } from './TriadShellStatusView'
import { TriadTopbar } from './TriadTopbar'
import { TriadWorkflowWorkbench } from './TriadWorkflowWorkbench'
import type { TriadCompanionTab } from './triad-companion-model'
import { mergeTriadDetectedAgents } from './triad-flow-mapper'
import type { TriadProjectOption } from './triad-studio-selectors'
import { useTriadProjectLinkage } from './use-triad-project-linkage'
import { createInitialTriadTemplate, useTriadShellPlaybooks } from './use-triad-shell-playbooks'

const SHEET_CLS = 'w-[340px] max-w-[92vw]'
const ROOT = 'absolute inset-0 z-20 flex flex-col overflow-hidden bg-triad-bg text-triad-text-1'
const MAIN_CLASS = 'mx-auto flex min-h-0 w-full flex-1 flex-col gap-4 p-4'
const AddRepoDlg = lazyWithRetry(
  () => import('@/components/sidebar/project-admission/dialog/AddRepoDialog'),
  { reloadKey: 'triad-hosted-add-repo-dialog' }
)

function selectActiveRun(
  runs: readonly TriadRunRecord[],
  selectedRunId: string | null,
  activeRunId: string | null | undefined
): TriadRunRecord | null {
  return (
    (selectedRunId !== null ? runs.find((r) => r.id === selectedRunId) : undefined) ??
    (activeRunId != null ? runs.find((r) => r.id === activeRunId) : undefined) ??
    [...runs].sort((a, b) => b.createdAt - a.createdAt)[0] ??
    null
  )
}

type MainTabsProps = {
  view: string
  setView: (next: string) => void
  diagnostics: React.ReactNode
  project: TriadProjectOption | null
  linkage: ReturnType<typeof useTriadProjectLinkage>
  playbooks: ReturnType<typeof useTriadShellPlaybooks>
  workbenchEpoch: number
  template: TriadDagTemplate
  setTemplate: (next: TriadDagTemplate) => void
  agents: readonly string[]
  focusTitleSignal: number
  selectedRun: TriadRunRecord | null
  roles: TriadRoleMap | null
  openDiscuss: () => void
  setActiveNodeId: (id: string | null) => void
  selectCompanion: (tab: TriadCompanionTab | null) => void
}

function TriadShellMainTabs({
  view,
  setView,
  diagnostics,
  project,
  linkage,
  playbooks,
  workbenchEpoch,
  template,
  setTemplate,
  agents,
  focusTitleSignal,
  selectedRun,
  roles,
  openDiscuss,
  setActiveNodeId,
  selectCompanion
}: MainTabsProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <main className={`${MAIN_CLASS} ${view === 'flow' ? 'min-w-0' : 'max-w-5xl'}`}>
      {diagnostics}
      <Tabs value={view} onValueChange={setView} className="min-h-0 flex-1">
        <div className="flex shrink-0 items-center justify-between gap-2">
          <TabsList className="shrink-0">
            <TabsTrigger value="flow">{t('triad.shell.viewFlow', 'Flow')}</TabsTrigger>
            <TabsTrigger value="discuss">{t('triad.shell.viewDiscuss', 'Discuss')}</TabsTrigger>
          </TabsList>
          <Button
            size="xs"
            variant="outline"
            aria-pressed={view === 'runs'}
            data-triad-legacy-runs-toggle=""
            onClick={() => setView(view === 'runs' ? 'flow' : 'runs')}
          >
            {t('triad.shell.legacyRuns', 'Classic runs')}
          </Button>
        </div>
        <TabsContent value="flow" className="flex min-h-0 flex-col">
          {linkage.showBootstrapBar && project !== null ? (
            <TriadProjectBootstrapBar
              projectLabel={project.label}
              playbooks={linkage.playbookPool}
              error={linkage.bindError}
              onNewTeam={() =>
                playbooks.startNewProjectTeam(project.id, linkage.dismissBootstrapBar)
              }
              onApplyAndBind={playbooks.applyBound}
              onDismiss={linkage.dismissBootstrapBar}
            />
          ) : null}
          <TriadWorkflowWorkbench
            key={workbenchEpoch}
            template={template}
            onChangeTemplate={setTemplate}
            onSaveAsPlaybook={() => playbooks.setDialog({ kind: 'saveAs', template })}
            projectId={project?.id}
            project={project}
            onPromoteToDiscuss={openDiscuss}
            onContinuationStarted={() => useTriadStudioStore.getState().setTriadModeOpen(false)}
            onActiveNodeChange={setActiveNodeId}
            onOpenCompanion={selectCompanion}
          />
        </TabsContent>
        <TabsContent value="discuss" className="flex min-h-0 flex-col">
          <ScrollArea className="min-h-0 flex-1">
            <TriadDiscussView
              selectedProject={project}
              detectedAgents={agents}
              focusTitleSignal={focusTitleSignal}
              onPromoteToFlow={(goal) => {
                useTriadDagRunStore.getState().setPendingFlowGoal(goal)
                setView('flow')
              }}
            />
          </ScrollArea>
        </TabsContent>
        <TabsContent value="runs" className="flex min-h-0 flex-col">
          <ScrollArea className="min-h-0 flex-1">
            {selectedRun?.mode === 'arena' ? (
              <TriadArenaStage run={selectedRun} />
            ) : (
              <TriadPipelineStage
                run={selectedRun}
                roles={roles}
                onSwitchView={(next) => setView(next === 'dag' ? 'flow' : next)}
              />
            )}
          </ScrollArea>
        </TabsContent>
      </Tabs>
    </main>
  )
}

type NarrowSheetProps = {
  sheet: 'runs' | 'config' | 'companion' | null
  title: string
  description: string
  onClose: () => void
  content: React.ReactNode
}

function TriadShellNarrowSheet({
  sheet,
  title,
  description,
  onClose,
  content
}: NarrowSheetProps): React.JSX.Element {
  const side = sheet === 'config' || sheet === 'companion' ? 'right' : 'left'
  return (
    <SheetUI.Sheet open={sheet !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetUI.SheetContent side={side} className={SHEET_CLS}>
        <SheetUI.SheetHeader className="sr-only">
          <SheetUI.SheetTitle>{title}</SheetUI.SheetTitle>
          <SheetUI.SheetDescription>{description}</SheetUI.SheetDescription>
        </SheetUI.SheetHeader>
        {content}
      </SheetUI.SheetContent>
    </SheetUI.Sheet>
  )
}

export default function TriadStudioShell(): React.JSX.Element {
  const t = useTranslate()
  const detectedAgentIds = useAppStoreKey('detectedAgentIds')
  const snapshot = useTriadStudioStore((s) => s.snapshot)
  const unsupported = useTriadStudioStore((s) => s.capabilities?.supported === false)
  const loading = useTriadStudioStore((s) => s.loading)
  const error = useTriadStudioStore((s) => s.error)
  const isWide = useMediaQuery('(min-width: 80rem)')
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null)
  const [configOpen, setConfigOpen] = useState(false)
  const [companionTab, setCompanionTab] = useState<TriadCompanionTab | null>(null)
  const [activeNodeId, setActiveNodeId] = useState<string | null>(null)
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [sheet, setSheet] = useState<'runs' | 'config' | 'companion' | null>(null)
  const [view, setView] = useState('flow')
  const [workbenchEpoch, setWorkbenchEpoch] = useState(0)
  const [focusTitleSignal, setFocusTitleSignal] = useState(0)
  const [template, setTemplate] = useState<TriadDagTemplate>(createInitialTriadTemplate)

  useEffect(() => {
    const unsubscribe = useTriadStudioStore.getState().ensureSubscribed()
    void useTriadStudioStore.getState().refreshSnapshot()
    void useTriadPhase2Store.getState().loadTemplates()
    void useTriadPlaybookMetaStore.getState().loadPlaybookMeta()
    return unsubscribe
  }, [])
  useEffect(() => useTriadPhase2Store.getState().subscribeLiveEvents(), [])

  const handleSelectTemplate = (next: TriadDagTemplate): void => {
    setTemplate(next)
    setWorkbenchEpoch((epoch) => epoch + 1)
    setView('flow')
    setSheet(null)
    useTriadPhase2Store.getState().resetDagStates()
  }
  const linkage = useTriadProjectLinkage({ onApplyTemplate: handleSelectTemplate })
  const project = linkage.selectedProject
  const playbooks = useTriadShellPlaybooks({
    template,
    projectId: project?.id,
    playbookPool: linkage.playbookPool,
    bindPlaybookToProject: linkage.bindPlaybookToProject,
    onSelectTemplate: handleSelectTemplate,
    onUpdateTemplate: setTemplate
  })
  const agents = mergeTriadDetectedAgents(detectedAgentIds, snapshot?.detectedAgents)
  const roles = snapshot?.config.roles ?? null
  const selectedRun = selectActiveRun(snapshot?.runs ?? [], selectedRunId, snapshot?.activeRunId)
  const ready = !loading && !unsupported && (snapshot !== null || error === null)
  const diag = snapshot?.configDiagnostics
  const [sheetTitle, sheetDescription] = resolveTriadSheetMeta(t, sheet, view)
  const openDiscuss = () => {
    setView('discuss')
    setFocusTitleSignal((v) => v + 1)
  }
  const onSelectGroupRecord = (group: TriadGroupRecord) => {
    const custom = linkage.playbookPool.find((item) => item.id === group.templateId)
    setTemplate(custom ?? createTriadTierWorkflowTemplate(group.tier))
    setWorkbenchEpoch((e) => e + 1)
    setView('flow')
    setSheet(null)
  }
  const selectCompanion = (tab: TriadCompanionTab | null) => {
    setCompanionTab(tab)
    setConfigOpen(false)
    setSheet(tab === null || isWide ? null : 'companion')
  }
  const toggleConfig = () => {
    setCompanionTab(null)
    if (isWide) {
      setConfigOpen((open) => !open)
    } else {
      setSheet('config')
    }
  }
  const leftSidebar = (
    <TriadLeftSidebarPane
      view={view}
      project={project}
      selectedRunId={selectedRun?.id ?? null}
      onSelectRun={(runId) => {
        setSelectedRunId(runId)
        setSheet(null)
      }}
      onSelectGroupRecord={onSelectGroupRecord}
      template={template}
      detectedAgents={agents}
      roles={roles ?? undefined}
      onSelectTemplate={handleSelectTemplate}
      {...playbooks.sidebarHandlers}
      currentProjectId={project?.id}
      boundProjectId={linkage.boundPlaybookId}
      onBindToProject={linkage.bindPlaybookToProject}
      onUnbindFromProject={linkage.unbindPlaybookFromProject}
    />
  )
  const configDrawer = <TriadConfigDrawer detectedAgents={agents} />
  const companionPanel = companionTab ? (
    <TriadCompanionPanel
      tab={companionTab}
      project={project}
      activeNodeId={activeNodeId}
      template={template}
      onClose={() => selectCompanion(null)}
      className={isWide ? undefined : 'w-full max-w-none border-l-0'}
    />
  ) : null
  const rightRail =
    companionPanel ??
    (configOpen ? <div className="flex w-[320px] shrink-0 flex-col">{configDrawer}</div> : null)
  return (
    <div data-triad-studio-shell="" className={ROOT}>
      {snapshot?.config.dotWaveEnabled !== false ? <TriadDotWave /> : null}
      <TriadTopbar
        projects={linkage.projects}
        selectedProject={project}
        sidebarOpen={isWide ? sidebarOpen : sheet === 'runs'}
        onSelectProject={linkage.selectProject}
        overviewMenu={<TriadOverviewMenu template={template} onSelectTab={selectCompanion} />}
        configOpen={isWide ? configOpen : sheet === 'config'}
        onToggleConfig={toggleConfig}
        onOpenRunSidebar={() => setSheet('runs')}
        onToggleSidebar={() => (isWide ? setSidebarOpen((open) => !open) : setSheet('runs'))}
        onOpenAddProjectRequest={linkage.openAddProjectRequest}
        onNewTriadDiscuss={openDiscuss}
        onNewOrcaChat={linkage.openNewOrcaChat}
      />
      <div className="relative z-10 flex min-h-0 flex-1">
        {ready && isWide && sidebarOpen ? (
          <div className="flex w-[280px] shrink-0 flex-col">{leftSidebar}</div>
        ) : null}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          {ready ? (
            <TriadShellMainTabs
              view={view}
              setView={setView}
              diagnostics={
                <TriadShellDiagnosticsBanner
                  shellError={playbooks.shellError}
                  snapshotError={snapshot ? error : null}
                  loadFailed={Boolean(diag?.loadFailed)}
                  warnings={diag?.warnings ?? []}
                />
              }
              project={project}
              linkage={linkage}
              playbooks={playbooks}
              workbenchEpoch={workbenchEpoch}
              template={template}
              setTemplate={setTemplate}
              agents={agents}
              focusTitleSignal={focusTitleSignal}
              selectedRun={selectedRun}
              roles={roles}
              openDiscuss={openDiscuss}
              setActiveNodeId={setActiveNodeId}
              selectCompanion={selectCompanion}
            />
          ) : (
            <TriadShellStatusCard
              loading={loading}
              unsupported={unsupported}
              error={error}
              onRetry={() => void useTriadStudioStore.getState().refreshSnapshot()}
            />
          )}
        </div>
        {ready && isWide ? rightRail : null}
      </div>
      {isWide ? null : (
        <TriadShellNarrowSheet
          sheet={sheet}
          title={sheetTitle}
          description={sheetDescription}
          onClose={() => (sheet === 'companion' ? selectCompanion(null) : setSheet(null))}
          content={
            sheet === 'companion' ? companionPanel : sheet === 'config' ? configDrawer : leftSidebar
          }
        />
      )}
      <TriadPlaybookDialog {...playbooks.dialogProps} />
      {linkage.addProjectMounted ? (
        <Suspense fallback={null}>
          <AddRepoDlg hosted={linkage.addProjectController} />
        </Suspense>
      ) : null}
    </div>
  )
}
