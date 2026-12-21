import { ipcRenderer } from 'electron'
import {
  TRIAD_LIVE_EVENT_CHANNEL,
  isTriadLiveEventFrame
} from '../../../shared/triad-studio/triad-live-events'
import type { TriadLiveEventFrame } from '../../../shared/triad-studio/triad-live-events'
import {
  TRIAD_MARK_MANUAL_NODE_COMPLETED_CHANNEL,
  type TriadLivePreloadApi
} from '../../../shared/triad-studio/triad-live-bridge-contract'

export const triadLiveApi: TriadLivePreloadApi = {
  onLiveEvent: (listener: (frame: TriadLiveEventFrame) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: unknown): void => {
      if (!isTriadLiveEventFrame(payload)) {
        return
      }
      if (
        payload.kind === 'thread-reply-appended' &&
        payload.message.threadId !== payload.threadId
      ) {
        return
      }
      listener(payload)
    }
    ipcRenderer.on(TRIAD_LIVE_EVENT_CHANNEL, handler)
    return () => {
      ipcRenderer.removeListener(TRIAD_LIVE_EVENT_CHANNEL, handler)
    }
  },
  markManualNodeCompleted: (input) =>
    ipcRenderer.invoke(TRIAD_MARK_MANUAL_NODE_COMPLETED_CHANNEL, input)
}
