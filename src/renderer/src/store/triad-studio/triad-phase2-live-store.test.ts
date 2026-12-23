import { describe, expect, it } from 'vitest'
import * as dag from '../../../../shared/triad-studio/triad-dag-contract'
import type { TriadThreadMessage } from '../../../../shared/triad-studio/triad-mention-contract'
import type {
  TriadLiveAgentOutputFrame,
  TriadLiveDagNodeFrame,
  TriadLiveThreadReplyFrame
} from '../../../../shared/triad-studio/triad-live-events'
import type { TriadDagNodeRuntimePayload } from '../../../../shared/triad-studio/triad-phase2-channels'
import {
  appendTriadLiveDelta,
  applyTriadLiveEvent,
  emptyTriadLiveSlice,
  reconcileDagStepStates
} from './triad-live-state'
import type { TriadLiveSliceState } from './triad-live-state'
import { toDagNode, toDagNodeDraft } from './triad-phase2-store'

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
