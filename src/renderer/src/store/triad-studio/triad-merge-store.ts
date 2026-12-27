import { create } from 'zustand'
import { translate } from '@/i18n/i18n'
import { errorMessage } from '../../../../shared/errors/error-message'
import type {
  TriadAbortBigMergeInput,
  TriadCompleteBigMergeInput,
  TriadExecuteBigMergeInput,
  TriadMergePreloadApi,
  TriadMergePreviewResult,
  TriadMergeSessionState,
  TriadPreviewBigMergeInput
} from '../../../../shared/triad-studio/triad-merge-contract'

type BusyAction = 'preview' | 'execute' | 'complete' | 'abort' | null

export type TriadMergeStoreState = {
  preview: TriadMergePreviewResult | null
  session: TriadMergeSessionState | null
  busyAction: BusyAction
  error: string | null
  previewBigMerge: (input: TriadPreviewBigMergeInput) => Promise<TriadMergePreviewResult | null>
  executeBigMerge: (input: TriadExecuteBigMergeInput) => Promise<TriadMergeSessionState | null>
  completeBigMerge: (input: TriadCompleteBigMergeInput) => Promise<TriadMergeSessionState | null>
  abortBigMerge: (input: TriadAbortBigMergeInput) => Promise<boolean>
  resetMergeState: () => void
}

function getMergeApi(): TriadMergePreloadApi | null {
  if (typeof window === 'undefined') {
    return null
  }
  return window.api?.triadMerge ?? null
}

function unavailableMessage(): string {
  return translate('triad.web.desktopOnly', 'Triad Mode requires the Orca desktop app.')
}

function formatErr(code: string, message: string): string {
  return `${code}: ${message}`
}

export const useTriadMergeStore = create<TriadMergeStoreState>((set) => ({
  preview: null,
  session: null,
  busyAction: null,
  error: null,

  async previewBigMerge(input) {
    const api = getMergeApi()
    if (!api) {
      set({ error: unavailableMessage() })
      return null
    }
    set({ busyAction: 'preview', error: null })
    try {
      const res = await api.previewBigMerge(input)
      if (!res.ok) {
        set({ busyAction: null, error: formatErr(res.code, res.message) })
        return null
      }
      set({ busyAction: null, preview: res.value, error: null })
      return res.value
    } catch (caught) {
      set({ busyAction: null, error: errorMessage(caught) })
      return null
    }
  },

  async executeBigMerge(input) {
    const api = getMergeApi()
    if (!api) {
      set({ error: unavailableMessage() })
      return null
    }
    set({ busyAction: 'execute', error: null })
    try {
      const res = await api.executeBigMerge(input)
      if (!res.ok) {
        set({ busyAction: null, error: formatErr(res.code, res.message) })
        return null
      }
      set({ busyAction: null, session: res.value, error: null })
      return res.value
    } catch (caught) {
      set({ busyAction: null, error: errorMessage(caught) })
      return null
    }
  },

  async completeBigMerge(input) {
    const api = getMergeApi()
    if (!api) {
      set({ error: unavailableMessage() })
      return null
    }
    set({ busyAction: 'complete', error: null })
    try {
      const res = await api.completeBigMerge(input)
      if (!res.ok) {
        set({ busyAction: null, error: formatErr(res.code, res.message) })
        return null
      }
      set({ busyAction: null, session: res.value, error: null })
      return res.value
    } catch (caught) {
      set({ busyAction: null, error: errorMessage(caught) })
      return null
    }
  },

  async abortBigMerge(input) {
    const api = getMergeApi()
    if (!api) {
      set({ error: unavailableMessage() })
      return false
    }
    set({ busyAction: 'abort', error: null })
    try {
      const res = await api.abortBigMerge(input)
      if (!res.ok) {
        set({ busyAction: null, error: formatErr(res.code, res.message) })
        return false
      }
      set({ busyAction: null, session: null, error: null })
      return true
    } catch (caught) {
      set({ busyAction: null, error: errorMessage(caught) })
      return false
    }
  },

  resetMergeState() {
    set({ preview: null, session: null, busyAction: null, error: null })
  }
}))
