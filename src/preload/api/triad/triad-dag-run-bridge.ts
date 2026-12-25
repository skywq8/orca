import { ipcRenderer } from 'electron'
import {
  TRIAD_DAG_RUN_IPC_CHANNELS,
  type TriadDagRunPreloadApi
} from '../../../shared/triad-studio/triad-dag-run-channels'

export const triadDagRunApi: TriadDagRunPreloadApi = {
  listDagRuns: (input) => ipcRenderer.invoke(TRIAD_DAG_RUN_IPC_CHANNELS.listDagRuns, input),
  saveDagRun: (input) => ipcRenderer.invoke(TRIAD_DAG_RUN_IPC_CHANNELS.saveDagRun, input),
  deleteDagRun: (input) => ipcRenderer.invoke(TRIAD_DAG_RUN_IPC_CHANNELS.deleteDagRun, input),
  getWorktreeDiffSummary: (input) =>
    ipcRenderer.invoke(TRIAD_DAG_RUN_IPC_CHANNELS.getWorktreeDiffSummary, input)
}
