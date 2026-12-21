import type { TriadLiveEventFrame } from './triad-live-events'
import type { TriadGuardResult } from './triad-types'

export const TRIAD_MARK_MANUAL_NODE_COMPLETED_CHANNEL = 'triad:markManualNodeCompleted' as const

export type TriadMarkManualNodeCompletedInput = {
  runId: string
  nodeId: string
  summary?: string
  operationId?: string
  worktreeId?: string
}

export type TriadLivePreloadApi = {
  onLiveEvent: (listener: (frame: TriadLiveEventFrame) => void) => () => void
  markManualNodeCompleted: (input: TriadMarkManualNodeCompletedInput) => Promise<TriadGuardResult>
}
