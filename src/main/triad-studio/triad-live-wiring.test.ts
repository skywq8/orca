import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import type { TriadDagNode, TriadDagTemplate } from '../../shared/triad-studio/triad-dag-contract'
import { isTriadLiveEventFrame } from '../../shared/triad-studio/triad-live-events'
import type { TriadLiveEventFrame } from '../../shared/triad-studio/triad-live-events'
import type { TriadThreadMessage } from '../../shared/triad-studio/triad-mention-contract'
import type { AgentLaunchSurfaceFactory } from '../agent-launch/agent-launch-surface-factories'
import type { TriadDeliveryRuntime } from './triad-dual-channel-delivery'
import { createTriadLiveSessionBridge, mapTurnOutcomeToStageStatus } from './triad-live-event-bus'
import type { TriadLiveSessionBridge, TriadTurnCompletionHost } from './triad-live-event-bus'
import { createTriadLiveRuntime, pickWorktreeForProject } from './triad-live-runtime'
import type { TriadLiveRuntimeDeps } from './triad-live-runtime'
import { dispatchTriadMentions } from './triad-mention-dispatcher'
import { createTriadThreadStore, type TriadThreadStore } from './triad-thread-store'

type Outcome = 'success' | 'failure' | 'cancellation' | 'superseded'
type Sub = Parameters<TriadTurnCompletionHost['subscribeTurnCompletions']>[0]
type Turn = Parameters<Sub['emit']>[0]

const dirs: string[] = []
// oxfmt-ignore
afterEach(async () => { await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))) })

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'triad-live-'))
  dirs.push(dir)
  return dir
}

// oxfmt-ignore
const scope = { executionHostId: LOCAL_EXECUTION_HOST_ID, wslDistro: null, workspaceId: 'repo::/w', workspaceKind: 'git-worktree' } as const

// oxfmt-ignore
function fakeHost() {
  const subs: Sub[] = []
  const off: number[] = []
  const host: TriadTurnCompletionHost = { subscribeTurnCompletions: (sub) => { const index = subs.push(sub) - 1; return () => off.push(index) } }
  return { host, subs, off }
}

// oxfmt-ignore
function turn(sid: string, outcome: Outcome, text?: string, turnId = `turn-${sid}`): Turn {
  const failure = text === undefined ? undefined : { kind: 'providerResponseFailed' as const, detail: { text, audience: 'person' as const } }
  return { type: 'completion', completion: { scope, sessionId: sid, turnId, outcome, completedAt: 2000, ...(failure === undefined ? {} : { failure }) } }
}

// oxfmt-ignore
const flush = async (): Promise<void> => { await new Promise((resolve) => { setImmediate(resolve) }) }

// oxfmt-ignore
const stubStore: Pick<TriadThreadStore, 'appendMessage'> = { appendMessage: async (message) => ({ ok: true, value: message }) }

// oxfmt-ignore
function mkBridge(options: { host?: TriadTurnCompletionHost | null; replies?: Record<string, string>; store?: Pick<TriadThreadStore, 'appendMessage'> } = {}) {
  const frames: TriadLiveEventFrame[] = []
  const bridge = createTriadLiveSessionBridge({ getHost: () => options.host ?? null, onHostChanged: () => () => {}, emit: (frame) => frames.push(frame), readLatestAssistantText: async (sessionId) => options.replies?.[sessionId] ?? null, threadStore: options.store ?? stubStore, now: () => 9000 })
  return { bridge, frames }
}

const seen: { prompts: string[]; worktrees: string[]; structured: number } = {
  prompts: [],
  worktrees: [],
  structured: 0
}
// oxfmt-ignore
beforeEach(() => { seen.prompts = []; seen.worktrees = []; seen.structured = 0 })

// oxfmt-ignore
const surface: AgentLaunchSurfaceFactory = {
  createStructuredSession: async (args) => {
    seen.structured += 1; seen.prompts.push(JSON.stringify(args.firstMessage?.body ?? null)); seen.worktrees.push(args.worktreeId)
    return { sessionId: 'sess-1', handle: 'h-1', fence: 1, firstMessage: { clientMessageId: args.firstMessage?.clientMessageId ?? 'missing' } }
  },
  createTerminalAgent: async () => ({ handle: 'term-1' })
}

// oxfmt-ignore
const structuredRuntime: TriadDeliveryRuntime = { getStructuredAgentSessionCreateSupport: async () => ({ supported: true }) }

// oxfmt-ignore
function mkRuntime(bus: TriadLiveSessionBridge, over: Partial<TriadLiveRuntimeDeps> = {}) {
  return createTriadLiveRuntime({
    getDeliveryRuntime: () => structuredRuntime, getFollowUpHost: () => null,
    adapter: { provisionWorktree: async (input) => ({ ok: true, value: { competitorId: input.competitorId, worktreeId: 'wt-prov' } }) },
    createSurfaceFactory: () => surface, resolveWorktreeTarget: async () => ({ projectId: 'p-1', worktreeId: 'wt-1' }),
    resolveThreadProjectId: async () => null, liveBus: bus, ...over
  })
}

type LiveRuntime = ReturnType<typeof mkRuntime>

// oxfmt-ignore
function run(runtime: LiveRuntime, node: TriadDagNode, operationId: string, runId = 'run-1', agent = 'claude') { return runtime.runDagNode({ runId, node, agent, operationId, attemptCount: 0 }) }

// oxfmt-ignore
function bindNode(bridge: TriadLiveSessionBridge, sid: string, nodeId: string) { bridge.bindSession(sid, { kind: 'dag-node', runId: 'run-1', nodeId, label: nodeId, attemptCount: 0 }) }

// oxfmt-ignore
function node(over: Partial<TriadDagNode> = {}): TriadDagNode { return { id: 'n', label: 'N', kind: 'agent', agent: 'claude', dependsOn: [], worktreePolicy: 'shared', ...over } }

describe('Triad live wiring', () => {
  it('rejects cross-thread replies and resubscribes on host change', () => {
    const { bridge, frames } = mkBridge()
    // oxfmt-ignore
    const message: TriadThreadMessage = { id: 'm-1', threadId: 'thread-other', role: 'agent', author: 'claude', content: 'hi', mentions: [], dispatches: [], createdAt: 1 }
    // oxfmt-ignore
    const base = { kind: 'thread-reply-appended' as const, seq: 1, timestamp: 1, threadId: 'thread-1', message }
    expect(bridge.publishFrame(base)).toBe(false)
    expect(frames).toEqual([])
    expect(bridge.publishFrame({ ...base, threadId: 'thread-other' })).toBe(true)
    expect(frames).toHaveLength(1)
    const first = fakeHost()
    const second = fakeHost()
    let current = first.host
    // oxfmt-ignore
    const notifiers: (() => void)[] = []
    // oxfmt-ignore
    const switched = createTriadLiveSessionBridge({ getHost: () => current, onHostChanged: (listener) => { notifiers.push(listener); return () => {} }, emit: () => {}, readLatestAssistantText: async () => null, threadStore: stubStore })
    switched.start()
    switched.start()
    expect(first.subs).toHaveLength(1)
    current = second.host
    notifiers[0]?.()
    expect(first.off).toEqual([0])
    expect(second.subs).toHaveLength(1)
    switched.dispose()
    expect(second.off).toEqual([0])
  })

  it('caches a summary and feeds it into a downstream prompt', async () => {
    const host = fakeHost()
    // oxfmt-ignore
    const { bridge, frames } = mkBridge({ host: host.host, replies: { 'sess-1': '  upstream findings  ' } })
    const up = node({ id: 'up', label: 'Upstream', dependsOn: [] })
    // oxfmt-ignore
    const down = node({ id: 'down', label: 'Downstream', dependsOn: ['up'], promptTemplate: 'Use the upstream work' })
    // oxfmt-ignore
    const template: TriadDagTemplate = { version: 1, id: 'tpl', name: 'Tpl', maxConcurrency: 2, nodes: [up, down] }
    bridge.registerRunTemplate('run-1', template)
    expect(bridge.getRunTemplate('run-1')).toBe(template)
    const runtime = mkRuntime(bridge)
    bridge.start()
    bindNode(bridge, 'sess-1', 'up')
    host.subs[0]?.emit(turn('sess-1', 'success'))
    await flush()
    const stopped = frames.length
    host.subs[0]?.emit(turn('sess-1', 'success'))
    host.subs[0]?.onClosed?.('sess-1')
    await flush()
    expect(frames).toHaveLength(stopped)
    // oxfmt-ignore
    expect(frames.at(-1)).toMatchObject({ kind: 'dag-node-updated', runId: 'run-1', nodeId: 'up', status: 'completed', sessionId: 'sess-1', summary: 'upstream findings' })
    expect(bridge.getNodeSummary('run-1', 'up')).toBe('upstream findings')
    const outcome = await run(runtime, down, 'op-down')
    expect(outcome.status).toBe('journaled')
    expect(seen.prompts).toHaveLength(1)
    expect(seen.prompts[0]).toContain('Upstream context')
    expect(seen.prompts[0]).toContain('upstream findings')
  })

  it('maps failure, cancellation and superseded completions and reports closed sessions', async () => {
    const host = fakeHost()
    const { bridge, frames } = mkBridge({ host: host.host })
    bridge.start()
    const outcomes = ['failure', 'cancellation', 'superseded'] as const
    outcomes.forEach((outcome, index) => {
      const sid = `s-${outcome}`
      // oxfmt-ignore
      bridge.bindSession(sid, { kind: 'dag-node', runId: 'run-1', nodeId: `n-${index}`, label: 'N', attemptCount: 0 })
      host.subs[0]?.emit(
        turn(sid, outcome, outcome === 'failure' ? 'provider exploded' : undefined)
      )
    })
    await flush()
    expect(
      frames.map((frame) => (frame.kind === 'dag-node-updated' ? frame.status : null))
    ).toEqual(['failed', 'cancelled', 'cancelled'])
    expect(frames[0]).toMatchObject({ reason: 'provider exploded' })
    expect(mapTurnOutcomeToStageStatus('failure')).toBe('failed')
    expect(mapTurnOutcomeToStageStatus('cancellation')).toBe('cancelled')
    expect(mapTurnOutcomeToStageStatus('superseded')).toBe('cancelled')
    expect(mapTurnOutcomeToStageStatus('success')).toBe('completed')
    bindNode(bridge, 's-closed', 'n-closed')
    host.subs[0]?.onClosed?.('s-closed')
    // oxfmt-ignore
    expect(frames.at(-1)).toMatchObject({ kind: 'dag-node-updated', nodeId: 'n-closed', status: 'failed' })
    const count = frames.length
    host.subs[0]?.onClosed?.('s-closed')
    expect(frames).toHaveLength(count)
  })

  it('provisions isolated nodes and reuses the target worktree for shared nodes', async () => {
    const { bridge } = mkBridge()
    const provisioned: string[] = []
    // oxfmt-ignore
    const runtime = mkRuntime(bridge, { adapter: { provisionWorktree: async (input) => { provisioned.push(input.competitorId); return { ok: true, value: { competitorId: input.competitorId, worktreeId: 'wt-iso' } } } } })
    await run(runtime, node({ id: 'iso', worktreePolicy: 'isolated' }), 'op-iso', 'run-5')
    expect(provisioned).toEqual(['iso'])
    expect(seen.worktrees[0]).toBe('wt-iso')
    await run(runtime, node({ id: 'sha', worktreePolicy: 'shared' }), 'op-sha', 'run-5')
    expect(provisioned).toHaveLength(1)
    expect(seen.worktrees[1]).toBe('wt-1')
  })

  it('forwards execution projectId to worktree target resolution', async () => {
    const { bridge } = mkBridge()
    const hints: { projectId?: string; runId?: string }[] = []
    const runtime = mkRuntime(bridge, {
      resolveWorktreeTarget: async (hint) => {
        hints.push(hint)
        return { projectId: 'repo-b', worktreeId: 'wt-b' }
      }
    })
    await runtime.runDagNode({
      runId: 'run-p',
      node: node({ id: 'pnode' }),
      agent: 'claude',
      operationId: 'op-p',
      attemptCount: 0,
      projectId: 'repo-b'
    })
    expect(hints).toEqual([{ projectId: 'repo-b', runId: 'run-p' }])
    expect(seen.worktrees.at(-1)).toBe('wt-b')
  })

  it('single-flights shared provisioning for parallel nodes in a zero-worktree repo', async () => {
    const { bridge } = mkBridge()
    let release: () => void = () => undefined
    const gate = new Promise<void>((done) => {
      release = done
    })
    const provisionWorktree = vi.fn(async (input: { competitorId: string }) => {
      await gate
      return {
        ok: true as const,
        value: { competitorId: input.competitorId, worktreeId: 'wt-new' }
      }
    })
    const runtime = mkRuntime(bridge, {
      adapter: { provisionWorktree },
      resolveWorktreeTarget: async () => ({ projectId: 'repo-new', worktreeId: null })
    })
    const first = runtime.runDagNode({
      runId: 'run-shared',
      node: node({ id: 'n1', worktreePolicy: 'shared' }),
      agent: 'claude',
      operationId: 'op-n1',
      attemptCount: 0,
      projectId: 'repo-new'
    })
    const second = runtime.runDagNode({
      runId: 'run-shared',
      node: node({ id: 'n2', worktreePolicy: 'shared' }),
      agent: 'claude',
      operationId: 'op-n2',
      attemptCount: 0,
      projectId: 'repo-new'
    })
    await flush()
    expect(provisionWorktree).toHaveBeenCalledTimes(1)
    release()
    const outcomes = await Promise.all([first, second])
    expect(outcomes.map((outcome) => outcome.status)).toEqual(['journaled', 'journaled'])
    expect(seen.worktrees).toEqual(['wt-new', 'wt-new'])
  })

  it('auto-provisions a zero-worktree repo for the first mention delivery', async () => {
    const { bridge } = mkBridge()
    const provisionWorktree = vi.fn(async (input: { competitorId: string }) => ({
      ok: true as const,
      value: { competitorId: input.competitorId, worktreeId: 'wt-mention' }
    }))
    const runtime = mkRuntime(bridge, {
      adapter: { provisionWorktree },
      resolveThreadProjectId: async () => 'repo-new',
      resolveWorktreeTarget: async () => ({ projectId: 'repo-new', worktreeId: null })
    })
    const outcome = await runtime.deliverMentionTarget({
      threadId: 'thread-new',
      messageId: 'msg-new',
      content: '@claude hello',
      targetAgent: 'claude',
      operationId: 'op-mention-new'
    })
    expect(outcome.status).toBe('journaled')
    expect(provisionWorktree).toHaveBeenCalledTimes(1)
    expect(provisionWorktree.mock.calls[0]?.[0]).toMatchObject({ projectId: 'repo-new' })
    expect(seen.worktrees.at(-1)).toBe('wt-mention')
  })

  it('reuses folder workspace targets for isolated nodes without provisioning', async () => {
    const { bridge } = mkBridge()
    const provisionWorktree = vi.fn(async () => ({
      ok: true as const,
      value: { competitorId: 'unused', worktreeId: 'wt-unused' }
    }))
    const runtime = mkRuntime(bridge, {
      adapter: { provisionWorktree },
      resolveWorktreeTarget: async () => ({
        projectId: 'folder-c',
        worktreeId: 'folder:folder-c',
        isFolderWorkspace: true
      })
    })
    const outcome = await runtime.runDagNode({
      runId: 'run-folder',
      node: node({ id: 'nf', worktreePolicy: 'isolated' }),
      agent: 'claude',
      operationId: 'op-folder',
      attemptCount: 0,
      projectId: 'folder-c'
    })
    expect(outcome.status).toBe('journaled')
    expect(provisionWorktree).not.toHaveBeenCalled()
    expect(seen.worktrees.at(-1)).toBe('folder:folder-c')
  })

  it('fails closed when runtime, worktree or agent is unavailable', async () => {
    const { bridge, frames } = mkBridge()
    const fail = { status: 'unconfirmed', neverResend: true }
    expect(
      await run(mkRuntime(bridge, { getDeliveryRuntime: () => null }), node(), 'op-6', 'run-6')
    ).toMatchObject(fail)
    expect(
      await run(
        mkRuntime(bridge, { resolveWorktreeTarget: async () => null }),
        node(),
        'op-6',
        'run-6'
      )
    ).toMatchObject(fail)
    expect(await run(mkRuntime(bridge), node(), 'op-6', 'run-6', 'not-an-agent')).toMatchObject(
      fail
    )
    expect(seen.structured).toBe(0)
    expect(
      frames.some((frame) => frame.kind === 'dag-node-updated' && frame.status === 'failed')
    ).toBe(true)
  })

  it('persists mention replies and reuses the thread session for a follow-up', async () => {
    const store = createTriadThreadStore(await tempDir())
    await store.createThread({ id: 'thread-1', projectId: 'p-1', title: 'T', now: 1000 })
    // oxfmt-ignore
    await store.appendMessage({ id: 'msg-1', threadId: 'thread-1', role: 'user', author: 'wq', content: '@claude please review', mentions: ['claude'], dispatches: [], createdAt: 1100 })
    const host = fakeHost()
    // oxfmt-ignore
    const { bridge, frames } = mkBridge({ host: host.host, replies: { 'sess-1': 'assistant reply' }, store })
    const sent: unknown[][] = []
    // oxfmt-ignore
    const followUp = { send: async (...args: unknown[]) => { sent.push(args); throw new Error('follow-up host error') }, waitForSendSettlement: async () => { throw new Error('unused') }, deps: { store: { getConversation: () => ({ currentFence: 4 }) } } }
    // oxfmt-ignore
    const runtime = mkRuntime(bridge, { getFollowUpHost: () => followUp, resolveThreadProjectId: async () => 'p-1', threadStore: store })
    bridge.start()
    // oxfmt-ignore
    const request = { threadId: 'thread-1', messageId: 'msg-1', targetAgent: 'claude', operationId: 'op-m1' }
    expect((await runtime.deliverMentionTarget(request)).status).toBe('journaled')
    host.subs[0]?.emit(turn('sess-1', 'success'))
    await vi.waitFor(() => {
      expect(frames.some((frame) => frame.kind === 'thread-reply-appended')).toBe(true)
    })
    const replies = frames.filter((frame) => frame.kind === 'thread-reply-appended')
    expect(replies).toHaveLength(1)
    expect(isTriadLiveEventFrame(replies[0])).toBe(true)
    // oxfmt-ignore
    expect(replies[0]).toMatchObject({ threadId: 'thread-1', message: { role: 'agent', author: 'claude', content: 'assistant reply' } })
    const read = await store.readMessages('thread-1')
    expect(read.ok && read.value.map((message) => [message.role, message.content])).toEqual([
      ['user', '@claude please review'],
      ['agent', 'assistant reply']
    ])
    const again = await runtime.deliverMentionTarget({ ...request, operationId: 'op-m2' })
    expect(again).toMatchObject({ status: 'unconfirmed' })
    expect(seen.structured).toBe(1)
    expect(sent).toHaveLength(1)
    expect(JSON.stringify(sent[0])).toContain('please review')
  })

  it('caches and broadcasts a manual completion for a handed-to-terminal node', async () => {
    const { bridge, frames } = mkBridge()
    // oxfmt-ignore
    const terminal: AgentLaunchSurfaceFactory = { createStructuredSession: async () => { throw new Error('unexpected structured launch') }, createTerminalAgent: async () => ({ handle: 'term-1', promptRodeLaunchCommand: true }) }
    // oxfmt-ignore
    const runtime = mkRuntime(bridge, { getDeliveryRuntime: () => ({ getStructuredAgentSessionCreateSupport: async () => ({ supported: false }) }), createSurfaceFactory: () => terminal })
    const outcome = await run(
      runtime,
      node({ id: 'hand', label: 'Hand', agent: 'trae' }),
      'op-hand',
      'run-8',
      'trae'
    )
    expect(outcome.status).toBe('handed-to-terminal')
    // oxfmt-ignore
    const manual = { runId: 'run-8', nodeId: 'hand', summary: 'manual summary', operationId: 'op-hand', worktreeId: 'wt-1' }
    expect(bridge.markManualNodeCompleted(manual)).toBe(true)
    expect(bridge.getNodeSummary('run-8', 'hand')).toBe('manual summary')
    // oxfmt-ignore
    expect(frames.at(-1)).toMatchObject({ kind: 'dag-node-updated', runId: 'run-8', nodeId: 'hand', status: 'completed', deliveryStatus: 'handed-to-terminal', summary: 'manual summary' })
  })

  it('persists and emits a thread reply when the native turn id contains a colon', async () => {
    const store = createTriadThreadStore(await tempDir())
    await store.createThread({ id: 'thread-1', projectId: 'p-1', title: 'T', now: 1000 })
    await store.appendMessage({
      id: 'msg-1',
      threadId: 'thread-1',
      role: 'user',
      author: 'wq',
      content: '@claude review',
      mentions: ['claude'],
      dispatches: [],
      createdAt: 1100
    })
    const host = fakeHost()
    const { bridge, frames } = mkBridge({
      host: host.host,
      replies: { 'sess-1': 'assistant reply' },
      store
    })
    const runtime = mkRuntime(bridge, {
      resolveThreadProjectId: async () => 'p-1',
      threadStore: store
    })
    bridge.start()
    const request = {
      threadId: 'thread-1',
      messageId: 'msg-1',
      targetAgent: 'claude',
      operationId: 'op-colon'
    }
    expect((await runtime.deliverMentionTarget(request)).status).toBe('journaled')
    host.subs[0]?.emit(turn('sess-1', 'success', undefined, 'path:0000000000000001'))
    await vi.waitFor(() => {
      expect(frames.some((frame) => frame.kind === 'thread-reply-appended')).toBe(true)
    })
    const replies = frames.filter((frame) => frame.kind === 'thread-reply-appended')
    expect(replies).toHaveLength(1)
    expect(replies[0]).toMatchObject({
      threadId: 'thread-1',
      message: {
        id: 'reply-77cdd1be7992ae9e47ea0889',
        role: 'agent',
        content: 'assistant reply'
      }
    })
    const read = await store.readMessages('thread-1')
    expect(read.ok && read.value.map((message) => [message.role, message.content])).toEqual([
      ['user', '@claude review'],
      ['agent', 'assistant reply']
    ])
  })

  it('passes dispatched mention content to the first structured session', async () => {
    const store = createTriadThreadStore(await tempDir())
    await store.createThread({ id: 'thread-1', projectId: 'p-1', title: 'T', now: 1000 })
    const { bridge } = mkBridge({ store })
    const runtime = mkRuntime(bridge, {
      resolveThreadProjectId: async () => 'p-1',
      threadStore: store
    })
    // oxfmt-ignore
    const result = await dispatchTriadMentions({ threadId: 'thread-1', messageId: 'msg-m1', content: '@claude please fix auth', knownAgents: ['claude'], deliverToTarget: runtime.deliverMentionTarget, threadStore: store })
    expect(result.ok).toBe(true)
    expect(seen.structured).toBe(1)
    expect(seen.prompts[0]).toContain('please fix auth')
    expect(seen.prompts[0]).not.toContain('You were mentioned in Triad thread')
    const read = await store.readMessages('thread-1')
    expect(read.ok && read.value[0]?.content).toBe('@claude please fix auth')
  })

  it('picks a worktree only from the requested project', () => {
    expect(pickWorktreeForProject([{ id: 'wt-a', repoId: 'repo-a' }], 'repo-b')).toBeNull()
    // oxfmt-ignore
    expect(pickWorktreeForProject([{ id: 'wt-a', repoId: 'repo-a' }])).toEqual({ projectId: 'repo-a', worktreeId: 'wt-a' })
  })
})
