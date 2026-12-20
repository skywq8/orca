import { create } from 'zustand'
import * as dag from '../../../../shared/triad-studio/triad-dag-contract'
import * as mentions from '../../../../shared/triad-studio/triad-mention-contract'
import type * as phase2 from '../../../../shared/triad-studio/triad-phase2-channels'
import type { TriadGuardResult } from '../../../../shared/triad-studio/triad-types'

export type DagNodeDraft = {
  rowKey: string
  id: string
  label: string
  kind: dag.TriadDagNodeKind
  agent: string
  dependsOn: string
  gateBefore: boolean
  maxRetries: string
}

export type DagTemplateDraft = {
  id: string
  name: string
  maxConcurrency: string
  nodes: DagNodeDraft[]
}

let dagRowKeySeed = 0

function createDagRowKey(): string {
  dagRowKeySeed += 1
  return `dag-row-${dagRowKeySeed}`
}

export function toDagNodeDraft(node: dag.TriadDagNode): DagNodeDraft {
  return {
    rowKey: createDagRowKey(),
    id: node.id,
    label: node.label,
    kind: node.kind,
    agent: node.agent ?? '',
    dependsOn: node.dependsOn.join(', '),
    gateBefore: node.gateBefore === true || node.kind === 'gate',
    maxRetries: String(node.maxRetries ?? 0)
  }
}

export function toDagTemplateDraft(template: dag.TriadDagTemplate): DagTemplateDraft {
  return {
    id: template.id,
    name: template.name,
    maxConcurrency: String(template.maxConcurrency),
    nodes: template.nodes.map(toDagNodeDraft)
  }
}

export function toDagNode(node: DagNodeDraft): dag.TriadDagNode {
  const agent = node.agent.trim()
  return {
    id: node.id.trim(),
    label: node.label.trim(),
    kind: node.kind,
    ...(node.kind === 'agent' && agent.length > 0 ? { agent } : {}),
    dependsOn: node.dependsOn
      .split(',')
      .map((part) => part.trim())
      .filter((part) => part.length > 0),
    gateBefore: node.kind === 'gate' || node.gateBefore,
    maxRetries: node.kind === 'agent' && node.maxRetries === '1' ? 1 : 0
  }
}

export function toDagTemplate(draft: DagTemplateDraft): dag.TriadDagTemplate {
  return {
    version: dag.TRIAD_DAG_SCHEMA_VERSION,
    id: draft.id.trim(),
    name: draft.name.trim(),
    maxConcurrency: Number(draft.maxConcurrency),
    nodes: draft.nodes.map(toDagNode)
  }
}

export function emptyDagNodeDraft(index: number, label: string): DagNodeDraft {
  return {
    rowKey: createDagRowKey(),
    id: `node-${index + 1}`,
    label,
    kind: 'agent',
    agent: '',
    dependsOn: '',
    gateBefore: false,
    maxRetries: '0'
  }
}

type TriadFailure = { ok: false; code: string; message: string }

function errorMessage(caught: unknown): string {
  return caught instanceof Error ? caught.message : String(caught)
}

function failure(caught: unknown): TriadFailure {
  return { ok: false, code: 'triad_phase2_client_error', message: errorMessage(caught) }
}

function describeResult(code: string, message: string): string {
  return `${code}: ${message}`
}

function emptyThreadPayload(message: string): phase2.TriadThreadListPayload {
  return {
    ok: false,
    threads: [],
    archiveHint: {
      shouldSuggestArchive: false,
      count: 0,
      softLimit: mentions.TRIAD_THREADS_PROJECT_SOFT_LIMIT
    },
    warning: message
  }
}

type TriadPhase2State = {
  templates: dag.TriadDagTemplate[]
  dagWarnings: string[]
  dagStates: phase2.TriadDagNodeRuntimePayload[]
  dagPaused: boolean
  threads: mentions.TriadDiscussionThread[]
  archiveHint: mentions.TriadThreadArchiveHint | null
  threadsOk: boolean
  threadsWarning: string | null
  messages: mentions.TriadThreadMessage[]
  loading: boolean
  error: string | null
  loadTemplates: () => Promise<void>
  saveTemplate: (template: dag.TriadDagTemplate) => Promise<TriadGuardResult<dag.TriadDagTemplate>>
  deleteTemplate: (templateId: string) => Promise<TriadGuardResult>
  runDagStep: (input: phase2.TriadDagRunStepInput) => Promise<phase2.TriadDagRunStepResult>
  resetDagStates: () => void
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
  templates: [],
  dagWarnings: [],
  dagStates: [],
  dagPaused: false,
  threads: [],
  archiveHint: null,
  threadsOk: true,
  threadsWarning: null,
  messages: [],
  loading: false,
  error: null,

  loadTemplates: async () => {
    set({ loading: true, error: null })
    try {
      const result = await window.api.triadPhase2.listDagTemplates()
      set({
        templates: result.templates,
        dagWarnings: result.warnings,
        loading: false
      })
    } catch (caught) {
      set({ loading: false, error: errorMessage(caught) })
    }
  },

  saveTemplate: async (template) => {
    try {
      const result = await window.api.triadPhase2.saveDagTemplate(template)
      if (!result.ok) {
        set({ error: describeResult(result.code, result.message) })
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
      set({ error: errorMessage(caught) })
      return failure(caught)
    }
  },

  deleteTemplate: async (templateId) => {
    try {
      const result = await window.api.triadPhase2.deleteDagTemplate(templateId)
      if (!result.ok) {
        set({ error: describeResult(result.code, result.message) })
        return result
      }
      set((state) => ({
        templates: state.templates.filter((item) => item.id !== templateId),
        error: null
      }))
      return result
    } catch (caught) {
      set({ error: errorMessage(caught) })
      return failure(caught)
    }
  },

  runDagStep: async (input) => {
    try {
      const result = await window.api.triadPhase2.runDagStep(input)
      set({
        dagStates: result.states,
        dagPaused: result.paused,
        error: result.ok
          ? null
          : describeResult(result.code ?? 'dag_step_failed', result.message ?? 'DAG step failed.')
      })
      return result
    } catch (caught) {
      set({ error: errorMessage(caught) })
      return {
        ok: false,
        code: 'triad_phase2_client_error',
        message: errorMessage(caught),
        paused: false,
        stalled: false,
        states: input.states ?? []
      }
    }
  },

  resetDagStates: () => set({ dagStates: [], dagPaused: false, error: null }),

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
      const message = errorMessage(caught)
      set({ threadsOk: false, threadsWarning: message, threads: [], error: message })
      return emptyThreadPayload(message)
    }
  },

  createThread: async (input) => {
    try {
      const result = await window.api.triadPhase2.createThread(input)
      if (!result.ok) {
        set({ error: describeResult(result.code, result.message) })
        return result
      }
      await get().loadThreads(input.projectId)
      return result
    } catch (caught) {
      set({ error: errorMessage(caught) })
      return failure(caught)
    }
  },

  readMessages: async (threadId) => {
    try {
      const result = await window.api.triadPhase2.readThreadMessages(threadId)
      if (!result.ok) {
        set({ error: describeResult(result.code, result.message) })
        return result
      }
      set({ messages: result.value, error: null })
      return result
    } catch (caught) {
      set({ error: errorMessage(caught) })
      return failure(caught)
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
      const message = errorMessage(caught)
      set({ error: message })
      return { mentions: [], dispatches: [], message: null, persistenceError: message }
    }
  },

  deleteThread: async (input) => {
    try {
      const result = await window.api.triadPhase2.deleteThread(input)
      if (!result.ok) {
        set({ error: describeResult(result.code, result.message) })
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
      set({ error: errorMessage(caught) })
      return failure(caught)
    }
  }
}))
