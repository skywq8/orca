import { useEffect, useMemo, useState } from 'react'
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
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTriadPhase2Store } from '@/store/triad-studio/triad-phase2-store'
import { useTriadStudioStore } from '@/store/triad-studio/triad-studio-store'
import {
  TRIAD_DAG_MAX_NODES,
  createDefaultTriadDagTemplate,
  type TriadDagTemplate
} from '../../../../shared/triad-studio/triad-dag-contract'
import { createTriadBuiltinWorkflowTemplates } from '../../../../shared/triad-studio/triad-workflow-templates'
import { TriadArenaStage } from './TriadArenaStage'
import { TriadConfigDrawer } from './TriadConfigDrawer'
import { TriadDiscussView } from './TriadDiscussView'
import { TriadDotWave } from './TriadDotWave'
import { TriadPipelineStage } from './TriadPipelineStage'
import { TriadRunSidebar } from './TriadRunSidebar'
import { TriadTopbar } from './TriadTopbar'
import { TriadWorkflowSidebar } from './TriadWorkflowSidebar'
import { TriadWorkflowWorkbench } from './TriadWorkflowWorkbench'
import { mergeTriadDetectedAgents } from './triad-flow-mapper'
import { buildTriadProjectOptions, resolveSelectedTriadProject } from './triad-studio-selectors'

const WIDE_QUERY = '(min-width: 80rem)'
const SHEET_CLASS = 'w-[340px] max-w-[92vw]'
const TABS = ['flow', 'discuss', 'runs'] as const

function addWorkflowNode(template: TriadDagTemplate, t: Translate): TriadDagTemplate {
  if (template.nodes.length >= TRIAD_DAG_MAX_NODES) {
    return template
  }
  let index = template.nodes.length + 1
  while (template.nodes.some((node) => node.id === `node-${index}`)) {
    index += 1
  }
  const label = t('triad.dag.nodeHeading', 'Node {{index}}', { index })
  return {
    ...template,
    nodes: [
      ...template.nodes,
      { id: `node-${index}`, label, kind: 'agent', dependsOn: [], worktreePolicy: 'isolated' }
    ]
  }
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
  const isWide = useMediaQuery(WIDE_QUERY)
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null)
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null)
  const [configOpen, setConfigOpen] = useState(false)
  const [runsSheetOpen, setRunsSheetOpen] = useState(false)
  const [configSheetOpen, setConfigSheetOpen] = useState(false)
  const [view, setView] = useState<string>('flow')
  const [template, setTemplate] = useState<TriadDagTemplate>(
    () => createTriadBuiltinWorkflowTemplates()[0] ?? createDefaultTriadDagTemplate()
  )

  useEffect(() => {
    const unsubscribe = ensureSubscribed()
    void refreshSnapshot()
    return unsubscribe
  }, [ensureSubscribed, refreshSnapshot])

  useEffect(() => {
    const unsubscribeLive = subscribeLiveEvents()
    return unsubscribeLive
  }, [subscribeLiveEvents])

  const projects = useMemo(
    () => buildTriadProjectOptions(repos, folderWorkspaces),
    [repos, folderWorkspaces]
  )
  const selectedProject = resolveSelectedTriadProject(projects, selectedProjectId, activeRepoId)
  const detectedAgents = useMemo(
    () => mergeTriadDetectedAgents(detectedAgentIds, snapshot?.detectedAgents),
    [detectedAgentIds, snapshot?.detectedAgents]
  )
  const roles = snapshot?.config.roles ?? null
  const diagnostics = snapshot?.configDiagnostics
  const runs = snapshot?.runs ?? []
  const selectedRun =
    runs.find((run) => run.id === selectedRunId) ??
    runs.find((run) => run.id === snapshot?.activeRunId) ??
    [...runs].sort((a, b) => b.createdAt - a.createdAt)[0] ??
    null
  const ready = !loading && capabilities?.supported !== false && !error

  const handleSelectRun = (runId: string): void => {
    setSelectedRunId(runId)
    setRunsSheetOpen(false)
  }
  const handleToggleConfig = (): void => {
    if (isWide) {
      setConfigOpen((open) => !open)
    } else {
      setConfigSheetOpen(true)
    }
  }
  const handleSelectTemplate = (next: TriadDagTemplate): void => {
    setTemplate(next)
    setView('flow')
    resetDagStates()
  }
  const handleAddNode = (): void => setTemplate((current) => addWorkflowNode(current, t))
  const handleNewTemplate = (): void => {
    setTemplate({
      version: 1,
      id: `workflow-${Date.now().toString(36)}`,
      name: t('triad.sidebar.newFlowName', 'New workflow'),
      maxConcurrency: 1,
      nodes: []
    })
    setView('flow')
    resetDagStates()
  }
  const handleDeleteTemplate = async (templateId: string): Promise<void> => {
    const result = await deleteTemplate(templateId)
    if (!result.ok || template.id !== templateId) {
      return
    }
    setTemplate(createTriadBuiltinWorkflowTemplates()[0] ?? createDefaultTriadDagTemplate())
    resetDagStates()
  }
  const handleSwitchView = (next: string): void => {
    setView(next === 'dag' ? 'flow' : next)
  }
  const tabLabels: Record<string, string> = {
    flow: t('triad.shell.viewFlow', 'Flow'),
    discuss: t('triad.shell.viewDiscuss', 'Discuss'),
    runs: t('triad.shell.viewRuns', 'Runs'),
    dag: t('triad.shell.viewDag', 'DAG')
  }

  const leftSidebar =
    view === 'flow' ? (
      <TriadWorkflowSidebar
        template={template}
        detectedAgents={detectedAgents}
        onSelectTemplate={handleSelectTemplate}
        onAddNode={handleAddNode}
        onNewTemplate={handleNewTemplate}
        onDeleteTemplate={(templateId) => void handleDeleteTemplate(templateId)}
      />
    ) : (
      <TriadRunSidebar
        selectedProject={selectedProject}
        detectedAgents={detectedAgents}
        selectedRunId={selectedRun?.id ?? null}
        onSelectRun={handleSelectRun}
      />
    )
  const mainClass =
    view === 'flow'
      ? 'mx-auto flex w-full min-w-0 flex-col gap-4 p-4'
      : 'mx-auto flex w-full max-w-5xl flex-col gap-4 p-4'

  return (
    <div
      data-triad-studio-shell=""
      className="absolute inset-0 z-20 flex overflow-hidden bg-triad-bg text-triad-text-1"
    >
      {snapshot?.config.dotWaveEnabled !== false ? <TriadDotWave /> : null}
      <div className="relative z-10 flex min-h-0 min-w-0 flex-1 flex-col">
        <TriadTopbar
          projects={projects}
          selectedProject={selectedProject}
          onSelectProject={setSelectedProjectId}
          configOpen={isWide ? configOpen : configSheetOpen}
          onToggleConfig={handleToggleConfig}
          onOpenRunSidebar={() => setRunsSheetOpen(true)}
        />
        <div className="flex min-h-0 flex-1">
          {ready && isWide ? (
            <div className="flex w-[280px] shrink-0 flex-col">{leftSidebar}</div>
          ) : null}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            {loading ? (
              <div className="flex flex-1 items-center justify-center p-6">
                <p className="rounded-lg border border-triad-border bg-triad-raised px-6 py-5 text-sm text-triad-text-2">
                  {t('triad.shell.loading', 'Loading Triad Studio state...')}
                </p>
              </div>
            ) : capabilities?.supported === false ? (
              <div className="flex flex-1 items-center justify-center p-6">
                <div className="max-w-md rounded-lg border border-triad-border bg-triad-raised p-6">
                  <h2 className="text-sm font-semibold text-triad-text-1">
                    {t('triad.shell.desktopOnlyTitle', 'Desktop Only')}
                  </h2>
                  <p className="mt-2 text-xs text-triad-text-2">
                    {t(
                      'triad.shell.desktopOnlyBody',
                      'Triad Mode requires the Orca desktop app to orchestrate local worktrees and agent sessions.'
                    )}
                  </p>
                </div>
              </div>
            ) : error ? (
              <div className="flex flex-1 items-center justify-center p-6">
                <div className="max-w-md rounded-lg border border-triad-border bg-triad-raised p-6">
                  <h2 className="text-sm font-semibold text-triad-text-1">
                    {t('triad.shell.errorTitle', 'Failed to load Triad Studio')}
                  </h2>
                  <p className="mt-2 text-xs break-words text-triad-text-2">{error}</p>
                  <Button
                    size="sm"
                    variant="outline"
                    className="mt-4"
                    onClick={() => void refreshSnapshot()}
                  >
                    {t('triad.shell.retry', 'Retry')}
                  </Button>
                </div>
              </div>
            ) : (
              <ScrollArea className="min-h-0 flex-1">
                <main className={mainClass}>
                  {diagnostics && (diagnostics.loadFailed || diagnostics.warnings.length > 0) ? (
                    <div
                      role="alert"
                      data-triad-config-diagnostics=""
                      className="rounded-md border border-triad-ember/60 triad-panel-frost bg-triad-surface/95 p-3 text-xs text-triad-text-2"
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
                        <ul className="mt-1 list-disc space-y-1 pl-4">
                          {diagnostics.warnings.map((warning, index) => (
                            <li key={`${index}:${warning}`}>{warning}</li>
                          ))}
                        </ul>
                      ) : null}
                    </div>
                  ) : null}
                  <Tabs value={view} onValueChange={setView}>
                    <TabsList>
                      {TABS.map((value) => (
                        <TabsTrigger key={value} value={value}>
                          {tabLabels[value]}
                        </TabsTrigger>
                      ))}
                    </TabsList>
                    <TabsContent value="flow">
                      <TriadWorkflowWorkbench
                        key={template.id}
                        template={template}
                        onChangeTemplate={setTemplate}
                        onAddNode={handleAddNode}
                      />
                    </TabsContent>
                    <TabsContent value="discuss">
                      <TriadDiscussView
                        selectedProject={selectedProject}
                        detectedAgents={detectedAgents}
                      />
                    </TabsContent>
                    <TabsContent value="runs">
                      {selectedRun?.mode === 'arena' ? (
                        <TriadArenaStage run={selectedRun} />
                      ) : (
                        <TriadPipelineStage
                          run={selectedRun}
                          roles={roles}
                          onSwitchView={handleSwitchView}
                        />
                      )}
                    </TabsContent>
                  </Tabs>
                </main>
              </ScrollArea>
            )}
          </div>
          {ready && isWide && configOpen ? (
            <div className="flex w-[320px] shrink-0 flex-col">
              <TriadConfigDrawer detectedAgents={detectedAgents} />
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
              <TriadConfigDrawer detectedAgents={detectedAgents} />
            </SheetContent>
          </Sheet>
        </>
      ) : null}
    </div>
  )
}
