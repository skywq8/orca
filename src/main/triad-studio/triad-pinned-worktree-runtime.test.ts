import type { IpcMainInvokeEvent } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import type { IpcHandleListener, IpcHandleRegistrar } from '../ipc/lazy-ipc-handle-group'
import type { AgentLaunchSurfaceFactory } from '../agent-launch/agent-launch-surface-factories'
import {
  TRIAD_DAG_SCHEMA_VERSION,
  type TriadDagNode,
  type TriadDagTemplate
} from '../../shared/triad-studio/triad-dag-contract'
import type { TriadDeliveryResolution } from '../../shared/triad-studio/triad-delivery-outcome'
import type { TriadLiveEventFrame } from '../../shared/triad-studio/triad-live-events'
import { TRIAD_PHASE2_IPC_CHANNELS } from '../../shared/triad-studio/triad-phase2-channels'
import type { TriadRoleMap } from '../../shared/triad-studio/triad-types'
import type { TriadDagNodeExecution } from './triad-dag-engine'
import type { TriadDagStore } from './triad-dag-store'
import type { TriadDeliveryRuntime } from './triad-dual-channel-delivery'
import { createTriadLiveSessionBridge } from './triad-live-event-bus'
import { createTriadLiveRuntime } from './triad-live-runtime'
import { registerTriadPhase2IpcHandlers } from './triad-phase2-ipc-handlers'
import type { TriadThreadStore } from './triad-thread-store'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only passed to mocked isTrustedSender; no event fields are accessed.
const EVENT = {} as IpcMainInvokeEvent

const ROLES: TriadRoleMap = {
  coordinator: { agent: 'claude', enabled: true },
  executor: { agent: 'codex', enabled: true },
  advisor: { agent: 'antigravity', enabled: true }
}

const JOURNALED: TriadDeliveryResolution = {
  status: 'journaled',
  source: 'structured-turn',
  retryable: false,
  neverResend: true,
  requiresManualAction: false,
  messageId: 'msg-1'
}

const NODE: TriadDagNode = {
  id: 'executor',
  label: 'Executor',
  kind: 'agent',
  agent: 'executor',
  dependsOn: [],
  worktreePolicy: 'isolated'
}

const TEMPLATE: TriadDagTemplate = {
  version: TRIAD_DAG_SCHEMA_VERSION,
  id: 'pinned-tpl',
  name: 'Pinned Flow',
  maxConcurrency: 1,
  nodes: [NODE]
}

function makeRegistrar() {
  const handlers = new Map<string, IpcHandleListener>()
  const ipc: IpcHandleRegistrar = {
    handle: (channel, listener) => {
      handlers.set(channel, listener)
    }
  }
  const invoke = (channel: string, payload?: unknown) => {
    const fn = handlers.get(channel)
    if (!fn) {
      throw new Error(`Missing handler ${channel}`)
    }
    return fn(EVENT, payload)
  }
  return { ipc, invoke }
}

function stubStores() {
  const dagStore: TriadDagStore = {
    loadTemplates: async () => ({ ok: true, templates: [], warnings: [] }),
    saveTemplate: async (tpl) => tpl,
    deleteTemplate: async () => ({ ok: true, templates: [], warnings: [] })
  }
  const threadStore: TriadThreadStore = {
    listThreads: async () => ({
      ok: true,
      threads: [],
      archiveHint: { shouldSuggestArchive: false, count: 0, softLimit: 50 }
    }),
    createThread: async (input) => ({
      ok: true,
      value: { version: 1, ...input, archived: false, createdAt: 1, updatedAt: 1 }
    }),
    appendMessage: async (msg) => ({ ok: true, value: msg }),
    readMessages: async () => ({ ok: true, value: [] }),
    deleteThread: async ({ threadId }) => ({ ok: true, value: { threadId } })
  }
  return { dagStore, threadStore }
}

describe('pinnedWorktreeId IPC and engine forwarding', () => {
  it('trims valid pinnedWorktreeId and passes it to runner', async () => {
    const { ipc, invoke } = makeRegistrar()
    const seen: TriadDagNodeExecution[] = []
    const { dagStore, threadStore } = stubStores()
    registerTriadPhase2IpcHandlers(ipc, {
      dagStore,
      threadStore,
      getRoles: async () => ROLES,
      runDagNode: async (exec) => {
        seen.push(exec)
        return JOURNALED
      },
      deliverMentionTarget: async () => JOURNALED,
      isTrustedSender: () => true
    })
    const res = await invoke(TRIAD_PHASE2_IPC_CHANNELS.runDagStep, {
      template: TEMPLATE,
      runId: 'run-pinned-1',
      projectId: 'repo-1',
      pinnedWorktreeId: '  wt-group-42  '
    })
    expect(res).toMatchObject({ ok: true })
    expect(seen).toHaveLength(1)
    expect(seen[0]?.pinnedWorktreeId).toBe('wt-group-42')
  })

  it('rejects blank or non-string pinnedWorktreeId with invalid_payload', async () => {
    const { ipc, invoke } = makeRegistrar()
    const runDagNode = vi.fn(async () => JOURNALED)
    const { dagStore, threadStore } = stubStores()
    registerTriadPhase2IpcHandlers(ipc, {
      dagStore,
      threadStore,
      getRoles: async () => ROLES,
      runDagNode,
      deliverMentionTarget: async () => JOURNALED,
      isTrustedSender: () => true
    })
    for (const bad of ['   ', 123, null]) {
      const res = await invoke(TRIAD_PHASE2_IPC_CHANNELS.runDagStep, {
        template: TEMPLATE,
        runId: 'run-bad-pin',
        pinnedWorktreeId: bad
      })
      expect(res).toMatchObject({ ok: false, code: 'invalid_payload' })
    }
    expect(runDagNode).not.toHaveBeenCalled()
  })
})

describe('createTriadLiveRuntime pinnedWorktreeId isolation', () => {
  it('uses pinnedWorktreeId directly without resolving or provisioning another worktree', async () => {
    const frames: TriadLiveEventFrame[] = []
    const launchedWorktrees: string[] = []
    const liveBus = createTriadLiveSessionBridge({
      getHost: () => null,
      onHostChanged: () => () => {},
      emit: (frame) => frames.push(frame),
      readLatestAssistantText: async () => null,
      threadStore: { appendMessage: async (msg) => ({ ok: true, value: msg }) },
      now: () => 5_000
    })
    const resolveWorktreeTarget = vi.fn(async () => ({ projectId: 'repo-1', worktreeId: 'wt-bad' }))
    const provisionWorktree = vi.fn(async () => ({
      ok: true as const,
      value: { competitorId: 'executor', worktreeId: 'wt-extra' }
    }))
    const surface: AgentLaunchSurfaceFactory = {
      createStructuredSession: async (args) => {
        launchedWorktrees.push(args.worktreeId)
        return {
          sessionId: 'sess-pinned',
          handle: 'h-1',
          fence: 1,
          firstMessage: { clientMessageId: args.firstMessage?.clientMessageId ?? 'm1' }
        }
      },
      createTerminalAgent: async () => ({ handle: 'term-1' })
    }
    const deliveryRuntime: TriadDeliveryRuntime = {
      getStructuredAgentSessionCreateSupport: async () => ({ supported: true })
    }
    const runtime = createTriadLiveRuntime({
      getDeliveryRuntime: () => deliveryRuntime,
      getFollowUpHost: () => null,
      adapter: { provisionWorktree },
      createSurfaceFactory: () => surface,
      resolveWorktreeTarget,
      resolveThreadProjectId: async () => null,
      liveBus
    })
    const outcome = await runtime.runDagNode({
      runId: 'run-group-42',
      node: NODE,
      agent: 'codex',
      operationId: 'run-group-42:executor:0',
      attemptCount: 0,
      projectId: 'repo-1',
      pinnedWorktreeId: 'wt-group-42'
    })
    expect(outcome.status).toBe('journaled')
    expect(resolveWorktreeTarget).not.toHaveBeenCalled()
    expect(provisionWorktree).not.toHaveBeenCalled()
    expect(launchedWorktrees).toEqual(['wt-group-42'])
    expect(frames).toContainEqual(
      expect.objectContaining({
        kind: 'dag-node-updated',
        runId: 'run-group-42',
        nodeId: 'executor',
        worktreeId: 'wt-group-42',
        sessionId: 'sess-pinned'
      })
    )
  })
})
