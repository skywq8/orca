import { create } from 'zustand'
import type {
  TriadDagRunListResult,
  TriadWorktreeDiffSummary
} from '../../../../shared/triad-studio/triad-dag-run-channels'
import {
  upsertTriadDagRunHistory,
  type DagRunGuardResult,
  type TriadDagRunRecord
} from '../../../../shared/triad-studio/triad-dag-run-history'
import { triadDesktopOnlyMessage } from './triad-live-state'

type TriadDagRunState = {
  runs: TriadDagRunRecord[]
  warnings: string[]
  diffByWorktreeId: Record<string, TriadWorktreeDiffSummary>
  loading: boolean
  error: string | null
  pendingFlowGoal: string | null
  setPendingFlowGoal: (goal: string | null) => void
  consumePendingFlowGoal: () => string | null
  loadRuns: (projectId?: string) => Promise<void>
  saveRun: (run: TriadDagRunRecord) => Promise<DagRunGuardResult<TriadDagRunRecord>>
  deleteRun: (runId: string) => Promise<DagRunGuardResult<TriadDagRunRecord[]>>
  fetchWorktreeDiffSummary: (worktreeId: string) => Promise<TriadWorktreeDiffSummary>
  clearDiffs: () => void
}

const getApi = () => window.api?.triadDagRuns

type DagRunFailure = { ok: false; code: string; message: string }

function errorMessage(caught: unknown): string {
  return caught instanceof Error ? caught.message : String(caught)
}

function clientError(caught: unknown): DagRunFailure {
  return { ok: false, code: 'dag_run_client_error', message: errorMessage(caught) }
}

function describe(code: string, message: string): string {
  return `${code}: ${message}`
}

function unavailableDiff(worktreeId: string, error: string): TriadWorktreeDiffSummary {
  return { worktreeId, available: false, fileCount: 0, added: 0, removed: 0, error }
}

function fallbackListResult(): TriadDagRunListResult {
  return { ok: false, runs: [], warnings: [triadDesktopOnlyMessage()] }
}

export const useTriadDagRunStore = create<TriadDagRunState>((set, get) => ({
  runs: [],
  warnings: [],
  diffByWorktreeId: {},
  loading: false,
  error: null,
  pendingFlowGoal: null,

  setPendingFlowGoal: (goal) => set({ pendingFlowGoal: goal }),

  consumePendingFlowGoal: () => {
    const goal = get().pendingFlowGoal
    set({ pendingFlowGoal: null })
    return goal
  },

  loadRuns: async (projectId) => {
    const api = getApi()
    if (api === undefined) {
      const fallback = fallbackListResult()
      set({
        runs: fallback.runs,
        warnings: fallback.warnings,
        loading: false,
        error: null
      })
      return
    }
    set({ loading: true, error: null })
    try {
      const result = await api.listDagRuns(projectId === undefined ? undefined : { projectId })
      set({
        runs: result.runs,
        warnings: result.warnings,
        loading: false,
        error: result.ok ? null : (result.warnings[0] ?? 'dag_run_history_load_failed')
      })
    } catch (caught) {
      set({ loading: false, error: errorMessage(caught) })
    }
  },

  saveRun: async (run) => {
    const api = getApi()
    if (api === undefined) {
      return { ok: false, code: 'desktop_only', message: triadDesktopOnlyMessage() }
    }
    try {
      const result = await api.saveDagRun({ run })
      if (!result.ok) {
        set({ error: describe(result.code, result.message) })
        return result
      }
      set((state) => ({ runs: upsertTriadDagRunHistory(state.runs, result.value), error: null }))
      return result
    } catch (caught) {
      const failure = clientError(caught)
      set({ error: describe(failure.code, failure.message) })
      return failure
    }
  },

  deleteRun: async (runId) => {
    const api = getApi()
    if (api === undefined) {
      return { ok: false, code: 'desktop_only', message: triadDesktopOnlyMessage() }
    }
    try {
      const result = await api.deleteDagRun({ runId })
      if (!result.ok) {
        set({ error: describe(result.code, result.message) })
        return result
      }
      set({ runs: result.value, error: null })
      return result
    } catch (caught) {
      const failure = clientError(caught)
      set({ error: describe(failure.code, failure.message) })
      return failure
    }
  },

  fetchWorktreeDiffSummary: async (worktreeId) => {
    const id = worktreeId.trim()
    if (id.length === 0) {
      return unavailableDiff('', 'Worktree id must not be empty.')
    }
    const api = getApi()
    if (api === undefined) {
      const fallback = unavailableDiff(id, triadDesktopOnlyMessage())
      set((state) => ({
        diffByWorktreeId: { ...state.diffByWorktreeId, [id]: fallback }
      }))
      return fallback
    }
    try {
      const summary = await api.getWorktreeDiffSummary({ worktreeId: id })
      set((state) => ({
        diffByWorktreeId: { ...state.diffByWorktreeId, [id]: summary }
      }))
      return summary
    } catch (caught) {
      const fallback = unavailableDiff(id, errorMessage(caught))
      set((state) => ({
        diffByWorktreeId: { ...state.diffByWorktreeId, [id]: fallback }
      }))
      return fallback
    }
  },

  clearDiffs: () => set({ diffByWorktreeId: {} })
}))
