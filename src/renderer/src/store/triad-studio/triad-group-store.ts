import { create } from 'zustand'
import { errorMessage } from '../../../../shared/errors/error-message'
import type { TriadWorktreeDiffSummary } from '../../../../shared/triad-studio/triad-dag-run-channels'
import {
  resolveTriadGroupConcurrency,
  TRIAD_GROUP_DEFAULT_CONCURRENCY,
  TRIAD_GROUP_SCHEMA_VERSION,
  type TriadGroupRecord,
  type TriadGroupTier,
  type TriadScopeAuditResult
} from '../../../../shared/triad-studio/triad-group-contract'
import { createTriadTierWorkflowTemplate } from '../../../../shared/triad-studio/triad-workflow-templates'
import { useTriadPhase2Store } from './triad-phase2-store'

const getApi = () => window.api?.triadGroups
const upsert = (list: readonly TriadGroupRecord[], rec: TriadGroupRecord): TriadGroupRecord[] =>
  [rec, ...list.filter((i) => i.id !== rec.id)].sort((a, b) => b.updatedAt - a.updatedAt)

export type CreateTriadGroupInput = {
  projectId: string
  goal: string
  tier: TriadGroupTier
  title?: string
  allowedPaths?: string[]
  isFolderWorkspace?: boolean
  autoStart?: boolean
}

type TriadGroupStoreState = {
  groups: TriadGroupRecord[]
  selectedGroupId: string | null
  concurrencyCap: number
  scopeAuditsByGroupId: Record<string, TriadScopeAuditResult>
  diffsByGroupId: Record<string, TriadWorktreeDiffSummary>
  loading: boolean
  error: string | null
  setConcurrencyCap: (cap: number) => void
  selectGroup: (groupId: string | null) => void
  loadGroups: (projectId: string | undefined) => Promise<void>
  createGroup: (input: CreateTriadGroupInput) => Promise<TriadGroupRecord | null>
  startGroup: (groupId: string, isFolderWorkspace?: boolean) => Promise<boolean>
  cancelGroup: (groupId: string) => Promise<void>
  deleteGroup: (groupId: string) => Promise<void>
  auditGroupScope: (groupId: string) => Promise<TriadScopeAuditResult | null>
  refreshGroupDiffs: (projectId: string) => Promise<void>
}

export const useTriadGroupStore = create<TriadGroupStoreState>((set, get) => ({
  groups: [],
  selectedGroupId: null,
  concurrencyCap: TRIAD_GROUP_DEFAULT_CONCURRENCY,
  scopeAuditsByGroupId: {},
  diffsByGroupId: {},
  loading: false,
  error: null,

  setConcurrencyCap: (cap) => set({ concurrencyCap: resolveTriadGroupConcurrency(cap, false) }),

  selectGroup: (groupId) => {
    set({ selectedGroupId: groupId })
    const found = groupId ? get().groups.find((item) => item.id === groupId) : undefined
    if (found) {
      useTriadPhase2Store.getState().selectActiveDagRun(found.runId)
    }
  },

  loadGroups: async (projectId) => {
    const api = getApi()
    if (!api || !projectId) {
      set({ groups: [], selectedGroupId: null, loading: false, error: null })
      return
    }
    set({ loading: true, error: null })
    try {
      const res = await api.listGroups({ projectId })
      const cur = get().selectedGroupId
      const keep = cur !== null && res.groups.some((item) => item.id === cur)
      set({
        groups: res.groups,
        selectedGroupId: keep ? cur : (res.groups[0]?.id ?? null),
        loading: false,
        error: res.ok ? null : res.warnings.join('; ') || 'Failed to load groups.'
      })
    } catch (caught) {
      set({ loading: false, error: errorMessage(caught) })
    }
  },

  createGroup: async (input) => {
    const api = getApi()
    const goal = input.goal.trim()
    if (!api || !goal) {
      return null
    }
    const now = Date.now()
    const id = `grp-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`
    const title = (input.title?.trim() || goal.split('\n')[0] || goal).slice(0, 64)
    const record: TriadGroupRecord = {
      version: TRIAD_GROUP_SCHEMA_VERSION,
      id,
      projectId: input.projectId,
      title,
      goal,
      tier: input.tier,
      templateId: createTriadTierWorkflowTemplate(input.tier).id,
      status: 'draft',
      runId: `run-${id}`,
      ...(input.allowedPaths?.length ? { allowedPaths: input.allowedPaths } : {}),
      createdAt: now,
      updatedAt: now
    }
    set({ error: null })
    try {
      const saved = await api.saveGroup({ group: record })
      if (!saved.ok) {
        set({ error: `${saved.code}: ${saved.message}` })
        return null
      }
      set((s) => ({ groups: upsert(s.groups, saved.value), selectedGroupId: saved.value.id }))
      useTriadPhase2Store.getState().selectActiveDagRun(saved.value.runId)
      if (input.autoStart) {
        await get().startGroup(saved.value.id, input.isFolderWorkspace)
      }
      return get().groups.find((item) => item.id === saved.value.id) ?? saved.value
    } catch (caught) {
      set({ error: errorMessage(caught) })
      return null
    }
  },

  startGroup: async (groupId, isFolderWorkspace = false) => {
    const api = getApi()
    if (!api) {
      return false
    }
    set({ error: null })
    const cap = resolveTriadGroupConcurrency(get().concurrencyCap, isFolderWorkspace)
    try {
      const res = await api.startGroup({ groupId, concurrencyCap: cap })
      if (!res.ok) {
        set({ error: `${res.code}: ${res.message}` })
        const projectId = get().groups.find((g) => g.id === groupId)?.projectId
        if (projectId) {
          void get().loadGroups(projectId)
        }
        return false
      }
      set((s) => ({
        groups: upsert(s.groups, res.value.group),
        selectedGroupId: res.value.group.id,
        error: null
      }))
      useTriadPhase2Store.getState().selectActiveDagRun(res.value.group.runId)
      return true
    } catch (caught) {
      set({ error: errorMessage(caught) })
      return false
    }
  },

  cancelGroup: async (groupId) => {
    const api = getApi()
    if (!api) {
      return
    }
    try {
      const res = await api.cancelGroup({ groupId })
      if (!res.ok) {
        set({ error: `${res.code}: ${res.message}` })
        return
      }
      set((s) => ({ groups: upsert(s.groups, res.value), error: null }))
    } catch (caught) {
      set({ error: errorMessage(caught) })
    }
  },

  deleteGroup: async (groupId) => {
    const api = getApi()
    if (!api) {
      return
    }
    try {
      const res = await api.deleteGroup({ groupId })
      if (!res.ok) {
        set({ error: `${res.code}: ${res.message}` })
        return
      }
      set((s) => {
        const next = s.groups.filter((item) => item.id !== groupId)
        return {
          groups: next,
          selectedGroupId:
            s.selectedGroupId === groupId ? (next[0]?.id ?? null) : s.selectedGroupId,
          error: null
        }
      })
    } catch (caught) {
      set({ error: errorMessage(caught) })
    }
  },

  auditGroupScope: async (groupId) => {
    const api = getApi()
    if (!api) {
      return null
    }
    try {
      const res = await api.auditGroupScope({ groupId })
      if (!res.ok) {
        set({ error: `${res.code}: ${res.message}` })
        return null
      }
      set((s) => ({
        scopeAuditsByGroupId: { ...s.scopeAuditsByGroupId, [groupId]: res.value },
        error: null
      }))
      return res.value
    } catch (caught) {
      set({ error: errorMessage(caught) })
      return null
    }
  },

  refreshGroupDiffs: async (projectId) => {
    const api = getApi()
    if (!api || !projectId) {
      return
    }
    try {
      const res = await api.listGroupDiffs({ projectId })
      if (!res.ok) {
        set({ error: res.error ?? 'Failed to refresh group diffs.' })
        return
      }
      set({ diffsByGroupId: res.diffs })
    } catch (caught) {
      set({ error: errorMessage(caught) })
    }
  }
}))
