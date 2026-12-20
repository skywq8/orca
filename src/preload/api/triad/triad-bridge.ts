import { ipcRenderer } from 'electron'
import {
  TRIAD_EVENT_CHANNEL,
  TRIAD_IPC_CHANNELS
} from '../../../shared/triad-studio/triad-channels'
import type {
  TriadCapabilityState,
  TriadCleanupArenaWorktreesResult,
  TriadEventFrame,
  TriadGuardResult,
  TriadPersistedConfig,
  TriadPreloadApi,
  TriadRunRecord,
  TriadSnapshot
} from '../../../shared/triad-studio/triad-types'

function isEventFrame(payload: unknown): payload is TriadEventFrame {
  return (
    payload !== null &&
    typeof payload === 'object' &&
    'kind' in payload &&
    'seq' in payload &&
    typeof payload.seq === 'number' &&
    'timestamp' in payload &&
    typeof payload.timestamp === 'number'
  )
}

export const triadApi: TriadPreloadApi = {
  getCapabilities: (): Promise<TriadCapabilityState> =>
    ipcRenderer.invoke(TRIAD_IPC_CHANNELS.getCapabilities),
  getSnapshot: (): Promise<TriadSnapshot> => ipcRenderer.invoke(TRIAD_IPC_CHANNELS.getSnapshot),
  saveConfig: (config): Promise<TriadGuardResult<TriadPersistedConfig>> =>
    ipcRenderer.invoke(TRIAD_IPC_CHANNELS.saveConfig, config),
  startPipeline: (input): Promise<TriadGuardResult<TriadRunRecord>> =>
    ipcRenderer.invoke(TRIAD_IPC_CHANNELS.startPipeline, input),
  approveGate: (input): Promise<TriadGuardResult<TriadRunRecord>> =>
    ipcRenderer.invoke(TRIAD_IPC_CHANNELS.approveGate, input),
  startArena: (input): Promise<TriadGuardResult<TriadRunRecord>> =>
    ipcRenderer.invoke(TRIAD_IPC_CHANNELS.startArena, input),
  selectArenaWinner: (input): Promise<TriadGuardResult<TriadRunRecord>> =>
    ipcRenderer.invoke(TRIAD_IPC_CHANNELS.selectArenaWinner, input),
  cleanupArenaWorktrees: (input): Promise<TriadCleanupArenaWorktreesResult> =>
    ipcRenderer.invoke(TRIAD_IPC_CHANNELS.cleanupArenaWorktrees, input),
  cancelRun: (runId): Promise<TriadGuardResult<TriadRunRecord>> =>
    ipcRenderer.invoke(TRIAD_IPC_CHANNELS.cancelRun, runId),
  openInOrca: (input): Promise<TriadGuardResult> =>
    ipcRenderer.invoke(TRIAD_IPC_CHANNELS.openInOrca, input),
  onEvent: (listener: (frame: TriadEventFrame) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: unknown): void => {
      if (isEventFrame(payload)) {
        listener(payload)
      }
    }
    ipcRenderer.on(TRIAD_EVENT_CHANNEL, handler)
    return () => {
      ipcRenderer.removeListener(TRIAD_EVENT_CHANNEL, handler)
    }
  }
}
