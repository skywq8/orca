import { afterEach, describe, expect, it } from 'vitest'
import * as dag from '../../../../shared/triad-studio/triad-dag-contract'
import type { TriadThreadMessage } from '../../../../shared/triad-studio/triad-mention-contract'
import type {
  TriadLiveAgentOutputFrame,
  TriadLiveDagNodeFrame,
  TriadLiveThreadReplyFrame
} from '../../../../shared/triad-studio/triad-live-events'
import type {
  TriadDagNodeRuntimePayload,
  TriadDagRunStepInput,
  TriadDagRunStepResult
} from '../../../../shared/triad-studio/triad-phase2-channels'
import {
  appendTriadLiveDelta,
  applyTriadLiveEvent,
  emptyTriadLiveSlice,
  reconcileDagStepStates
} from './triad-live-state'
import type { TriadLiveSliceState } from './triad-live-state'
import {
  toDagNode,
  toDagNodeDraft,
  toDagTemplate,
  toDagTemplateDraft,
  useTriadPhase2Store
} from './triad-phase2-store'

function dagFrame(overrides: Partial<TriadLiveDagNodeFrame> = {}): TriadLiveDagNodeFrame {
  return {
    kind: 'dag-node-updated',
    seq: 1,
    timestamp: 1_000,
    runId: 'run-1',
    nodeId: 'node-a',
    status: 'running',
    attemptCount: 0,
    ...overrides
  }
}

function agentOutput(
  overrides: Partial<TriadLiveAgentOutputFrame> = {}
): TriadLiveAgentOutputFrame {
  return {
    kind: 'agent-output-delta',
    seq: 2,
    timestamp: 2_000,
    sessionId: 'session-a',
    text: '',
    ...overrides
  }
}

function message(overrides: Partial<TriadThreadMessage> = {}): TriadThreadMessage {
  return {
    id: 'message-1',
    threadId: 'thread-1',
    role: 'agent',
    author: 'codex',
    content: 'Reply',
    mentions: [],
    dispatches: [],
    createdAt: 1_000,
    ...overrides
  }
}

function replyFrame(msg: TriadThreadMessage, threadId = 'thread-1'): TriadLiveThreadReplyFrame {
  return { kind: 'thread-reply-appended', seq: 1, timestamp: 1_000, threadId, message: msg }
}

function dagNode(overrides: Partial<dag.TriadDagNode> = {}): dag.TriadDagNode {
  return {
    id: 'node-a',
    label: 'Node A',
    kind: 'agent',
    agent: 'claude',
    dependsOn: [],
    gateBefore: false,
    maxRetries: 0,
    ...overrides
  }
}

const originalWindowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window')

function deferred<T>(): {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason?: unknown) => void
} {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

function runDagStepInput(runId: string): TriadDagRunStepInput {
  return {
    runId,
    template: {
      version: dag.TRIAD_DAG_SCHEMA_VERSION,
      id: 'template-1',
      name: 'Template',
      maxConcurrency: 1,
      nodes: [dagNode()]
    }
  }
}

function installTriadWindow(
  runDagStep: (input: TriadDagRunStepInput) => Promise<TriadDagRunStepResult>
): void {
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: { api: { triadPhase2: { runDagStep } } }
  })
}

describe('applyTriadLiveEvent for dag nodes', () => {
  it('projects a frame, updates node metadata, and replaces an existing node', () => {
    let state: TriadLiveSliceState = applyTriadLiveEvent(
      emptyTriadLiveSlice(),
      dagFrame({
        sessionId: 'session-a',
        worktreeId: 'wt-a',
        summary: 'first pass',
        deliveryStatus: 'queued',
        operationId: 'op-1'
      })
    )
    expect(state.dagStates).toEqual([
      {
        nodeId: 'node-a',
        status: 'running',
        attemptCount: 0,
        deliveryStatus: 'queued',
        operationId: 'op-1'
      }
    ])
    expect(state.nodeSummaries).toEqual({ 'node-a': 'first pass' })
    expect(state.nodeWorktreeIds).toEqual({ 'node-a': 'wt-a' })
    expect(state.nodeSessionIds).toEqual({ 'node-a': 'session-a' })
    state = applyTriadLiveEvent(
      state,
      dagFrame({ nodeId: 'node-b', status: 'pending', summary: 'waiting' })
    )
    expect(state.dagStates.map((item) => item.nodeId)).toEqual(['node-a', 'node-b'])
    state = applyTriadLiveEvent(state, dagFrame({ status: 'completed', summary: 'done' }))
    expect(state.dagStates).toHaveLength(2)
    expect(state.dagStates[0]).toEqual({ nodeId: 'node-a', status: 'completed', attemptCount: 0 })
    expect(state.nodeSummaries).toEqual({ 'node-a': 'done', 'node-b': 'waiting' })
  })

  it('clears the live delta only when a terminal frame carries the session id', () => {
    let state = applyTriadLiveEvent(emptyTriadLiveSlice(), agentOutput({ text: 'partial output' }))
    expect(state.liveDeltas).toEqual({ 'session-a': 'partial output' })
    state = applyTriadLiveEvent(state, dagFrame({ status: 'completed' }))
    expect(state.liveDeltas).toEqual({ 'session-a': 'partial output' })
    state = applyTriadLiveEvent(state, dagFrame({ status: 'completed', sessionId: 'session-a' }))
    expect(state.liveDeltas).toEqual({})
    state = applyTriadLiveEvent(state, agentOutput({ sessionId: 'session-b', text: 'other' }))
    state = applyTriadLiveEvent(state, dagFrame({ status: 'failed', sessionId: 'session-b' }))
    expect(state.liveDeltas).toEqual({})
    state = applyTriadLiveEvent(state, agentOutput({ sessionId: 'session-c', text: 'third' }))
    state = applyTriadLiveEvent(state, dagFrame({ status: 'cancelled', sessionId: 'session-c' }))
    expect(state.liveDeltas).toEqual({})
  })

  it('ignores dag-node-updated frames from another active run', () => {
    const active: TriadLiveSliceState = { ...emptyTriadLiveSlice(), activeDagRunId: 'run-b' }
    expect(applyTriadLiveEvent(active, dagFrame({ runId: 'run-a', summary: 'stale' }))).toBe(active)
    const accepted = applyTriadLiveEvent(active, dagFrame({ runId: 'run-b', summary: 'fresh' }))
    expect(accepted.nodeSummaries).toEqual({ 'node-a': 'fresh' })
    expect(accepted.dagStates.map((item) => item.nodeId)).toEqual(['node-a'])
  })
})

function dagState(overrides: Partial<TriadDagNodeRuntimePayload> = {}): TriadDagNodeRuntimePayload {
  return {
    nodeId: 'node-a',
    status: 'completed',
    attemptCount: 1,
    deliveryStatus: 'journaled',
    operationId: 'op-1',
    ...overrides
  }
}

describe('reconcileDagStepStates with live completion frames', () => {
  it('keeps a journaled completed step running until its terminal frame arrives', () => {
    const step = dagState()
    const initialState = emptyTriadLiveSlice()
    expect(reconcileDagStepStates(initialState, [step], true)).toEqual([
      { ...step, status: 'running' }
    ])
    const finished = applyTriadLiveEvent(
      initialState,
      dagFrame({ status: 'completed', operationId: 'op-1' })
    )
    expect(finished.liveFinishedNodes).toEqual({ 'node-a': 'op-1' })
    expect(reconcileDagStepStates(finished, [step], true)).toEqual([step])
    const noOperation = dagState({ operationId: undefined })
    expect(reconcileDagStepStates(finished, [noOperation], true)).toEqual([noOperation])
    expect(
      reconcileDagStepStates(finished, [dagState({ operationId: 'op-2' })], true)[0]?.status
    ).toBe('running')
  })

  it('keeps gate completions and non-live callers immediate', () => {
    const state = emptyTriadLiveSlice()
    const gate: TriadDagNodeRuntimePayload = {
      nodeId: 'gate',
      status: 'completed',
      attemptCount: 0
    }
    const step = dagState()
    expect(reconcileDagStepStates(state, [gate], true)).toEqual([gate])
    expect(reconcileDagStepStates(state, [step], false)).toEqual([step])
  })

  it('records terminal operations and forgets them when the node runs again', () => {
    const done = applyTriadLiveEvent(
      emptyTriadLiveSlice(),
      dagFrame({ status: 'failed', operationId: 'op-7' })
    )
    expect(done.liveFinishedNodes).toEqual({ 'node-a': 'op-7' })
    const noOperation = applyTriadLiveEvent(
      emptyTriadLiveSlice(),
      dagFrame({ status: 'cancelled' })
    )
    expect(noOperation.liveFinishedNodes).toEqual({ 'node-a': 'done' })
    const running = applyTriadLiveEvent(done, dagFrame({ status: 'running' }))
    expect(running.liveFinishedNodes).toEqual({})
    expect(
      reconcileDagStepStates(running, [dagState({ operationId: 'op-7' })], true)[0]?.status
    ).toBe('running')
  })

  it('clears a stale live completion marker when a reworked node returns to pending', () => {
    const completed = applyTriadLiveEvent(
      emptyTriadLiveSlice(),
      dagFrame({ status: 'completed', operationId: 'op-rework-1' })
    )
    expect(completed.liveFinishedNodes).toEqual({ 'node-a': 'op-rework-1' })
    const pending = applyTriadLiveEvent(
      completed,
      dagFrame({ status: 'pending', operationId: 'op-rework-1' })
    )
    expect(pending.liveFinishedNodes).toEqual({})
    const reworkedState = reconcileDagStepStates(
      pending,
      [dagState({ attemptCount: 2, operationId: 'op-rework-2' })],
      true
    )
    expect(reworkedState[0]?.status).toBe('running')
  })
})

describe('applyTriadLiveEvent for thread replies', () => {
  it('drops mismatched frames, dedupes by id, and clears thread deltas on append', () => {
    const initial: TriadLiveSliceState = {
      ...emptyTriadLiveSlice(),
      threadDeltas: { 'thread-1': 'draft' }
    }
    const mismatched = applyTriadLiveEvent(initial, replyFrame(message({ threadId: 'thread-2' })))
    expect(mismatched).toBe(initial)
    const first = message()
    const appended = applyTriadLiveEvent(initial, replyFrame(first))
    expect(appended.messages).toEqual([first])
    expect(appended.threadDeltas).toEqual({})
    const again: TriadLiveSliceState = {
      ...appended,
      threadDeltas: { 'thread-1': 'incoming' }
    }
    expect(applyTriadLiveEvent(again, replyFrame(first))).toBe(again)
  })

  it('updates live and thread deltas for agent output', () => {
    const state = applyTriadLiveEvent(
      emptyTriadLiveSlice(),
      agentOutput({ threadId: 'thread-1', text: 'Hel' })
    )
    const next = applyTriadLiveEvent(state, agentOutput({ threadId: 'thread-1', text: 'lo' }))
    expect(next.liveDeltas).toEqual({ 'session-a': 'Hello' })
    expect(next.threadDeltas).toEqual({ 'thread-1': 'Hello' })
  })
})

describe('appendTriadLiveDelta', () => {
  it('keeps the trailing maxChars code points without splitting surrogate pairs', () => {
    expect(appendTriadLiveDelta('abc', 'def')).toBe('abcdef')
    expect(appendTriadLiveDelta('1234', '56', 4)).toBe('3456')
    const emojiTail = appendTriadLiveDelta('a😀', '🎉', 2)
    expect(emojiTail).toBe('😀🎉')
    expect(Array.from(emojiTail)).toHaveLength(2)
    expect(appendTriadLiveDelta('😀', 'b', 0)).toBe('😀b')
  })
})

describe('DAG draft worktreePolicy round trip', () => {
  it('keeps isolated and shared policies and defaults missing ones to isolated', () => {
    for (const policy of ['isolated', 'shared'] as const) {
      const node = dagNode({ worktreePolicy: policy })
      expect(toDagNode(toDagNodeDraft(node))).toEqual(node)
    }
    const withoutPolicy = dagNode()
    expect(toDagNodeDraft(withoutPolicy).worktreePolicy).toBe(dag.TRIAD_DEFAULT_WORKTREE_POLICY)
    expect(toDagNode(toDagNodeDraft(withoutPolicy)).worktreePolicy).toBe(
      dag.TRIAD_DEFAULT_WORKTREE_POLICY
    )
  })
})

describe('DAG draft promptTemplate round trip', () => {
  it('keeps a prompt verbatim and omits blank prompts', () => {
    const node = dagNode({
      promptTemplate: 'Review README.md',
      worktreePolicy: dag.TRIAD_DEFAULT_WORKTREE_POLICY
    })
    expect(toDagNodeDraft(node).promptTemplate).toBe('Review README.md')
    expect(toDagNode(toDagNodeDraft(node))).toEqual(node)
    const blank = dagNode({ promptTemplate: '   ' })
    expect(toDagNode(toDagNodeDraft(blank)).promptTemplate).toBeUndefined()
    expect(toDagNodeDraft(dagNode()).promptTemplate).toBe('')
  })
})

describe('DAG template draft round trip', () => {
  it('keeps model, reasoning effort, role label, position, and loop edges', () => {
    const coordinator = dagNode({
      id: 'plan',
      label: 'Plan',
      model: 'claude-sonnet-4-6',
      reasoningEffort: 'high',
      roleLabel: '协调者',
      position: { x: 10, y: 20 },
      worktreePolicy: 'isolated'
    })
    const executor = dagNode({
      id: 'build',
      label: 'Build',
      agent: 'executor',
      dependsOn: ['plan'],
      model: 'gpt-5.4-codex',
      reasoningEffort: 'medium',
      roleLabel: '执行者',
      position: { x: 30, y: 40 },
      worktreePolicy: 'shared'
    })
    const template: dag.TriadDagTemplate = {
      version: dag.TRIAD_DAG_SCHEMA_VERSION,
      id: 'template-1',
      name: 'Template',
      maxConcurrency: 1,
      nodes: [coordinator, executor],
      loopEdges: [
        {
          id: 'loop-1',
          fromNodeId: 'build',
          toNodeId: 'plan',
          condition: 'on-failure',
          maxIterations: 2
        }
      ]
    }
    const draft = toDagTemplateDraft(template)
    expect(draft.nodes[0]).toMatchObject({
      model: 'claude-sonnet-4-6',
      reasoningEffort: 'high',
      roleLabel: '协调者',
      position: { x: 10, y: 20 }
    })
    expect(draft.loopEdges).toEqual(template.loopEdges)
    expect(toDagTemplate(draft)).toEqual(template)
  })
})

describe('useTriadPhase2Store.runDagStep activeDagRunId', () => {
  afterEach(() => {
    if (originalWindowDescriptor === undefined) {
      Reflect.deleteProperty(globalThis, 'window')
    } else {
      Object.defineProperty(globalThis, 'window', originalWindowDescriptor)
    }
    useTriadPhase2Store.setState({ ...emptyTriadLiveSlice(), dagPaused: false, error: null })
  })

  it('optimistically activates the run so early live frames are accepted', async () => {
    useTriadPhase2Store.setState({ ...emptyTriadLiveSlice(), activeDagRunId: 'run-a' })
    const pending = deferred<TriadDagRunStepResult>()
    installTriadWindow(() => pending.promise)
    const step = useTriadPhase2Store.getState().runDagStep(runDagStepInput('run-b'))
    expect(useTriadPhase2Store.getState().activeDagRunId).toBe('run-b')
    useTriadPhase2Store
      .getState()
      .applyLiveEvent(dagFrame({ runId: 'run-b', summary: 'arrived early' }))
    expect(useTriadPhase2Store.getState().dagStates).toEqual([
      { nodeId: 'node-a', status: 'running', attemptCount: 0 }
    ])
    expect(useTriadPhase2Store.getState().nodeSummaries).toEqual({ 'node-a': 'arrived early' })
    pending.resolve({ ok: true, paused: false, stalled: false, states: [] })
    await step
    expect(useTriadPhase2Store.getState().activeDagRunId).toBe('run-b')
  })

  it('rolls back to the previous run when an unclaimed step returns not ok', async () => {
    useTriadPhase2Store.setState({ ...emptyTriadLiveSlice(), activeDagRunId: 'run-a' })
    const pending = deferred<TriadDagRunStepResult>()
    installTriadWindow(() => pending.promise)
    const step = useTriadPhase2Store.getState().runDagStep(runDagStepInput('run-b'))
    expect(useTriadPhase2Store.getState().activeDagRunId).toBe('run-b')
    pending.resolve({
      ok: false,
      code: 'dag_step_failed',
      message: 'step rejected',
      paused: false,
      stalled: false,
      states: []
    })
    await step
    expect(useTriadPhase2Store.getState().activeDagRunId).toBe('run-a')
    expect(useTriadPhase2Store.getState().error).toBe('dag_step_failed: step rejected')
  })

  it('rolls back to the previous run when an unclaimed step rejects', async () => {
    useTriadPhase2Store.setState({ ...emptyTriadLiveSlice(), activeDagRunId: 'run-a' })
    const pending = deferred<TriadDagRunStepResult>()
    installTriadWindow(() => pending.promise)
    const step = useTriadPhase2Store.getState().runDagStep(runDagStepInput('run-b'))
    pending.reject(new Error('transport down'))
    const result = await step
    expect(result.ok).toBe(false)
    expect(useTriadPhase2Store.getState().activeDagRunId).toBe('run-a')
    expect(useTriadPhase2Store.getState().error).toBe('transport down')
  })

  it('keeps a newer run active when earlier steps settle out of order', async () => {
    useTriadPhase2Store.setState({ ...emptyTriadLiveSlice(), activeDagRunId: 'run-a' })
    const first = deferred<TriadDagRunStepResult>()
    installTriadWindow(() => first.promise)
    const firstStep = useTriadPhase2Store.getState().runDagStep(runDagStepInput('run-b'))
    const second = deferred<TriadDagRunStepResult>()
    installTriadWindow(() => second.promise)
    const secondStep = useTriadPhase2Store.getState().runDagStep(runDagStepInput('run-c'))
    expect(useTriadPhase2Store.getState().activeDagRunId).toBe('run-c')
    first.resolve({
      ok: false,
      code: 'dag_step_failed',
      message: 'stale failure',
      paused: false,
      stalled: false,
      states: []
    })
    await firstStep
    expect(useTriadPhase2Store.getState().activeDagRunId).toBe('run-c')
    second.resolve({ ok: true, paused: false, stalled: false, states: [] })
    await secondStep
    expect(useTriadPhase2Store.getState().activeDagRunId).toBe('run-c')
  })
})
