import { create } from 'zustand'
import type * as dag from '../../../../shared/triad-studio/triad-dag-contract'
import type * as mentions from '../../../../shared/triad-studio/triad-mention-contract'
import type * as phase2 from '../../../../shared/triad-studio/triad-phase2-channels'
import type { TriadGuardResult } from '../../../../shared/triad-studio/triad-types'
import type { TriadLiveEventFrame } from '../../../../shared/triad-studio/triad-live-events'
import type { TriadMarkManualNodeCompletedInput } from '../../../../shared/triad-studio/triad-live-bridge-contract'
import type { TriadDagRunRecord } from '../../../../shared/triad-studio/triad-dag-run-history'
import {
  applyTriadLiveEvent,
  describeTriadResult,
  emptyTriadLiveDagSlice,
  emptyTriadLiveSlice,
  emptyTriadThreadPayload,
  reconcileDagStepStates as reconcile,
  triadErrorMessage,
  triadDesktopOnlyMessage,
  triadFailure,
  type TriadLiveSliceState
} from './triad-live-state'
import {
  applyTriadMultiRunDagFrame,
  hydrateTriadMultiRunRecord,
  reconcileTriadMultiRunStep,
  removeTriadMultiRun,
  selectTriadRunLiveView,
  type TriadMultiRunMap
} from './triad-multi-run-state'

export {
  createDagRowKey,
  emptyDagNodeDraft,
  toDagNode,
  toDagNodeDraft,
  toDagTemplate,
  toDagTemplateDraft,
  type DagNodeDraft,
  type DagTemplateDraft
} from './triad-dag-drafts'

type TriadPhase2State = TriadLiveSliceState & {
  runsById: TriadMultiRunMap
  templates: dag.TriadDagTemplate[]
  dagWarnings: string[]
  dagPaused: boolean
  threads: mentions.TriadDiscussionThread[]
  archiveHint: mentions.TriadThreadArchiveHint | null
  threadsOk: boolean
  threadsWarning: string | null
  loading: boolean
  error: string | null
  loadTemplates: () => Promise<void>
  saveTemplate: (template: dag.TriadDagTemplate) => Promise<TriadGuardResult<dag.TriadDagTemplate>>
  deleteTemplate: (templateId: string) => Promise<TriadGuardResult>
  runDagStep: (input: phase2.TriadDagRunStepInput) => Promise<phase2.TriadDagRunStepResult>
  selectActiveDagRun: (runId: string | null) => void
  resetDagStates: () => void
  hydrateDagRun: (record: TriadDagRunRecord, resume: boolean) => void
  applyLiveEvent: (frame: TriadLiveEventFrame) => void
  subscribeLiveEvents: () => () => void
  markManualNodeCompleted: (input: TriadMarkManualNodeCompletedInput) => Promise<TriadGuardResult>
  loadThreads: (projectId: string) => Promise<phase2.TriadThreadListPayload>
  createThread: (
    input: phase2.TriadCreateThreadIpcInput
  ) => Promise<TriadGuardResult<mentions.TriadDiscussionThread>>
  readMessages: (threadId: string) => Promise<TriadGuardResult<mentions.TriadThreadMessage[]>>
  sendMention: (
    input: phase2.TriadSendThreadMentionIpcInput
  ) => Promise<phase2.TriadSendThreadMentionPayload>
  deleteThread: (input: mentions.TriadDeleteThreadInput) => Promise<TriadGuardResult>
}

export const useTriadPhase2Store = create<TriadPhase2State>((set, get) => ({
  ...emptyTriadLiveSlice(),
  runsById: {},
  templates: [],
  dagWarnings: [],
  dagPaused: false,
  threads: [],
  archiveHint: null,
  threadsOk: true,
  threadsWarning: null,
  loading: false,
  error: null,

  loadTemplates: async () => {
    set({ loading: true, error: null })
    try {
      const result = await window.api.triadPhase2.listDagTemplates()
      set({ templates: result.templates, dagWarnings: result.warnings, loading: false })
    } catch (caught) {
      set({ loading: false, error: triadErrorMessage(caught) })
    }
  },

  saveTemplate: async (template) => {
    try {
      const result = await window.api.triadPhase2.saveDagTemplate(template)
      if (!result.ok) {
        set({ error: describeTriadResult(result.code, result.message) })
        return result
      }
      const saved = result.value
      set((state) => ({
        templates: state.templates.some((item) => item.id === saved.id)
          ? state.templates.map((item) => (item.id === saved.id ? saved : item))
          : [...state.templates, saved],
        error: null
      }))
      return result
    } catch (caught) {
      set({ error: triadErrorMessage(caught) })
      return triadFailure(caught)
    }
  },

  deleteTemplate: async (templateId) => {
    try {
      const result = await window.api.triadPhase2.deleteDagTemplate(templateId)
      if (!result.ok) {
        set({ error: describeTriadResult(result.code, result.message) })
        return result
      }
      set((state) => ({
        templates: state.templates.filter((item) => item.id !== templateId),
        error: null
      }))
      return result
    } catch (caught) {
      set({ error: triadErrorMessage(caught) })
      return triadFailure(caught)
    }
  },

  runDagStep: async (input) => {
    const prevActiveRunId = get().activeDagRunId
    set({ activeDagRunId: input.runId })
    try {
      const result = await window.api.triadPhase2.runDagStep(input)
      const error = result.ok
        ? null
        : describeTriadResult(
            result.code ?? 'dag_step_failed',
            result.message ?? 'DAG step failed.'
          )
      const expectLiveCompletion = window.api?.triadLive !== undefined
      set((state) => {
        const multi = reconcileTriadMultiRunStep(state.runsById, {
          runId: input.runId,
          states: result.states,
          paused: result.paused,
          error,
          expectLiveCompletion
        })
        if (state.activeDagRunId !== input.runId) {
          return { runsById: multi.runsById }
        }
        return {
          runsById: multi.runsById,
          dagStates: reconcile(state, result.states, expectLiveCompletion),
          dagPaused: result.paused,
          error,
          ...(result.ok ? {} : { activeDagRunId: prevActiveRunId })
        }
      })
      return result
    } catch (caught) {
      set((state) => ({
        error: triadErrorMessage(caught),
        ...(state.activeDagRunId === input.runId ? { activeDagRunId: prevActiveRunId } : {})
      }))
      return {
        ok: false,
        code: 'triad_phase2_client_error',
        message: triadErrorMessage(caught),
        paused: false,
        stalled: false,
        states: input.states ?? []
      }
    }
  },

  selectActiveDagRun: (runId) =>
    set((state) => ({ ...selectTriadRunLiveView(state.runsById, runId) })),

  resetDagStates: () =>
    set((state) => ({
      ...emptyTriadLiveDagSlice(),
      runsById: removeTriadMultiRun(state.runsById, state.activeDagRunId),
      dagPaused: false,
      error: null
    })),

  hydrateDagRun: (record, resume) =>
    set((state) => {
      const { runsById, view } = hydrateTriadMultiRunRecord(state.runsById, record, resume)
      return { ...view, runsById, liveDeltas: {}, activeDagRunId: record.runId }
    }),

  applyLiveEvent: (frame) =>
    set((state) => ({
      ...applyTriadLiveEvent(state, frame),
      ...(frame.kind === 'dag-node-updated'
        ? { runsById: applyTriadMultiRunDagFrame(state.runsById, frame) }
        : {})
    })),

  subscribeLiveEvents: () =>
    window.api?.triadLive?.onLiveEvent((frame) => get().applyLiveEvent(frame)) ?? (() => {}),

  markManualNodeCompleted: async (input) => {
    const liveApi = window.api?.triadLive
    if (liveApi === undefined) {
      return { ok: false, code: 'desktop_only', message: triadDesktopOnlyMessage() }
    }
    return liveApi.markManualNodeCompleted(input)
  },

  loadThreads: async (projectId) => {
    try {
      const result = await window.api.triadPhase2.listThreads(projectId)
      set({
        threads: result.threads,
        archiveHint: result.archiveHint,
        threadsOk: result.ok,
        threadsWarning: result.warning ?? null,
        error: result.ok ? null : (result.warning ?? 'threads_load_failed')
      })
      return result
    } catch (caught) {
      const message = triadErrorMessage(caught)
      set({ threadsOk: false, threadsWarning: message, threads: [], error: message })
      return emptyTriadThreadPayload(message)
    }
  },

  createThread: async (input) => {
    try {
      const result = await window.api.triadPhase2.createThread(input)
      if (!result.ok) {
        set({ error: describeTriadResult(result.code, result.message) })
        return result
      }
      await get().loadThreads(input.projectId)
      return result
    } catch (caught) {
      set({ error: triadErrorMessage(caught) })
      return triadFailure(caught)
    }
  },

  readMessages: async (threadId) => {
    try {
      const result = await window.api.triadPhase2.readThreadMessages(threadId)
      if (!result.ok) {
        set({ error: describeTriadResult(result.code, result.message) })
        return result
      }
      set({ messages: result.value, error: null })
      return result
    } catch (caught) {
      set({ error: triadErrorMessage(caught) })
      return triadFailure(caught)
    }
  },

  sendMention: async (input) => {
    try {
      const payload = await window.api.triadPhase2.sendThreadMention(input)
      const persisted = payload.message
      if (persisted !== null) {
        set((state) => ({ messages: [...state.messages, persisted], error: null }))
      }
      return payload
    } catch (caught) {
      const message = triadErrorMessage(caught)
      set({ error: message })
      return { mentions: [], dispatches: [], message: null, persistenceError: message }
    }
  },

  deleteThread: async (input) => {
    try {
      const result = await window.api.triadPhase2.deleteThread(input)
      if (!result.ok) {
        set({ error: describeTriadResult(result.code, result.message) })
        return result
      }
      set((state) => ({
        threads: state.threads.filter((thread) => thread.id !== input.threadId),
        messages: [],
        error: null
      }))
      await get().loadThreads(input.projectId)
      return result
    } catch (caught) {
      set({ error: triadErrorMessage(caught) })
      return triadFailure(caught)
    }
  }
}))
