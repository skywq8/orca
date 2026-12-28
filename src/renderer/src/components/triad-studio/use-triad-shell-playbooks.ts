import { useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useTriadPhase2Store } from '@/store/triad-studio/triad-phase2-store'
import { useTriadPlaybookMetaStore } from '@/store/triad-studio/triad-playbook-meta-store'
import { errorMessage } from '../../../../shared/errors/error-message'
import * as dag from '../../../../shared/triad-studio/triad-dag-contract'
import * as playbookMeta from '../../../../shared/triad-studio/triad-playbook-meta'
import { createTriadBuiltinWorkflowTemplates } from '../../../../shared/triad-studio/triad-workflow-templates'

type Dag = dag.TriadDagTemplate
type Meta = playbookMeta.TriadPlaybookMeta

export type TriadPlaybookDialogState = {
  kind: 'edit' | 'export' | 'import' | 'saveAs'
  template: Dag | undefined
}

type UseTriadShellPlaybooksOptions = {
  template: Dag
  projectId: string | undefined
  playbookPool: readonly Dag[]
  bindPlaybookToProject: (templateId: string, projectId: string) => Promise<string | null>
  onSelectTemplate: (next: Dag) => void
  onUpdateTemplate: (updater: (cur: Dag) => Dag) => void
}

const newId = () => `workflow-${Date.now().toString(36)}`

const unwrap = <T>(result: { ok: true; value: T } | { ok: false; message: string }): T => {
  if (!result.ok) {
    throw new Error(result.message)
  }
  return result.value
}

export const createInitialTriadTemplate = (): Dag =>
  createTriadBuiltinWorkflowTemplates()[0] ?? dag.createDefaultTriadDagTemplate()

export function useTriadShellPlaybooks({
  template,
  projectId,
  playbookPool,
  bindPlaybookToProject,
  onSelectTemplate,
  onUpdateTemplate
}: UseTriadShellPlaybooksOptions) {
  const t = useTranslate()
  const metaMap = useTriadPlaybookMetaStore((s) => s.metaMap)
  const savePlaybookMeta = useTriadPlaybookMetaStore((s) => s.savePlaybookMeta)
  const [dialog, setDialog] = useState<TriadPlaybookDialogState | null>(null)
  const [pendingBindProjectId, setPendingBindProjectId] = useState<string | null>(null)
  const [shellError, setShellError] = useState<string | null>(null)

  const persistNew = async (src: Dag, name: string, meta?: Meta, keepDefault = false) => {
    const duplicated = unwrap(
      playbookMeta.duplicateTriadPlaybook(src, newId(), name, meta, Date.now())
    )
    const saved = unwrap(await useTriadPhase2Store.getState().saveTemplate(duplicated.template))
    const nextMeta =
      keepDefault && meta?.isDefault ? { ...duplicated.meta, isDefault: true } : duplicated.meta
    unwrap(await savePlaybookMeta({ templateId: saved.id, meta: nextMeta }))
    return saved
  }

  const blank = (): Dag => ({
    version: 1,
    id: newId(),
    name: t('triad.sidebar.newFlowName', 'New workflow'),
    maxConcurrency: 1,
    nodes: []
  })

  const setDefault = (id: string) =>
    void savePlaybookMeta({ templateId: id, meta: { ...metaMap[id], isDefault: true } })

  const duplicate = (source: Dag) =>
    void persistNew(
      source,
      t('triad.playbook.copyName', '{{name}} (copy)', { name: source.name }),
      metaMap[source.id]
    ).then(
      (saved) => {
        setShellError(null)
        onSelectTemplate(saved)
      },
      (error: unknown) => setShellError(errorMessage(error))
    )

  const savePlaybook = async (next: Dag, meta?: Meta) => {
    if (dialog?.kind === 'saveAs') {
      const saved = await persistNew(next, next.name, meta, true)
      if (pendingBindProjectId !== null && pendingBindProjectId === projectId) {
        const targetProjectId = pendingBindProjectId
        setPendingBindProjectId(null)
        await bindPlaybookToProject(saved.id, targetProjectId)
      }
      onSelectTemplate(saved)
      return
    }
    const saved = unwrap(await useTriadPhase2Store.getState().saveTemplate(next))
    unwrap(await savePlaybookMeta({ templateId: saved.id, meta }))
    onUpdateTemplate((cur) => (cur.id === saved.id ? saved : cur))
  }

  const onImport = async (doc: playbookMeta.TriadPlaybookDocument) =>
    onSelectTemplate(await persistNew(doc.template, doc.template.name, doc.meta))

  const onDeleteTemplate = async (templateId: string) => {
    if ((await useTriadPhase2Store.getState().deleteTemplate(templateId)).ok) {
      await useTriadPlaybookMetaStore.getState().deletePlaybookMeta(templateId)
      if (template.id === templateId) {
        onSelectTemplate(createInitialTriadTemplate())
      }
    }
  }

  const applyBound = (id: string) => {
    const found = playbookPool.find((item) => item.id === id)
    if (projectId && found) {
      void bindPlaybookToProject(id, projectId).then(
        (err) => err === null && onSelectTemplate(found)
      )
    }
  }

  const startNewProjectTeam = (targetProjectId: string, dismissBootstrapBar: () => void) => {
    setPendingBindProjectId(targetProjectId)
    dismissBootstrapBar()
    onSelectTemplate(blank())
  }

  const onDialogOpenChange = (open: boolean) => {
    if (!open) {
      setDialog(null)
      setPendingBindProjectId(null)
    }
  }

  const dialogProps = {
    open: dialog !== null,
    mode:
      dialog?.kind === 'edit' || dialog?.kind === 'saveAs'
        ? ('edit-meta' as const)
        : ('import-export' as const),
    template: dialog?.template,
    meta: dialog?.template === undefined ? undefined : metaMap[dialog.template.id],
    initialPage: dialog?.kind === 'import' ? ('import' as const) : ('export' as const),
    onOpenChange: onDialogOpenChange,
    onSave: savePlaybook,
    onImport
  }

  return {
    dialogProps,
    setDialog,
    shellError,
    applyBound,
    startNewProjectTeam,
    sidebarHandlers: {
      onNewTemplate: () => onSelectTemplate(blank()),
      onDuplicateTemplate: duplicate,
      onEditPlaybook: (target: Dag) => setDialog({ kind: 'edit', template: target }),
      onExportPlaybook: (target: Dag) => setDialog({ kind: 'export', template: target }),
      onImportPlaybook: () => setDialog({ kind: 'import', template: undefined }),
      onSetDefaultPlaybook: setDefault,
      onDeleteTemplate
    }
  }
}
