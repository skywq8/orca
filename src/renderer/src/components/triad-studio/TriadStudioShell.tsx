import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle
} from '@/components/ui/sheet'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useMediaQuery } from '@/hooks/use-media-query'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTriadPhase2Store } from '@/store/triad-studio/triad-phase2-store'
import { useTriadDagRunStore } from '@/store/triad-studio/triad-dag-run-store'
import { useTriadPlaybookMetaStore } from '@/store/triad-studio/triad-playbook-meta-store'
import { useTriadStudioStore } from '@/store/triad-studio/triad-studio-store'
import {
  createDefaultTriadDagTemplate,
  type TriadDagTemplate
} from '../../../../shared/triad-studio/triad-dag-contract'
import {
  duplicateTriadPlaybook,
  type TriadPlaybookDocument,
  type TriadPlaybookMeta
} from '../../../../shared/triad-studio/triad-playbook-meta'
import { createTriadBuiltinWorkflowTemplates } from '../../../../shared/triad-studio/triad-workflow-templates'
import { TriadArenaStage } from './TriadArenaStage'
import { TriadConfigDrawer } from './TriadConfigDrawer'
import { TriadDiscussView } from './TriadDiscussView'
import { TriadDotWave } from './TriadDotWave'
import { TriadPipelineStage } from './TriadPipelineStage'
import { TriadPlaybookDialog } from './TriadPlaybookDialog'
import { TriadRunSidebar } from './TriadRunSidebar'
import { TriadTopbar } from './TriadTopbar'
import { TriadWorkflowSidebar } from './TriadWorkflowSidebar'
import { TriadWorkflowWorkbench } from './TriadWorkflowWorkbench'
import { mergeTriadDetectedAgents } from './triad-flow-mapper'
import { buildTriadProjectOptions, resolveSelectedTriadProject } from './triad-studio-selectors'

const WIDE_QUERY = '(min-width: 80rem)'
const SHEET_CLASS = 'w-[340px] max-w-[92vw]'
const TABS = ['flow', 'discuss', 'runs'] as const

type PlaybookDialogKind = 'edit' | 'export' | 'import' | 'saveAs'
type PlaybookDialogState = { kind: PlaybookDialogKind; template: TriadDagTemplate | undefined }

function unwrapGuard<T>(result: { ok: true; value: T } | { ok: false; message: string }): T {
  if (!result.ok) {
    throw new Error(result.message)
  }
  return result.value
}

export default function TriadStudioShell(): React.JSX.Element {
  const t = useTranslate()
  const repos = useAppStoreKey('repos')
  const folderWorkspaces = useAppStoreKey('folderWorkspaces')
  const activeRepoId = useAppStoreKey('activeRepoId')
  const detectedAgentIds = useAppStoreKey('detectedAgentIds')
  const snapshot = useTriadStudioStore((s) => s.snapshot)
  const capabilities = useTriadStudioStore((s) => s.capabilities)
  const loading = useTriadStudioStore((s) => s.loading)
  const error = useTriadStudioStore((s) => s.error)
  const refreshSnapshot = useTriadStudioStore((s) => s.refreshSnapshot)
  const ensureSubscribed = useTriadStudioStore((s) => s.ensureSubscribed)
  const subscribeLiveEvents = useTriadPhase2Store((s) => s.subscribeLiveEvents)
  const resetDagStates = useTriadPhase2Store((s) => s.resetDagStates)
  const deleteTemplate = useTriadPhase2Store((s) => s.deleteTemplate)
  const templates = useTriadPhase2Store((s) => s.templates)
  const saveTemplate = useTriadPhase2Store((s) => s.saveTemplate)
  const metaMap = useTriadPlaybookMetaStore((s) => s.metaMap)
  const savePlaybookMeta = useTriadPlaybookMetaStore((s) => s.savePlaybookMeta)
  const deletePlaybookMeta = useTriadPlaybookMetaStore((s) => s.deletePlaybookMeta)
  const isWide = useMediaQuery(WIDE_QUERY)
  const defaultAppliedRef = useRef(false)
  const [dialog, setDialog] = useState<PlaybookDialogState | null>(null)
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null)
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null)
  const [configOpen, setConfigOpen] = useState(false)
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [runsSheetOpen, setRunsSheetOpen] = useState(false)
  const [configSheetOpen, setConfigSheetOpen] = useState(false)
  const [view, setView] = useState<string>('flow')
  const [workbenchEpoch, setWorkbenchEpoch] = useState(0)
  const [template, setTemplate] = useState<TriadDagTemplate>(
    () => createTriadBuiltinWorkflowTemplates()[0] ?? createDefaultTriadDagTemplate()
  )

  useEffect(() => {
    const unsubscribe = ensureSubscribed()
    void refreshSnapshot()
    void useTriadPhase2Store.getState().loadTemplates()
    void useTriadPlaybookMetaStore.getState().loadPlaybookMeta()
    return unsubscribe
  }, [ensureSubscribed, refreshSnapshot])

  useEffect(() => subscribeLiveEvents(), [subscribeLiveEvents])

  useEffect(() => {
    if (defaultAppliedRef.current) {
      return
    }
    const id = Object.keys(metaMap).find((key) => metaMap[key]?.isDefault === true)
    const found = templates.find((item) => item.id === id)
    if (found === undefined) {
      return
    }
    defaultAppliedRef.current = true
    setTemplate(found)
    resetDagStates()
  }, [metaMap, templates, resetDagStates])

  const projects = buildTriadProjectOptions(repos, folderWorkspaces)
  const project = resolveSelectedTriadProject(projects, selectedProjectId, activeRepoId)
  const agents = mergeTriadDetectedAgents(detectedAgentIds, snapshot?.detectedAgents)
  const roles = snapshot?.config.roles ?? null
  const diagnostics = snapshot?.configDiagnostics
  const runs = snapshot?.runs ?? []
  const selectedRun =
    runs.find((run) => run.id === selectedRunId) ??
    runs.find((run) => run.id === snapshot?.activeRunId) ??
    [...runs].sort((a, b) => b.createdAt - a.createdAt)[0] ??
    null
  const ready = !loading && capabilities?.supported !== false && !error

  const handleToggleConfig = (): void =>
    isWide ? setConfigOpen((open) => !open) : setConfigSheetOpen(true)
  const toggleSidebar = (): void =>
    isWide ? setSidebarOpen((open) => !open) : setRunsSheetOpen(true)
  const onPromoteToFlow = (goal: string): void => {
    useTriadDagRunStore.getState().setPendingFlowGoal(goal)
    setView('flow')
  }
  const discussProps = { selectedProject: project, detectedAgents: agents, onPromoteToFlow }
  const handleSelectTemplate = (next: TriadDagTemplate): void => {
    defaultAppliedRef.current = true
    setTemplate(next)
    setWorkbenchEpoch((epoch) => epoch + 1)
    setView('flow')
    setRunsSheetOpen(false)
    resetDagStates()
  }
  const handleNewTemplate = (): void => {
    defaultAppliedRef.current = true
    setTemplate({
      version: 1,
      id: `workflow-${Date.now().toString(36)}`,
      name: t('triad.sidebar.newFlowName', 'New workflow'),
      maxConcurrency: 1,
      nodes: []
    })
    setWorkbenchEpoch((epoch) => epoch + 1)
    setView('flow')
    setRunsSheetOpen(false)
    resetDagStates()
  }
  const handleDeleteTemplate = async (templateId: string): Promise<void> => {
    const result = await deleteTemplate(templateId)
    if (result.ok) {
      await deletePlaybookMeta(templateId)
      if (template.id === templateId) {
        setTemplate(createTriadBuiltinWorkflowTemplates()[0] ?? createDefaultTriadDagTemplate())
        setWorkbenchEpoch((epoch) => epoch + 1)
        resetDagStates()
      }
    }
  }
  const persistNewPlaybook = async (
    source: TriadDagTemplate,
    name: string,
    meta: TriadPlaybookMeta | undefined,
    preserveDefault = false
  ): Promise<TriadDagTemplate> => {
    const id = `workflow-${Date.now().toString(36)}`
    const dup = unwrapGuard(duplicateTriadPlaybook(source, id, name, meta, Date.now()))
    const saved = unwrapGuard(await saveTemplate(dup.template))
    const savedMeta =
      preserveDefault && meta?.isDefault === true ? { ...dup.meta, isDefault: true } : dup.meta
    unwrapGuard(await savePlaybookMeta({ templateId: saved.id, meta: savedMeta }))
    return saved
  }
  const handleDuplicateTemplate = (source: TriadDagTemplate): void => {
    const name = t('triad.playbook.copyName', '{{name}} (copy)', { name: source.name })
    void persistNewPlaybook(source, name, metaMap[source.id])
      .then(handleSelectTemplate)
      .catch(() => undefined)
  }
  const savePlaybook = async (next: TriadDagTemplate, meta?: TriadPlaybookMeta): Promise<void> => {
    if (dialog?.kind !== 'saveAs') {
      const saved = unwrapGuard(await saveTemplate(next))
      unwrapGuard(await savePlaybookMeta({ templateId: saved.id, meta }))
      setTemplate((current) => (current.id === saved.id ? saved : current))
      return
    }
    handleSelectTemplate(await persistNewPlaybook(next, next.name, meta, true))
  }
  const handlePlaybookImport = async (doc: TriadPlaybookDocument): Promise<void> =>
    handleSelectTemplate(await persistNewPlaybook(doc.template, doc.template.name, doc.meta))

  const leftSidebar =
    view === 'flow' ? (
      <TriadWorkflowSidebar
        template={template}
        detectedAgents={agents}
        roles={roles ?? undefined}
        onSelectTemplate={handleSelectTemplate}
        onCollapseSidebar={isWide ? () => setSidebarOpen(false) : () => setRunsSheetOpen(false)}
        onNewTemplate={handleNewTemplate}
        onDuplicateTemplate={handleDuplicateTemplate}
        onEditPlaybook={(target) => setDialog({ kind: 'edit', template: target })}
        onExportPlaybook={(target) => setDialog({ kind: 'export', template: target })}
        onImportPlaybook={() => setDialog({ kind: 'import', template: undefined })}
        onSetDefaultPlaybook={(templateId) => {
          void savePlaybookMeta({ templateId, meta: { ...metaMap[templateId], isDefault: true } })
        }}
        onDeleteTemplate={(templateId) => void handleDeleteTemplate(templateId)}
      />
    ) : (
      <TriadRunSidebar
        selectedProject={project}
        detectedAgents={agents}
        selectedRunId={selectedRun?.id ?? null}
        onSelectRun={(runId) => {
          setSelectedRunId(runId)
          setRunsSheetOpen(false)
        }}
      />
    )
  const mainClass =
    view === 'flow'
      ? 'mx-auto flex min-h-0 w-full min-w-0 flex-1 flex-col gap-4 p-4'
      : 'mx-auto flex min-h-0 w-full max-w-5xl flex-1 flex-col gap-4 p-4'

  return (
    <div
      data-triad-studio-shell=""
      className="absolute inset-0 z-20 flex overflow-hidden bg-triad-bg text-triad-text-1"
    >
      {snapshot?.config.dotWaveEnabled !== false ? <TriadDotWave /> : null}
      <div className="relative z-10 flex min-h-0 min-w-0 flex-1 flex-col">
        <TriadTopbar
          projects={projects}
          selectedProject={project}
          onSelectProject={setSelectedProjectId}
          configOpen={isWide ? configOpen : configSheetOpen}
          onToggleConfig={handleToggleConfig}
          sidebarOpen={isWide ? sidebarOpen : runsSheetOpen}
          onToggleSidebar={toggleSidebar}
          onOpenRunSidebar={() => setRunsSheetOpen(true)}
        />
        <div className="flex min-h-0 flex-1">
          {ready && isWide && sidebarOpen ? (
            <div className="flex w-[280px] shrink-0 flex-col">{leftSidebar}</div>
          ) : null}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            {loading || capabilities?.supported === false || error !== null ? (
              <div className="mx-auto mt-6 max-w-md rounded-lg border border-triad-border bg-triad-raised p-6">
                <h2 className="text-sm font-semibold text-triad-text-1">
                  {loading
                    ? t('triad.shell.loading', 'Loading Triad Studio state...')
                    : capabilities?.supported === false
                      ? t('triad.shell.desktopOnlyTitle', 'Desktop Only')
                      : t('triad.shell.errorTitle', 'Failed to load Triad Studio')}
                </h2>
                {loading ? null : (
                  <p className="mt-2 text-xs break-words text-triad-text-2">
                    {capabilities?.supported === false
                      ? t(
                          'triad.shell.desktopOnlyBody',
                          'Triad Mode requires the Orca desktop app to orchestrate local worktrees and agent sessions.'
                        )
                      : error}
                  </p>
                )}
                {error === null ? null : (
                  <Button
                    size="sm"
                    variant="outline"
                    className="mt-4"
                    onClick={() => void refreshSnapshot()}
                  >
                    {t('triad.shell.retry', 'Retry')}
                  </Button>
                )}
              </div>
            ) : (
              <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                <main className={mainClass}>
                  {diagnostics && (diagnostics.loadFailed || diagnostics.warnings.length > 0) ? (
                    <div
                      role="alert"
                      data-triad-config-diagnostics=""
                      className="shrink-0 rounded-md border border-triad-ember/60 triad-panel-frost bg-triad-surface/95 p-3 text-xs text-triad-text-2"
                    >
                      <div className="font-medium text-triad-text-1">
                        {t('triad.shell.configDiagnosticsTitle', 'Triad config needs attention')}
                      </div>
                      {diagnostics.loadFailed ? (
                        <p className="mt-1">
                          {t(
                            'triad.shell.configLoadFailed',
                            'The saved Triad config could not be loaded; saving is disabled until the file is fixed.'
                          )}
                        </p>
                      ) : null}
                      {diagnostics.warnings.length > 0 ? (
                        <p className="mt-1">{diagnostics.warnings.join(' · ')}</p>
                      ) : null}
                    </div>
                  ) : null}
                  <Tabs value={view} onValueChange={setView} className="min-h-0 flex-1">
                    <TabsList className="shrink-0">
                      {TABS.map((value) => (
                        <TabsTrigger key={value} value={value}>
                          {value === 'flow'
                            ? t('triad.shell.viewFlow', 'Flow')
                            : value === 'discuss'
                              ? t('triad.shell.viewDiscuss', 'Discuss')
                              : t('triad.shell.viewRuns', 'Runs')}
                        </TabsTrigger>
                      ))}
                    </TabsList>
                    <TabsContent value="flow" className="flex min-h-0 flex-col">
                      <TriadWorkflowWorkbench
                        key={workbenchEpoch}
                        template={template}
                        onChangeTemplate={setTemplate}
                        onSaveAsPlaybook={() => setDialog({ kind: 'saveAs', template })}
                        projectId={project?.id}
                      />
                    </TabsContent>
                    <TabsContent value="discuss" className="flex min-h-0 flex-col">
                      <ScrollArea className="min-h-0 flex-1">
                        <TriadDiscussView {...discussProps} />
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
              </div>
            )}
          </div>
          {ready && isWide && configOpen ? (
            <div className="flex w-[320px] shrink-0 flex-col">
              <TriadConfigDrawer detectedAgents={agents} />
            </div>
          ) : null}
        </div>
      </div>
      {!isWide ? (
        <>
          <Sheet open={runsSheetOpen} onOpenChange={setRunsSheetOpen}>
            <SheetContent side="left" className={SHEET_CLASS}>
              <SheetHeader className="sr-only">
                <SheetTitle>
                  {view === 'flow'
                    ? t('triad.sidebar.title', 'Workflows')
                    : t('triad.sheet.runsTitle', 'Runs')}
                </SheetTitle>
                <SheetDescription>
                  {view === 'flow'
                    ? t('triad.sidebar.subtitle', 'Workflow templates and actions')
                    : t('triad.sheet.runsDescription', 'Run history and launcher')}
                </SheetDescription>
              </SheetHeader>
              {leftSidebar}
            </SheetContent>
          </Sheet>
          <Sheet open={configSheetOpen} onOpenChange={setConfigSheetOpen}>
            <SheetContent side="right" className={SHEET_CLASS}>
              <SheetHeader className="sr-only">
                <SheetTitle>{t('triad.sheet.configTitle', 'Configuration')}</SheetTitle>
                <SheetDescription>
                  {t('triad.sheet.configDescription', 'Triad roles, flow, and appearance')}
                </SheetDescription>
              </SheetHeader>
              <TriadConfigDrawer detectedAgents={agents} />
            </SheetContent>
          </Sheet>
        </>
      ) : null}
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
    </div>
  )
}
