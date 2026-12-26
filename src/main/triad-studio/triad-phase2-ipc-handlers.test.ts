import type { IpcMainInvokeEvent } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import type { IpcHandleListener, IpcHandleRegistrar } from '../ipc/lazy-ipc-handle-group'
import { createDefaultTriadDagTemplate } from '../../shared/triad-studio/triad-dag-contract'
import type { TriadDeliveryResolution } from '../../shared/triad-studio/triad-delivery-outcome'
import { TriadUnauthorizedSenderError } from '../../shared/triad-studio/triad-ipc-guard'
import {
  TRIAD_PHASE2_IPC_CHANNELS,
  TRIAD_PHASE2_IPC_HANDLE_CHANNELS
} from '../../shared/triad-studio/triad-phase2-channels'
import type { TriadDagTemplate } from '../../shared/triad-studio/triad-dag-contract'
import type { TriadDagNodeExecution } from './triad-dag-engine'
import type { TriadDagStore, TriadDagTemplatesLoadResult } from './triad-dag-store'
import type {
  TriadCreateThreadInput,
  TriadThreadListResult,
  TriadThreadStore
} from './triad-thread-store'
import {
  registerTriadPhase2IpcHandlers,
  type TriadPhase2IpcHandlerDeps
} from './triad-phase2-ipc-handlers'
import type { TriadGuardResult, TriadRoleMap } from '../../shared/triad-studio/triad-types'
import {
  TRIAD_THREADS_SCHEMA_VERSION,
  type TriadDeleteThreadInput,
  type TriadDiscussionThread,
  type TriadThreadMessage
} from '../../shared/triad-studio/triad-mention-contract'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the double only reads the injected isTrustedSender result; no event fields are accessed.
const EVENT = {} as IpcMainInvokeEvent

const ROLES: TriadRoleMap = {
  coordinator: { agent: 'claude', enabled: true },
  executor: { agent: 'codex', enabled: true },
  advisor: { agent: 'antigravity', enabled: false }
}

const JOURNALED: TriadDeliveryResolution = {
  status: 'journaled',
  source: 'structured-turn',
  retryable: false,
  neverResend: true,
  requiresManualAction: false,
  messageId: 'msg-1'
}

const THREAD: TriadDiscussionThread = {
  version: TRIAD_THREADS_SCHEMA_VERSION,
  id: 'thread-1',
  projectId: 'repo-1',
  title: 'Review',
  archived: false,
  createdAt: 1000,
  updatedAt: 1000
}

function makeDagStore() {
  return {
    loadTemplates: vi.fn(async (): Promise<TriadDagTemplatesLoadResult> => ({
      ok: true,
      templates: [createDefaultTriadDagTemplate()],
      warnings: []
    })),
    saveTemplate: vi.fn(async (template: TriadDagTemplate): Promise<TriadDagTemplate> => template),
    deleteTemplate: vi.fn(async (_templateId: string): Promise<TriadDagTemplatesLoadResult> => ({
      ok: true,
      templates: [],
      warnings: []
    }))
  } satisfies TriadDagStore
}

function makeThreadStore() {
  return {
    listThreads: vi.fn(async (_projectId: string): Promise<TriadThreadListResult> => ({
      ok: true,
      threads: [THREAD],
      archiveHint: { shouldSuggestArchive: false, count: 1, softLimit: 50 }
    })),
    createThread: vi.fn(
      async (input: TriadCreateThreadInput): Promise<TriadGuardResult<TriadDiscussionThread>> => ({
        ok: true,
        value: { ...THREAD, ...input }
      })
    ),
    appendMessage: vi.fn(
      async (message: TriadThreadMessage): Promise<TriadGuardResult<TriadThreadMessage>> => ({
        ok: true,
        value: message
      })
    ),
    readMessages: vi.fn(
      async (_threadId: string): Promise<TriadGuardResult<TriadThreadMessage[]>> => ({
        ok: true,
        value: []
      })
    ),
    deleteThread: vi.fn(
      async (_input: TriadDeleteThreadInput): Promise<TriadGuardResult<{ threadId: string }>> => ({
        ok: true,
        value: { threadId: THREAD.id }
      })
    )
  } satisfies TriadThreadStore
}

function makeDeps(trusted = true) {
  const dagStore = makeDagStore()
  const threadStore = makeThreadStore()
  const getRoles = vi.fn(async (): Promise<TriadRoleMap> => ROLES)
  const runDagNode = vi.fn(
    async (_execution: TriadDagNodeExecution): Promise<TriadDeliveryResolution> => JOURNALED
  )
  const deliverMentionTarget = vi.fn(async (): Promise<TriadDeliveryResolution> => JOURNALED)
  const isTrustedSender = vi.fn(() => trusted)
  const deps: TriadPhase2IpcHandlerDeps = {
    dagStore,
    threadStore,
    getRoles,
    runDagNode,
    deliverMentionTarget,
    isTrustedSender
  }
  return {
    deps,
    dagStore,
    threadStore,
    getRoles,
    runDagNode,
    deliverMentionTarget,
    isTrustedSender
  }
}

function register(deps: TriadPhase2IpcHandlerDeps) {
  const handlers = new Map<string, IpcHandleListener>()
  const ipc: IpcHandleRegistrar = {
    handle: (channel, listener) => {
      handlers.set(channel, listener)
    }
  }
  registerTriadPhase2IpcHandlers(ipc, deps)
  return {
    handlers,
    invoke: async (channel: string, payload: unknown): Promise<unknown> => {
      const listener = handlers.get(channel)
      if (!listener) {
        throw new Error(`No handler registered for channel: ${channel}`)
      }
      return await listener(EVENT, payload)
    }
  }
}

describe('registerTriadPhase2IpcHandlers', () => {
  it('registers every phase 2 channel exactly once', () => {
    const { handlers } = register(makeDeps().deps)
    expect(handlers.size).toBe(9)
    expect([...handlers.keys()].sort()).toEqual([...TRIAD_PHASE2_IPC_HANDLE_CHANNELS].sort())
  })

  it.each(TRIAD_PHASE2_IPC_HANDLE_CHANNELS)(
    '%s rejects untrusted renderer senders without touching dependencies',
    async (channel) => {
      const h = makeDeps(false)
      const { invoke } = register(h.deps)
      await expect(invoke(channel, {})).rejects.toBeInstanceOf(TriadUnauthorizedSenderError)
      expect(h.isTrustedSender).toHaveBeenCalledTimes(1)
      expect(h.getRoles).not.toHaveBeenCalled()
      expect(h.runDagNode).not.toHaveBeenCalled()
      expect(h.dagStore.loadTemplates).not.toHaveBeenCalled()
      expect(h.threadStore.listThreads).not.toHaveBeenCalled()
      expect(h.threadStore.createThread).not.toHaveBeenCalled()
      expect(h.threadStore.deleteThread).not.toHaveBeenCalled()
    }
  )

  it('forwards runDagStep with roles from deps and the injected runner', async () => {
    const h = makeDeps()
    const { invoke } = register(h.deps)
    const result = await invoke(TRIAD_PHASE2_IPC_CHANNELS.runDagStep, {
      template: createDefaultTriadDagTemplate(),
      runId: 'run-phase2',
      states: [],
      approvedGateIds: []
    })
    expect(h.getRoles).toHaveBeenCalledTimes(1)
    expect(h.runDagNode).toHaveBeenCalledTimes(1)
    expect(h.runDagNode.mock.calls[0]?.[0]).toMatchObject({
      runId: 'run-phase2',
      agent: 'claude',
      node: { id: 'coordinator' }
    })
    expect(result).toMatchObject({ ok: true })
  })

  it('forwards a valid projectId to the DAG runner', async () => {
    const h = makeDeps()
    const { invoke } = register(h.deps)
    const result = await invoke(TRIAD_PHASE2_IPC_CHANNELS.runDagStep, {
      template: createDefaultTriadDagTemplate(),
      runId: 'run-phase2',
      projectId: '  repo-2  ',
      states: [],
      approvedGateIds: []
    })
    expect(h.runDagNode.mock.calls[0]?.[0]).toMatchObject({
      runId: 'run-phase2',
      projectId: 'repo-2'
    })
    expect(result).toMatchObject({ ok: true })
  })

  it.each(['', '   ', 12])('rejects invalid projectId %p on runDagStep', async (projectId) => {
    const h = makeDeps()
    const { invoke } = register(h.deps)
    const result = await invoke(TRIAD_PHASE2_IPC_CHANNELS.runDagStep, {
      template: createDefaultTriadDagTemplate(),
      runId: 'run-phase2',
      projectId,
      states: [],
      approvedGateIds: []
    })
    expect(result).toEqual({
      ok: false,
      code: 'invalid_payload',
      message: 'Invalid runDagStep payload.'
    })
    expect(h.getRoles).not.toHaveBeenCalled()
    expect(h.runDagNode).not.toHaveBeenCalled()
  })

  it('forwards createThread with a main-process timestamp', async () => {
    const h = makeDeps()
    const { invoke } = register(h.deps)
    const result = await invoke(TRIAD_PHASE2_IPC_CHANNELS.createThread, {
      id: 'thread-1',
      projectId: 'repo-1',
      title: 'Review'
    })
    expect(h.threadStore.createThread).toHaveBeenCalledTimes(1)
    expect(h.threadStore.createThread.mock.calls[0]?.[0]).toMatchObject({
      id: 'thread-1',
      projectId: 'repo-1',
      title: 'Review',
      now: expect.any(Number)
    })
    expect(result).toEqual({ ok: true, value: expect.objectContaining({ id: 'thread-1' }) })
  })

  it('forwards deleteThread with the security confirmation flag', async () => {
    const h = makeDeps()
    const { invoke } = register(h.deps)
    const result = await invoke(TRIAD_PHASE2_IPC_CHANNELS.deleteThread, {
      threadId: 'thread-1',
      projectId: 'repo-1',
      confirmedBySecurityDialog: true
    })
    expect(h.threadStore.deleteThread).toHaveBeenCalledWith({
      threadId: 'thread-1',
      projectId: 'repo-1',
      confirmedBySecurityDialog: true
    })
    expect(result).toEqual({ ok: true, value: { threadId: 'thread-1' } })
  })

  it('maps an invalid mention identifier to an explicit persistence error', async () => {
    const h = makeDeps()
    const { invoke } = register(h.deps)
    const result = await invoke(TRIAD_PHASE2_IPC_CHANNELS.sendThreadMention, {
      threadId: 'thread-1',
      messageId: 'msg:bad',
      content: 'hello',
      knownAgents: ['claude']
    })
    expect(result).toEqual({
      mentions: [],
      dispatches: [],
      message: null,
      persistenceError:
        'invalid_operation_id_segment: Thread id and message id must not contain ":" for deterministic operation ids.'
    })
    expect(h.threadStore.appendMessage).not.toHaveBeenCalled()
  })

  it.each([
    ['gateBefore', 'yes'],
    ['maxRetries', '1'],
    ['worktreePolicy', 'invalid']
  ])('rejects a dag node whose %s has the wrong type', async (field, value) => {
    const h = makeDeps()
    const { invoke } = register(h.deps)
    const template = createDefaultTriadDagTemplate()
    const node = { ...template.nodes[0], [field]: value }
    const invalid = { ...template, nodes: [node] }
    const saved = await invoke(TRIAD_PHASE2_IPC_CHANNELS.saveDagTemplate, invalid)
    expect(saved).toEqual({
      ok: false,
      code: 'invalid_payload',
      message: 'Invalid saveDagTemplate payload.'
    })
    expect(h.dagStore.saveTemplate).not.toHaveBeenCalled()
    const run = await invoke(TRIAD_PHASE2_IPC_CHANNELS.runDagStep, {
      template: invalid,
      runId: 'run-phase2',
      states: [],
      approvedGateIds: []
    })
    expect(run).toEqual({
      ok: false,
      code: 'invalid_payload',
      message: 'Invalid runDagStep payload.'
    })
    expect(h.getRoles).not.toHaveBeenCalled()
    expect(h.runDagNode).not.toHaveBeenCalled()
  })

  it('returns a persistence failure for an invalid mention payload', async () => {
    const h = makeDeps()
    const { invoke } = register(h.deps)
    const result = await invoke(TRIAD_PHASE2_IPC_CHANNELS.sendThreadMention, {
      threadId: 'thread-1',
      messageId: 'msg-1',
      knownAgents: ['claude']
    })
    expect(result).toEqual({
      mentions: [],
      dispatches: [],
      message: null,
      persistenceError: 'invalid_payload: Invalid sendThreadMention payload.'
    })
    expect(h.threadStore.appendMessage).not.toHaveBeenCalled()
    expect(h.deliverMentionTarget).not.toHaveBeenCalled()
  })
})
