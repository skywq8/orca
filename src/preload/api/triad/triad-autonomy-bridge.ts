import { ipcRenderer } from 'electron'
import {
  TRIAD_AUTONOMY_IPC_CHANNELS,
  type TriadAutonomyPreloadApi
} from '../../../shared/triad-studio/triad-autonomy-channels'

export const triadAutonomyBridge: TriadAutonomyPreloadApi = {
  startAutonomy: (input) => ipcRenderer.invoke(TRIAD_AUTONOMY_IPC_CHANNELS.startAutonomy, input),
  pauseAutonomy: (input) => ipcRenderer.invoke(TRIAD_AUTONOMY_IPC_CHANNELS.pauseAutonomy, input),
  getAutonomyStatus: (input) =>
    ipcRenderer.invoke(TRIAD_AUTONOMY_IPC_CHANNELS.getAutonomyStatus, input)
}
