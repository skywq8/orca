import { create } from 'zustand'
import { errorMessage } from '../../../../shared/errors/error-message'
import { reconcileSnapshotWithEvent } from '../../../../shared/triad-studio/triad-event-reconcile'
import type {
  TriadApproveGateInput,
  TriadCapabilityState,
  TriadCleanupArenaWorktreesInput,
  TriadCleanupArenaWorktreesResult,
  TriadGuardResult,
  TriadOpenInOrcaInput,
  TriadPersistedConfig,
  TriadRunRecord,
  TriadSelectArenaWinnerInput,
  TriadSnapshot,
  TriadStartArenaInput,
  TriadStartPipelineInput
} from '../../../../shared/triad-studio/triad-types'

type TriadStudioState = {
  triadModeOpen: boolean
  capabilities: TriadCapabilityState | null
  snapshot: TriadSnapshot | null
  loading: boolean
  error: string | null
  toggleTriadMode: () => void
  setTriadModeOpen: (open: boolean) => void
  refreshSnapshot: () => Promise<void>
  ensureSubscribed: () => () => void
  saveConfig: (config: TriadPersistedConfig) => Promise<TriadGuardResult<TriadPersistedConfig>>
  startPipeline: (input: TriadStartPipelineInput) => Promise<TriadGuardResult<TriadRunRecord>>
  approveGate: (input: TriadApproveGateInput) => Promise<TriadGuardResult<TriadRunRecord>>
  startArena: (input: TriadStartArenaInput) => Promise<TriadGuardResult<TriadRunRecord>>
  selectArenaWinner: (
    input: TriadSelectArenaWinnerInput
  ) => Promise<TriadGuardResult<TriadRunRecord>>
  cleanupArenaWorktrees: (
    input: TriadCleanupArenaWorktreesInput
  ) => Promise<TriadCleanupArenaWorktreesResult>
  cancelRun: (runId: string) => Promise<TriadGuardResult<TriadRunRecord>>
  openInOrca: (input: TriadOpenInOrcaInput) => Promise<TriadGuardResult>
}

let activeUnsubscribe: (() => void) | null = null
let subscriberCount = 0

export const useTriadStudioStore = create<TriadStudioState>((set, get) => ({
  triadModeOpen: false,
  capabilities: null,
  snapshot: null,
  loading: false,
  error: null,

  toggleTriadMode: () => set((state) => ({ triadModeOpen: !state.triadModeOpen })),
  setTriadModeOpen: (open) => set({ triadModeOpen: open }),

  refreshSnapshot: async () => {
    set({ loading: true, error: null })
    try {
      const capabilities = await window.api.triad.getCapabilities()
      if (!capabilities.supported) {
        set({ capabilities, snapshot: null, loading: false, error: null })
        return
      }
      const snapshot = await window.api.triad.getSnapshot()
      set({ capabilities, snapshot, loading: false, error: null })
    } catch (error) {
      set({
        loading: false,
        error: errorMessage(error)
      })
    }
  },

  ensureSubscribed: () => {
    subscriberCount += 1
    if (!activeUnsubscribe) {
      activeUnsubscribe = window.api.triad.onEvent((frame) => {
        const current = get().snapshot
        if (!current) {
          void get().refreshSnapshot()
          return
        }
        const reconciled = reconcileSnapshotWithEvent(current, frame)
        if (reconciled.needsResync) {
          void get().refreshSnapshot()
          return
        }
        set({ snapshot: reconciled.snapshot })
      })
    }
    let released = false
    return () => {
      if (released) {
        return
      }
      released = true
      subscriberCount = Math.max(0, subscriberCount - 1)
      if (subscriberCount === 0 && activeUnsubscribe) {
        activeUnsubscribe()
        activeUnsubscribe = null
      }
    }
  },

  saveConfig: (config) => window.api.triad.saveConfig(config),
  startPipeline: (input) => window.api.triad.startPipeline(input),
  approveGate: (input) => window.api.triad.approveGate(input),
  startArena: (input) => window.api.triad.startArena(input),
  selectArenaWinner: (input) => window.api.triad.selectArenaWinner(input),
  cleanupArenaWorktrees: (input) => window.api.triad.cleanupArenaWorktrees(input),
  cancelRun: (runId) => window.api.triad.cancelRun(runId),
  openInOrca: (input) => window.api.triad.openInOrca(input)
}))
