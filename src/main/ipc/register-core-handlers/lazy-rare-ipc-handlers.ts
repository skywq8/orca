import type { Store } from '../../persistence/loading-store/store'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import { TRIAD_AUTONOMY_IPC_HANDLE_CHANNELS } from '../../../shared/triad-studio/triad-autonomy-channels'
import { TRIAD_IPC_HANDLE_CHANNELS } from '../../../shared/triad-studio/triad-channels'
import { TRIAD_DAG_RUN_IPC_HANDLE_CHANNELS } from '../../../shared/triad-studio/triad-dag-run-channels'
import { TRIAD_GROUP_IPC_HANDLE_CHANNELS } from '../../../shared/triad-studio/triad-group-contract'
import { TRIAD_MERGE_IPC_HANDLE_CHANNELS } from '../../../shared/triad-studio/triad-merge-contract'
import { TRIAD_PHASE2_IPC_HANDLE_CHANNELS } from '../../../shared/triad-studio/triad-phase2-channels'
import { TRIAD_PLAYBOOK_META_IPC_HANDLE_CHANNELS } from '../../../shared/triad-studio/triad-playbook-channels'
import { TRIAD_MARK_MANUAL_NODE_COMPLETED_CHANNEL } from '../../../shared/triad-studio/triad-live-bridge-contract'
import { registerLazyIpcHandleGroup } from '../lazy-ipc-handle-group'

export const NOTEBOOK_IPC_CHANNELS = [
  'notebook:listPythonEnvironments',
  'notebook:describePython',
  'notebook:startKernel',
  'notebook:installIpykernel',
  'notebook:createVenv',
  'notebook:execute',
  'notebook:interrupt',
  'notebook:shutdownKernel'
] as const

export const PET_IPC_CHANNELS = [
  'pet:import',
  'pet:importPetBundle',
  'pet:read',
  'pet:delete'
] as const

export const ORCA_UNINSTALL_IPC_CHANNELS = [
  'orcaUninstall:getPlan',
  'orcaUninstall:commitPlan',
  'orcaUninstall:runStep',
  'orcaUninstall:finish'
] as const

export const BITBUCKET_IPC_CHANNELS = [
  'bitbucket:connect',
  'bitbucket:disconnect',
  'bitbucket:status'
] as const

export const EXPORT_IPC_CHANNELS = ['export:html-to-pdf'] as const
export const FEEDBACK_IPC_CHANNELS = ['feedback:submit'] as const
export const LINK_PREVIEW_IPC_CHANNELS = ['linkPreview:get'] as const

export function registerLazyRareIpcHandlers(
  store: Store,
  rateLimits?: RateLimitService | null
): void {
  registerLazyIpcHandleGroup(ORCA_UNINSTALL_IPC_CHANNELS, async (ipc) => {
    const { registerOrcaUninstallHandlers } = await import('../orca-uninstall')
    registerOrcaUninstallHandlers(store, ipc)
  })
  registerLazyIpcHandleGroup(BITBUCKET_IPC_CHANNELS, async (ipc) => {
    const { registerBitbucketHandlers } = await import('../source-control/bitbucket')
    registerBitbucketHandlers(ipc)
  })
  registerLazyIpcHandleGroup(FEEDBACK_IPC_CHANNELS, async (ipc) => {
    const { registerFeedbackHandlers } = await import('../feedback/feedback')
    registerFeedbackHandlers(ipc)
  })
  registerLazyIpcHandleGroup(EXPORT_IPC_CHANNELS, async (ipc) => {
    const { registerExportHandlers } = await import('../export')
    registerExportHandlers(ipc)
  })
  registerLazyIpcHandleGroup(NOTEBOOK_IPC_CHANNELS, async (ipc) => {
    const { registerNotebookHandlers } = await import('../notebook')
    registerNotebookHandlers(store, ipc)
  })
  registerLazyIpcHandleGroup(PET_IPC_CHANNELS, async (ipc) => {
    const { registerPetHandlers } = await import('../pets/pet')
    registerPetHandlers(ipc)
  })
  registerLazyIpcHandleGroup(LINK_PREVIEW_IPC_CHANNELS, async (ipc) => {
    const { registerLinkPreviewHandlers } = await import('../link-preview')
    registerLinkPreviewHandlers(ipc)
  })
  registerLazyIpcHandleGroup(TRIAD_IPC_HANDLE_CHANNELS, async (ipc) => {
    const { registerDefaultTriadIpcHandlers } =
      await import('../../triad-studio/triad-ipc-handlers')
    await registerDefaultTriadIpcHandlers(ipc)
  })
  registerLazyIpcHandleGroup(TRIAD_PHASE2_IPC_HANDLE_CHANNELS, async (ipc) => {
    const { registerDefaultTriadPhase2IpcHandlers } =
      await import('../../triad-studio/triad-phase2-ipc-handlers')
    await registerDefaultTriadPhase2IpcHandlers(ipc)
  })
  registerLazyIpcHandleGroup([TRIAD_MARK_MANUAL_NODE_COMPLETED_CHANNEL], async (ipc) => {
    const { registerDefaultTriadLiveIpcHandlers } =
      await import('../../triad-studio/triad-live-ipc')
    await registerDefaultTriadLiveIpcHandlers(ipc)
  })
  registerLazyIpcHandleGroup(TRIAD_PLAYBOOK_META_IPC_HANDLE_CHANNELS, async (ipc) => {
    const { registerDefaultTriadPlaybookMetaIpcHandlers } =
      await import('../../triad-studio/triad-playbook-meta-ipc')
    await registerDefaultTriadPlaybookMetaIpcHandlers(ipc)
  })
  registerLazyIpcHandleGroup(TRIAD_DAG_RUN_IPC_HANDLE_CHANNELS, async (ipc) => {
    const { registerDefaultTriadDagRunIpcHandlers } =
      await import('../../triad-studio/triad-dag-run-ipc')
    await registerDefaultTriadDagRunIpcHandlers(ipc)
  })
  registerLazyIpcHandleGroup(TRIAD_GROUP_IPC_HANDLE_CHANNELS, async (ipc) => {
    const { registerDefaultTriadGroupIpcHandlers } =
      await import('../../triad-studio/triad-group-ipc')
    await registerDefaultTriadGroupIpcHandlers(ipc)
  })
  registerLazyIpcHandleGroup(TRIAD_MERGE_IPC_HANDLE_CHANNELS, async (ipc) => {
    const { registerDefaultTriadMergeIpcHandlers } =
      await import('../../triad-studio/triad-group-merge-ipc')
    await registerDefaultTriadMergeIpcHandlers(ipc)
  })
  registerLazyIpcHandleGroup(TRIAD_AUTONOMY_IPC_HANDLE_CHANNELS, async (ipc) => {
    const { registerDefaultTriadAutonomyIpcHandlers } =
      await import('../../triad-studio/triad-autonomy-ipc')
    await registerDefaultTriadAutonomyIpcHandlers(ipc, rateLimits)
  })
}
