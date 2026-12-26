import { ipcRenderer } from 'electron'
import { TRIAD_GROUP_IPC_CHANNELS } from '../../../shared/triad-studio/triad-group-contract'
import type { TriadGroupsPreloadApi } from '../../../shared/triad-studio/triad-group-preload-types'

export const triadGroupsApi: TriadGroupsPreloadApi = {
  listGroups: (input) => ipcRenderer.invoke(TRIAD_GROUP_IPC_CHANNELS.listGroups, input),
  saveGroup: (input) => ipcRenderer.invoke(TRIAD_GROUP_IPC_CHANNELS.saveGroup, input),
  deleteGroup: (input) => ipcRenderer.invoke(TRIAD_GROUP_IPC_CHANNELS.deleteGroup, input),
  startGroup: (input) => ipcRenderer.invoke(TRIAD_GROUP_IPC_CHANNELS.startGroup, input),
  cancelGroup: (input) => ipcRenderer.invoke(TRIAD_GROUP_IPC_CHANNELS.cancelGroup, input),
  auditGroupScope: (input) => ipcRenderer.invoke(TRIAD_GROUP_IPC_CHANNELS.auditGroupScope, input),
  listGroupDiffs: (input) => ipcRenderer.invoke(TRIAD_GROUP_IPC_CHANNELS.listGroupDiffs, input)
}
