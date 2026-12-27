import { ipcRenderer } from 'electron'
import {
  TRIAD_MERGE_IPC_CHANNELS,
  type TriadMergePreloadApi
} from '../../../shared/triad-studio/triad-merge-contract'

export const triadMergeBridge: TriadMergePreloadApi = {
  previewBigMerge: (input) => ipcRenderer.invoke(TRIAD_MERGE_IPC_CHANNELS.previewBigMerge, input),
  executeBigMerge: (input) => ipcRenderer.invoke(TRIAD_MERGE_IPC_CHANNELS.executeBigMerge, input),
  completeBigMerge: (input) => ipcRenderer.invoke(TRIAD_MERGE_IPC_CHANNELS.completeBigMerge, input),
  abortBigMerge: (input) => ipcRenderer.invoke(TRIAD_MERGE_IPC_CHANNELS.abortBigMerge, input)
}
