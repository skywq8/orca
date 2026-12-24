import { create } from 'zustand'
import type {
  TriadDeletePlaybookMetaInput,
  TriadPlaybookMetaListResult,
  TriadPlaybookMetaMap,
  TriadSavePlaybookMetaInput
} from '../../../../shared/triad-studio/triad-playbook-channels'
import type { PlaybookGuardResult } from '../../../../shared/triad-studio/triad-playbook-meta'
import { triadDesktopOnlyMessage } from './triad-live-state'

type MetaGuard = PlaybookGuardResult<TriadPlaybookMetaMap>

type TriadPlaybookMetaState = {
  metaMap: TriadPlaybookMetaMap
  warnings: string[]
  loading: boolean
  error: string | null
  loadPlaybookMeta: () => Promise<void>
  savePlaybookMeta: (input: TriadSavePlaybookMetaInput) => Promise<MetaGuard>
  deletePlaybookMeta: (templateId: string) => Promise<MetaGuard>
}

const getApi = () => window.api?.triadPlaybookMeta

type MetaFailure = { ok: false; code: string; message: string }

function clientError(caught: unknown): MetaFailure {
  return {
    ok: false,
    code: 'playbook_meta_client_error',
    message: caught instanceof Error ? caught.message : String(caught)
  }
}

function describe(code: string, message: string): string {
  return `${code}: ${message}`
}

function fallbackListResult(): TriadPlaybookMetaListResult {
  return { ok: false, meta: {}, warnings: [triadDesktopOnlyMessage()] }
}

export const useTriadPlaybookMetaStore = create<TriadPlaybookMetaState>((set) => ({
  metaMap: {},
  warnings: [],
  loading: false,
  error: null,

  loadPlaybookMeta: async () => {
    const api = getApi()
    if (api === undefined) {
      const fallback = fallbackListResult()
      set({ metaMap: fallback.meta, warnings: fallback.warnings, loading: false, error: null })
      return
    }
    set({ loading: true, error: null })
    try {
      const result = await api.listPlaybookMeta()
      set({
        metaMap: result.meta,
        warnings: result.warnings,
        loading: false,
        error: result.ok ? null : (result.warnings[0] ?? 'playbook_meta_load_failed')
      })
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : String(caught)
      set({ loading: false, error: message })
    }
  },

  savePlaybookMeta: async (input) => {
    const api = getApi()
    if (api === undefined) {
      return { ok: false, code: 'desktop_only', message: triadDesktopOnlyMessage() }
    }
    try {
      const result = await api.savePlaybookMeta(input)
      if (!result.ok) {
        set({ error: describe(result.code, result.message) })
        return result
      }
      set({ metaMap: result.value, error: null })
      return result
    } catch (caught) {
      const failure = clientError(caught)
      set({ error: describe(failure.code, failure.message) })
      return failure
    }
  },

  deletePlaybookMeta: async (templateId) => {
    const api = getApi()
    if (api === undefined) {
      return { ok: false, code: 'desktop_only', message: triadDesktopOnlyMessage() }
    }
    const input: TriadDeletePlaybookMetaInput = { templateId }
    try {
      const result = await api.deletePlaybookMeta(input)
      if (!result.ok) {
        set({ error: describe(result.code, result.message) })
        return result
      }
      set({ metaMap: result.value, error: null })
      return result
    } catch (caught) {
      const failure = clientError(caught)
      set({ error: describe(failure.code, failure.message) })
      return failure
    }
  }
}))
