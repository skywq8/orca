import { Suspense, useEffect, useState } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import * as SheetUI from '@/components/ui/sheet'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useMediaQuery } from '@/hooks/use-media-query'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTriadPhase2Store } from '@/store/triad-studio/triad-phase2-store'
import { useTriadDagRunStore } from '@/store/triad-studio/triad-dag-run-store'
import { useTriadPlaybookMetaStore } from '@/store/triad-studio/triad-playbook-meta-store'
import { useTriadStudioStore } from '@/store/triad-studio/triad-studio-store'
import * as dag from '../../../../shared/triad-studio/triad-dag-contract'
import * as playbookMeta from '../../../../shared/triad-studio/triad-playbook-meta'
import { createTriadBuiltinWorkflowTemplates } from '../../../../shared/triad-studio/triad-workflow-templates'
import { TriadArenaStage } from './TriadArenaStage'
import { TriadCompanionPanel } from './TriadCompanionPanel'
import { TriadConfigDrawer } from './TriadConfigDrawer'
import { TriadDiscussView } from './TriadDiscussView'
import { TriadDotWave } from './TriadDotWave'
import { TriadOverviewMenu } from './TriadOverviewMenu'
import { TriadPipelineStage } from './TriadPipelineStage'
import { TriadPlaybookDialog } from './TriadPlaybookDialog'
import { TriadProjectBootstrapBar } from './TriadProjectBootstrapBar'
import { TriadRunSidebar } from './TriadRunSidebar'
import { TriadTopbar } from './TriadTopbar'
import { TriadWorkflowSidebar } from './TriadWorkflowSidebar'
import { TriadWorkflowWorkbench } from './TriadWorkflowWorkbench'
import type { TriadCompanionTab } from './triad-companion-model'
import { mergeTriadDetectedAgents } from './triad-flow-mapper'
import { useTriadProjectLinkage } from './use-triad-project-linkage'

const SHEET_CLASS = 'w-[340px] max-w-[92vw]'
const ROOT = 'absolute inset-0 z-20 flex flex-col overflow-hidden bg-triad-bg text-triad-text-1'
const STATUS = 'mx-auto mt-6 max-w-md rounded-lg border border-triad-border bg-triad-raised p-6'
const DIAG_CLASS =
  'shrink-0 rounded-md border border-triad-ember/60 triad-panel-frost bg-triad-surface/95 p-3 text-xs text-triad-text-2'
const desktopText = (t: Translate): string =>
  t(
    'triad.shell.desktopOnlyBody',
    'Triad Mode requires the Orca desktop app to orchestrate local worktrees and agent sessions.'
  )
const configFailedText = (t: Translate): string =>
  t(
    'triad.shell.configLoadFailed',
    'The saved Triad config could not be loaded; saving is disabled until the file is fixed.'
  )
const MAIN_CLASS = 'mx-auto flex min-h-0 w-full flex-1 flex-col gap-4 p-4'
const HostedAddRepoDialog = lazyWithRetry(
  () => import('@/components/sidebar/project-admission/dialog/AddRepoDialog'),
  { reloadKey: 'triad-hosted-add-repo-dialog' }
)

type Dag = dag.TriadDagTemplate
type Meta = playbookMeta.TriadPlaybookMeta
type DialogState = { kind: 'edit' | 'export' | 'import' | 'saveAs'; template: Dag | undefined }

function unwrapGuard<T>(result: { ok: true; value: T } | { ok: false; message: string }): T {
  if (!result.ok) {
    throw new Error(result.message)
  }
  return result.value
}

const first = () => createTriadBuiltinWorkflowTemplates()[0] ?? dag.createDefaultTriadDagTemplate()
const newId = () => `workflow-${Date.now().toString(36)}`

export default function TriadStudioShell(): React.JSX.Element {
  const t = useTranslate()
  const detectedAgentIds = useAppStoreKey('detectedAgentIds')
  const snapshot = useTriadStudioStore((s) => s.snapshot)
  const unsupported = useTriadStudioStore((s) => s.capabilities?.supported === false)
  const loading = useTriadStudioStore((s) => s.loading)
  const error = useTriadStudioStore((s) => s.error)
  const metaMap = useTriadPlaybookMetaStore((s) => s.metaMap)
  const savePlaybookMeta = useTriadPlaybookMetaStore((s) => s.savePlaybookMeta)
  const isWide = useMediaQuery('(min-width: 80rem)')
  const [dialog, setDialog] = useState<DialogState | null>(null)
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null)
  const [configOpen, setConfigOpen] = useState(false)
  const [companionTab, setCompanionTab] = useState<TriadCompanionTab | null>(null)
  const [activeNodeId, setActiveNodeId] = useState<string | null>(null)
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [sheet, setSheet] = useState<'runs' | 'config' | 'companion' | null>(null)
  const [view, setView] = useState('flow')
  const [workbenchEpoch, setWorkbenchEpoch] = useState(0)
  const [focusTitleSignal, setFocusTitleSignal] = useState(0)
  const [pendingBindProjectId, setPendingBindProjectId] = useState<string | null>(null)
  const [template, setTemplate] = useState<Dag>(first)

  useEffect(() => {
    const unsubscribe = useTriadStudioStore.getState().ensureSubscribed()
    void useTriadStudioStore.getState().refreshSnapshot()
    void useTriadPhase2Store.getState().loadTemplates()
    void useTriadPlaybookMetaStore.getState().loadPlaybookMeta()
    return unsubscribe
  }, [])
  useEffect(() => useTriadPhase2Store.getState().subscribeLiveEvents(), [])

  const handleSelectTemplate = (next: Dag): void => {
    setTemplate(next)
    setWorkbenchEpoch((epoch) => epoch + 1)
    setView('flow')
    setSheet(null)
    useTriadPhase2Store.getState().resetDagStates()
  }
  const linkage = useTriadProjectLinkage({ onApplyTemplate: handleSelectTemplate })
  const project = linkage.selectedProject
  const agents = mergeTriadDetectedAgents(detectedAgentIds, snapshot?.detectedAgents)
  const roles = snapshot?.config.roles ?? null
  const runs = snapshot?.runs ?? []
  const selectedRun =
    runs.find((run) => run.id === selectedRunId) ??
    runs.find((run) => run.id === snapshot?.activeRunId) ??
    [...runs].sort((a, b) => b.createdAt - a.createdAt)[0] ??
    null
  const ready = !loading && !unsupported && error === null
  const statusTitle = loading
    ? t('triad.shell.loading', 'Loading Triad Studio state...')
    : unsupported
      ? t('triad.shell.desktopOnlyTitle', 'Desktop Only')
      : t('triad.shell.errorTitle', 'Failed to load Triad Studio')
  const body = loading ? null : unsupported ? desktopText(t) : error
  const configWarning = snapshot?.configDiagnostics?.loadFailed === true ? configFailedText(t) : ''
  const warningText = snapshot?.configDiagnostics?.warnings.join(' · ') ?? ''
  const diagText = [configWarning, warningText].filter(Boolean).join(' · ')
  const diagTitle = t('triad.shell.configDiagnosticsTitle', 'Triad config needs attention')

  const refresh = (): void => void useTriadStudioStore.getState().refreshSnapshot()
  const persistNew = async (src: Dag, name: string, meta?: Meta, keepDefault = false) => {
    const d = unwrapGuard(playbookMeta.duplicateTriadPlaybook(src, newId(), name, meta, Date.now()))
    const saved = unwrapGuard(await useTriadPhase2Store.getState().saveTemplate(d.template))
    const next = keepDefault && meta?.isDefault ? { ...d.meta, isDefault: true } : d.meta
    unwrapGuard(await savePlaybookMeta({ templateId: saved.id, meta: next }))
    return saved
  }
  const setDefault = (id: string): void =>
    void savePlaybookMeta({ templateId: id, meta: { ...metaMap[id], isDefault: true } })
  const duplicate = (source: Dag): void => {
    const name = t('triad.playbook.copyName', '{{name}} (copy)', { name: source.name })
    void persistNew(source, name, metaMap[source.id]).then(handleSelectTemplate, () => undefined)
  }
  const blankTemplate = (): Dag => {
    const name = t('triad.sidebar.newFlowName', 'New workflow')
    return { version: 1, id: newId(), name, maxConcurrency: 1, nodes: [] }
  }
  const savePlaybook = async (next: Dag, meta?: Meta): Promise<void> => {
    if (dialog?.kind === 'saveAs') {
      const saved = await persistNew(next, next.name, meta, true)
      if (pendingBindProjectId !== null && pendingBindProjectId === project?.id) {
        setPendingBindProjectId(null)
        await linkage.bindPlaybookToProject(saved.id, pendingBindProjectId)
      }
      return handleSelectTemplate(saved)
    }
    const saved = unwrapGuard(await useTriadPhase2Store.getState().saveTemplate(next))
    unwrapGuard(await savePlaybookMeta({ templateId: saved.id, meta }))
    setTemplate((current) => (current.id === saved.id ? saved : current))
  }
  const handlePlaybookImport = async (doc: playbookMeta.TriadPlaybookDocument): Promise<void> =>
    handleSelectTemplate(await persistNew(doc.template, doc.template.name, doc.meta))
  const sheetTitle =
    sheet === 'companion'
      ? t('triad.overview.title', 'Overview')
      : sheet === 'config'
        ? t('triad.sheet.configTitle', 'Configuration')
        : view === 'runs'
          ? t('triad.sheet.runsTitle', 'Runs')
          : t('triad.sidebar.title', 'Workflows')
  const sheetDescription =
    sheet === 'companion'
      ? t('triad.overview.workspaceLabel', 'Workspace')
      : sheet === 'config'
        ? t('triad.sheet.configDescription', 'Triad roles, flow, and appearance')
        : view === 'runs'
          ? t('triad.sheet.runsDescription', 'Run history and launcher')
          : t('triad.sidebar.subtitle', 'Workflow templates and actions')
  const leftSidebar =
    view !== 'runs' ? (
      <TriadWorkflowSidebar
        template={template}
        detectedAgents={agents}
        roles={roles ?? undefined}
        onSelectTemplate={handleSelectTemplate}
        onNewTemplate={() => handleSelectTemplate(blankTemplate())}
        onDuplicateTemplate={duplicate}
        onEditPlaybook={(target) => setDialog({ kind: 'edit', template: target })}
        onExportPlaybook={(target) => setDialog({ kind: 'export', template: target })}
        onImportPlaybook={() => setDialog({ kind: 'import', template: undefined })}
        onSetDefaultPlaybook={setDefault}
        onDeleteTemplate={async (templateId) => {
          if ((await useTriadPhase2Store.getState().deleteTemplate(templateId)).ok) {
            await useTriadPlaybookMetaStore.getState().deletePlaybookMeta(templateId)
            if (template.id === templateId) {
              handleSelectTemplate(first())
            }
          }
        }}
        currentProjectId={project?.id}
        boundProjectId={linkage.boundPlaybookId}
        onBindToProject={linkage.bindPlaybookToProject}
        onUnbindFromProject={linkage.unbindPlaybookFromProject}
      />
    ) : (
      <TriadRunSidebar
        selectedProject={project}
        detectedAgents={agents}
        selectedRunId={selectedRun?.id ?? null}
        onSelectRun={(runId) => {
          setSelectedRunId(runId)
          setSheet(null)
        }}
      />
    )
  const sidebarPane = <div className="flex w-[280px] shrink-0 flex-col">{leftSidebar}</div>
  const configDrawer = <TriadConfigDrawer detectedAgents={agents} />
  const configPane = <div className="flex w-[320px] shrink-0 flex-col">{configDrawer}</div>
  const selectCompanion = (tab: TriadCompanionTab | null): void => {
    setCompanionTab(tab)
    setConfigOpen(false)
    setSheet(tab === null || isWide ? null : 'companion')
  }
  const toggleConfig = (): void => {
    setCompanionTab(null)
    if (isWide) {
      setConfigOpen((open) => !open)
      return
    }
    setSheet('config')
  }
  const companionPanel =
    companionTab === null ? null : (
      <TriadCompanionPanel
        tab={companionTab}
        project={project}
        activeNodeId={activeNodeId}
        template={template}
        onClose={() => selectCompanion(null)}
        className={isWide ? undefined : 'w-full max-w-none border-l-0'}
      />
    )
  const discussProps = {
    selectedProject: project,
    detectedAgents: agents,
    focusTitleSignal,
    onPromoteToFlow: (goal: string) => {
      useTriadDagRunStore.getState().setPendingFlowGoal(goal)
      setView('flow')
    }
  }
  const discussView = <TriadDiscussView {...discussProps} />
  const switchView = (next: string): void => setView(next === 'dag' ? 'flow' : next)
  const runStage =
    selectedRun?.mode === 'arena' ? (
      <TriadArenaStage run={selectedRun} />
    ) : (
      <TriadPipelineStage run={selectedRun} roles={roles} onSwitchView={switchView} />
    )
  const hostedDialog = <HostedAddRepoDialog hosted={linkage.addProjectController} />
  const hostedAdd = <Suspense fallback={null}>{hostedDialog}</Suspense>
  const statusNode = (
    <div className={STATUS}>
      <h2 className="text-sm font-semibold text-triad-text-1">{statusTitle}</h2>
      <p className="mt-2 text-xs break-words text-triad-text-2">{body}</p>
      {error === null ? null : (
        <Button className="mt-4" variant="outline" size="sm" onClick={refresh}>
          {t('triad.shell.retry', 'Retry')}
        </Button>
      )}
    </div>
  )
  const diagNode =
    diagText.length === 0 ? null : (
      <div role="alert" data-triad-config-diagnostics="" className={DIAG_CLASS}>
        <p className="font-medium text-triad-text-1">{diagTitle}</p>
        <p className="mt-1">{diagText}</p>
      </div>
    )
  const sheetSide = sheet === 'config' || sheet === 'companion' ? 'right' : 'left'
  const narrowSheet = (
    <SheetUI.Sheet
      open={sheet !== null}
      onOpenChange={(open) => (open ? setSheet(sheet) : selectCompanion(null))}
    >
      <SheetUI.SheetContent side={sheetSide} className={SHEET_CLASS}>
        <SheetUI.SheetHeader className="sr-only">
          <SheetUI.SheetTitle>{sheetTitle}</SheetUI.SheetTitle>
          <SheetUI.SheetDescription>{sheetDescription}</SheetUI.SheetDescription>
        </SheetUI.SheetHeader>
        {sheet === 'companion' ? companionPanel : sheet === 'config' ? configDrawer : leftSidebar}
      </SheetUI.SheetContent>
    </SheetUI.Sheet>
  )
  const mainContent = (
    <main className={`${MAIN_CLASS} ${view === 'flow' ? 'min-w-0' : 'max-w-5xl'}`}>
      {diagNode}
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
              onNewTeam={() => {
                setPendingBindProjectId(project.id)
                linkage.dismissBootstrapBar()
                handleSelectTemplate(blankTemplate())
              }}
              onApplyAndBind={(templateId) => {
                const found = linkage.playbookPool.find((item) => item.id === templateId)
                if (project !== null && found !== undefined) {
                  void linkage.bindPlaybookToProject(templateId, project.id).then((err) => {
                    if (err === null) {
                      handleSelectTemplate(found)
                    }
                  })
                }
              }}
              onDismiss={linkage.dismissBootstrapBar}
            />
          ) : null}
          <TriadWorkflowWorkbench
            key={workbenchEpoch}
            template={template}
            onChangeTemplate={setTemplate}
            onSaveAsPlaybook={() => setDialog({ kind: 'saveAs', template })}
            projectId={project?.id}
            onActiveNodeChange={setActiveNodeId}
            onOpenCompanion={selectCompanion}
          />
        </TabsContent>
        <TabsContent value="discuss" className="flex min-h-0 flex-col">
          <ScrollArea className="min-h-0 flex-1">{discussView}</ScrollArea>
        </TabsContent>
        <TabsContent value="runs" className="flex min-h-0 flex-col">
          <ScrollArea className="min-h-0 flex-1">{runStage}</ScrollArea>
        </TabsContent>
      </Tabs>
    </main>
  )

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
        onNewTriadDiscuss={() => {
          setView('discuss')
          setFocusTitleSignal((value) => value + 1)
        }}
        onNewOrcaChat={linkage.openNewOrcaChat}
      />
      <div className="relative z-10 flex min-h-0 flex-1">
        {ready && isWide && sidebarOpen ? sidebarPane : null}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          {ready ? mainContent : statusNode}
        </div>
        {ready && isWide ? (companionPanel ?? (configOpen ? configPane : null)) : null}
      </div>
      {isWide ? null : narrowSheet}
      <TriadPlaybookDialog
        open={dialog !== null}
        mode={dialog?.kind === 'edit' || dialog?.kind === 'saveAs' ? 'edit-meta' : 'import-export'}
        template={dialog?.template}
        meta={dialog?.template === undefined ? undefined : metaMap[dialog.template.id]}
        initialPage={dialog?.kind === 'import' ? 'import' : 'export'}
        onOpenChange={(open) => setDialog((current) => (open ? current : null))}
        onSave={savePlaybook}
        onImport={handlePlaybookImport}
      />
      {linkage.addProjectMounted ? hostedAdd : null}
    </div>
  )
}
