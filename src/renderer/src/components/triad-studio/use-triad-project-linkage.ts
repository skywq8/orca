import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  createDefaultTriadDagTemplate,
  type TriadDagTemplate
} from '../../../../shared/triad-studio/triad-dag-contract'
import {
  buildBoundPlaybookMetaUpdate,
  buildUnboundPlaybookMetaUpdate,
  findTriadBoundPlaybookId,
  resolveTriadProjectPlaybookId,
  TRIAD_PLAYBOOK_MAX_BOUND_PROJECTS,
  TRIAD_PROJECT_ID_MAX_LENGTH
} from '../../../../shared/triad-studio/triad-project-binding'
import { createTriadBuiltinWorkflowTemplates } from '../../../../shared/triad-studio/triad-workflow-templates'
import type { AddRepoDialogEntryRequest } from '@/components/sidebar/project-admission/dialog/add-repo-dialog-types'
import type {
  AddRepoDialogHostedController,
  FolderHandoff
} from '@/components/sidebar/project-admission/host-selection/use-add-repo-hosted-controller'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { useTriadPhase2Store } from '@/store/triad-studio/triad-phase2-store'
import { useTriadPlaybookMetaStore } from '@/store/triad-studio/triad-playbook-meta-store'
import { useTriadStudioStore } from '@/store/triad-studio/triad-studio-store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  buildNewOrcaComposerModalData,
  buildTriadProjectOptions,
  mergeTriadPlaybookPool,
  resolveSelectedTriadProject
} from './triad-studio-selectors'

type PendingNewChat = {
  activeWorktreeId: string | null
  activePendingCreationId: string | null
  activeModalSeen: boolean
}

export type TriadProjectLinkageOptions = {
  onApplyTemplate: (template: TriadDagTemplate) => void
}

export function useTriadProjectLinkage({ onApplyTemplate }: TriadProjectLinkageOptions) {
  const t = useTranslate()
  const repos = useAppStoreKey('repos')
  const folderWorkspaces = useAppStoreKey('folderWorkspaces')
  const activeRepoId = useAppStoreKey('activeRepoId')
  const activeWorktreeId = useAppStoreKey('activeWorktreeId')
  const activePendingCreationId = useAppStoreKey('activePendingCreationId')
  const activeModal = useAppStoreKey('activeModal')
  const savedTemplates = useTriadPhase2Store((s) => s.templates)
  const metaMap = useTriadPlaybookMetaStore((s) => s.metaMap)
  const savePlaybookMeta = useTriadPlaybookMetaStore((s) => s.savePlaybookMeta)
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null)
  const [addProjectOpen, setAddProjectOpen] = useState(false)
  const [addProjectMounted, setAddProjectMounted] = useState(false)
  const [addProjectEntryRequest, setAddProjectEntryRequest] =
    useState<AddRepoDialogEntryRequest | null>(null)
  const [newlyAddedProjectIds, setNewlyAddedProjectIds] = useState<string[]>([])
  const [dismissedProjectIds, setDismissedProjectIds] = useState<string[]>([])
  const [bindError, setBindError] = useState<string | null>(null)
  const awaitNewChatRef = useRef<PendingNewChat | null>(null)
  const appliedPlaybookRef = useRef<string | null>(null)

  const projects = useMemo(
    () => buildTriadProjectOptions(repos, folderWorkspaces),
    [folderWorkspaces, repos]
  )
  const selectedProject = resolveSelectedTriadProject(projects, selectedProjectId, activeRepoId)
  const selectedProjectIdResolved = selectedProject?.id
  const builtinTemplates = useMemo(
    () => [createDefaultTriadDagTemplate(), ...createTriadBuiltinWorkflowTemplates()],
    []
  )
  const playbookPool = mergeTriadPlaybookPool(builtinTemplates, savedTemplates)
  const availableIds = playbookPool.map((template) => template.id)
  const boundPlaybookId =
    selectedProjectIdResolved === undefined
      ? undefined
      : findTriadBoundPlaybookId(metaMap, selectedProjectIdResolved, availableIds)
  const resolvedPlaybookId = resolveTriadProjectPlaybookId(
    metaMap,
    selectedProjectIdResolved,
    availableIds
  )

  useEffect(() => {
    if (resolvedPlaybookId === undefined) {
      appliedPlaybookRef.current =
        selectedProjectIdResolved === undefined ? null : `${selectedProjectIdResolved}:`
      return
    }
    const key = `${selectedProjectIdResolved ?? ''}:${resolvedPlaybookId}`
    if (appliedPlaybookRef.current === key) {
      return
    }
    const found = playbookPool.find((template) => template.id === resolvedPlaybookId)
    if (found === undefined) {
      return
    }
    appliedPlaybookRef.current = key
    onApplyTemplate(found)
  }, [onApplyTemplate, playbookPool, resolvedPlaybookId, selectedProjectIdResolved])

  useEffect(() => {
    const pending = awaitNewChatRef.current
    if (pending === null) {
      return
    }
    if (activeModal === 'new-workspace-composer') {
      pending.activeModalSeen = true
    }
    if (!pending.activeModalSeen) {
      return
    }
    const worktreeChanged =
      activeWorktreeId !== null && activeWorktreeId !== pending.activeWorktreeId
    const pendingChanged =
      activePendingCreationId !== null &&
      activePendingCreationId !== pending.activePendingCreationId
    if (worktreeChanged || pendingChanged) {
      awaitNewChatRef.current = null
      useTriadStudioStore.getState().setTriadModeOpen(false)
      return
    }
    if (activeModal !== 'new-workspace-composer') {
      awaitNewChatRef.current = null
    }
  }, [activeModal, activePendingCreationId, activeWorktreeId])

  const selectProject = useCallback(
    (projectId: string, syncOrca = true): void => {
      setSelectedProjectId(projectId)
      setBindError(null)
      if (!syncOrca) {
        return
      }
      const target = projects.find((project) => project.id === projectId)
      if (target === undefined) {
        return
      }
      if (target.source === 'folder-workspace') {
        appStoreActions.setActiveFolderWorkspace(target.id, target.executionHostId ?? undefined)
        return
      }
      appStoreActions.setActiveRepo(target.id)
    },
    [projects]
  )

  const handleProjectAdded = useCallback(
    (projectId: string): void => {
      setAddProjectOpen(false)
      selectProject(projectId, false)
      setNewlyAddedProjectIds((ids) => (ids.includes(projectId) ? ids : [...ids, projectId]))
    },
    [selectProject]
  )

  const handleAddProjectCloseAutoFocus = useCallback((event: Event): void => {
    event.preventDefault()
  }, [])

  const openAddProjectRequest = useCallback((request: AddRepoDialogEntryRequest): void => {
    setAddProjectEntryRequest(request)
    setAddProjectMounted(true)
    setAddProjectOpen(true)
  }, [])

  const folderHandoff: FolderHandoff = {
    onProjectAdded: handleProjectAdded,
    onCloseAutoFocus: handleAddProjectCloseAutoFocus,
    onPendingChange: () => undefined
  }
  const addProjectController: AddRepoDialogHostedController = {
    open: addProjectOpen,
    onOpenChange: setAddProjectOpen,
    entryRequest: addProjectEntryRequest,
    onProjectAdded: handleProjectAdded,
    folderHandoff,
    onCloseAutoFocus: handleAddProjectCloseAutoFocus
  }

  const openNewOrcaChat = useCallback((): void => {
    awaitNewChatRef.current = {
      activeWorktreeId,
      activePendingCreationId,
      activeModalSeen: false
    }
    appStoreActions.openModal('new-workspace-composer', {
      ...buildNewOrcaComposerModalData(selectedProject)
    })
  }, [activePendingCreationId, activeWorktreeId, selectedProject])

  const bindPlaybookToProject = useCallback(
    async (templateId: string, projectId: string): Promise<string | null> => {
      const id = projectId.trim()
      if (id.length === 0) {
        const msg = t('triad.binding.errorInvalidProject', 'Project id is required.')
        setBindError(msg)
        return msg
      }
      if (id.length > TRIAD_PROJECT_ID_MAX_LENGTH) {
        const msg = t(
          'triad.binding.errorProjectIdTooLong',
          'Project ids must be at most {{max}} characters.',
          { max: TRIAD_PROJECT_ID_MAX_LENGTH }
        )
        setBindError(msg)
        return msg
      }
      const meta = useTriadPlaybookMetaStore.getState().metaMap[templateId]
      const bound = meta?.boundProjectIds ?? []
      if (!bound.includes(id) && bound.length >= TRIAD_PLAYBOOK_MAX_BOUND_PROJECTS) {
        const msg = t(
          'triad.binding.errorTooManyProjects',
          'A playbook can be bound to at most {{max}} projects.',
          { max: TRIAD_PLAYBOOK_MAX_BOUND_PROJECTS }
        )
        setBindError(msg)
        return msg
      }
      const result = await savePlaybookMeta({
        templateId,
        meta: buildBoundPlaybookMetaUpdate(meta, id)
      })
      const msg = result.ok ? null : `${result.code}: ${result.message}`
      setBindError(msg)
      return msg
    },
    [savePlaybookMeta, t]
  )

  const unbindPlaybookFromProject = useCallback(
    async (templateId: string, projectId: string): Promise<string | null> => {
      const meta = useTriadPlaybookMetaStore.getState().metaMap[templateId]
      const result = await savePlaybookMeta({
        templateId,
        meta: buildUnboundPlaybookMetaUpdate(meta, projectId)
      })
      return result.ok ? null : `${result.code}: ${result.message}`
    },
    [savePlaybookMeta]
  )

  const showBootstrapBar =
    selectedProject !== null &&
    boundPlaybookId === undefined &&
    (!dismissedProjectIds.includes(selectedProject.id) ||
      newlyAddedProjectIds.includes(selectedProject.id))

  const dismissBootstrapBar = useCallback((): void => {
    if (selectedProject === null) {
      return
    }
    const id = selectedProject.id
    setBindError(null)
    setDismissedProjectIds((ids) => (ids.includes(id) ? ids : [...ids, id]))
    setNewlyAddedProjectIds((ids) => ids.filter((item) => item !== id))
  }, [selectedProject])

  return {
    projects,
    selectedProject,
    selectProject,
    boundPlaybookId,
    playbookPool,
    bindError,
    bindPlaybookToProject,
    unbindPlaybookFromProject,
    openNewOrcaChat,
    openAddProjectRequest,
    addProjectController,
    addProjectMounted,
    showBootstrapBar,
    dismissBootstrapBar
  }
}
