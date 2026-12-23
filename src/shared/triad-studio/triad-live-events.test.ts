import { describe, expect, it } from 'vitest'
import {
  buildDownstreamDagPrompt,
  isTriadLiveEventFrame,
  projectDagNodeRuntimeFromLiveFrame,
  TRIAD_LIVE_SUMMARY_MAX_CHARS,
  truncateTriadSummary
} from './triad-live-events'
import type {
  TriadLiveAgentOutputFrame,
  TriadLiveDagNodeFrame,
  TriadLiveThreadReplyFrame
} from './triad-live-events'

const dispatch = {
  operationId: 'op-1',
  targetAgent: 'claude',
  mode: 'parallel',
  status: 'journaled'
} as const

const dagFrame: TriadLiveDagNodeFrame = {
  kind: 'dag-node-updated',
  seq: 1,
  timestamp: 1_700_000_000_000,
  runId: 'run-1',
  nodeId: 'node-1',
  status: 'running',
  attemptCount: 1,
  deliveryStatus: 'queued',
  operationId: 'op-1',
  reason: 'scheduled',
  sessionId: 'session-1',
  worktreeId: 'wt-1',
  summary: 'partial output'
}

const replyFrame: TriadLiveThreadReplyFrame = {
  kind: 'thread-reply-appended',
  seq: 2,
  timestamp: 1_700_000_000_001,
  threadId: 'thread-1',
  message: {
    id: 'msg-1',
    threadId: 'thread-1',
    role: 'agent',
    author: 'codex',
    content: 'Done',
    mentions: ['claude'],
    dispatches: [dispatch],
    createdAt: 1_700_000_000_000
  }
}

const deltaFrame: TriadLiveAgentOutputFrame = {
  kind: 'agent-output-delta',
  seq: 3,
  timestamp: 1_700_000_000_002,
  sessionId: 'session-1',
  runId: 'run-1',
  nodeId: 'node-1',
  threadId: 'thread-1',
  text: 'hello'
}

describe('truncateTriadSummary', () => {
  it('returns an empty string for blank text', () => {
    expect(truncateTriadSummary('')).toBe('')
    expect(truncateTriadSummary(' \n\t ')).toBe('')
  })

  it('returns trimmed text within the limit unchanged', () => {
    expect(truncateTriadSummary('  hello world  ')).toBe('hello world')
    expect(truncateTriadSummary('abcde', 5)).toBe('abcde')
  })

  it('truncates by code point and appends an ellipsis without splitting emoji', () => {
    expect(truncateTriadSummary('abcdef', 4)).toBe('abc…')
    expect(truncateTriadSummary('😀😀😀', 2)).toBe('😀…')
    expect(Array.from(truncateTriadSummary('😀😀😀', 2))).toHaveLength(2)
  })

  it('keeps exactly maxChars emoji instead of truncating by UTF-16 length', () => {
    const emoji = '😀'.repeat(4)
    expect(emoji.length).toBe(8)
    expect(truncateTriadSummary(emoji, 4)).toBe(emoji)
  })

  it('falls back to the default limit for invalid maxChars', () => {
    const long = 'x'.repeat(TRIAD_LIVE_SUMMARY_MAX_CHARS + 1)
    const truncated = `${'x'.repeat(TRIAD_LIVE_SUMMARY_MAX_CHARS - 1)}…`
    expect(truncateTriadSummary(long, 0)).toBe(truncated)
    expect(truncateTriadSummary(long, Number.NaN)).toBe(truncated)
  })

  it('returns a lone ellipsis when only one character fits', () => {
    expect(truncateTriadSummary('hello', 1)).toBe('…')
  })
})

describe('buildDownstreamDagPrompt', () => {
  it('returns the trimmed base prompt when there are no non-empty summaries', () => {
    expect(buildDownstreamDagPrompt({ basePrompt: '  Do it  ', upstreamSummaries: [] })).toBe(
      'Do it'
    )
    expect(
      buildDownstreamDagPrompt({
        basePrompt: 'Do it',
        upstreamSummaries: [
          { nodeId: 'a', label: 'A', summary: '   ' },
          { nodeId: 'b', label: 'B', summary: '' }
        ]
      })
    ).toBe('Do it')
  })

  it('joins non-empty upstream summaries in order', () => {
    expect(
      buildDownstreamDagPrompt({
        basePrompt: 'Ship it',
        upstreamSummaries: [
          { nodeId: 'root', label: 'Root', summary: '  Found the cause.  ' },
          { nodeId: 'skip', label: 'Skip', summary: '   ' },
          { nodeId: 'exec', label: 'Exec', summary: 'Patched.' }
        ]
      })
    ).toBe(
      'Upstream context:\n[Root (root)]\nFound the cause.\n\n[Exec (exec)]\nPatched.\n\nTask:\nShip it'
    )
  })

  it('truncates over-long upstream summaries', () => {
    expect(
      buildDownstreamDagPrompt({
        basePrompt: 'Ship it',
        upstreamSummaries: [{ nodeId: 'exec', label: 'Exec', summary: 'abcdefgh' }],
        maxSummaryChars: 4
      })
    ).toBe('Upstream context:\n[Exec (exec)]\nabc…\n\nTask:\nShip it')
  })
})

describe('projectDagNodeRuntimeFromLiveFrame', () => {
  it('keeps runtime fields only and drops frame or host metadata', () => {
    const projected = projectDagNodeRuntimeFromLiveFrame(dagFrame)
    expect(projected).toEqual({
      nodeId: 'node-1',
      status: 'running',
      attemptCount: 1,
      deliveryStatus: 'queued',
      operationId: 'op-1',
      reason: 'scheduled'
    })
    expect(Object.keys(projected).sort()).toEqual([
      'attemptCount',
      'deliveryStatus',
      'nodeId',
      'operationId',
      'reason',
      'status'
    ])
    expect(projected).not.toHaveProperty('sessionId')
    expect(projected).not.toHaveProperty('worktreeId')
    expect(projected).not.toHaveProperty('summary')
    expect(projected).not.toHaveProperty('runId')
  })
})

describe('isTriadLiveEventFrame', () => {
  it('accepts all three valid frame kinds including optional fields', () => {
    expect(isTriadLiveEventFrame(dagFrame)).toBe(true)
    expect(isTriadLiveEventFrame(replyFrame)).toBe(true)
    expect(isTriadLiveEventFrame(deltaFrame)).toBe(true)
    expect(
      isTriadLiveEventFrame({
        kind: 'dag-node-updated',
        seq: 4,
        timestamp: 5,
        runId: 'run-2',
        nodeId: 'node-2',
        status: 'pending',
        attemptCount: 0
      })
    ).toBe(true)
    expect(
      isTriadLiveEventFrame({
        kind: 'agent-output-delta',
        seq: 6,
        timestamp: 7,
        sessionId: 'session-2',
        text: ''
      })
    ).toBe(true)
  })

  it('rejects malformed envelopes', () => {
    expect(isTriadLiveEventFrame(null)).toBe(false)
    expect(isTriadLiveEventFrame([])).toBe(false)
    expect(isTriadLiveEventFrame({ ...dagFrame, seq: undefined })).toBe(false)
    expect(isTriadLiveEventFrame({ ...dagFrame, timestamp: Number.NaN })).toBe(false)
    expect(isTriadLiveEventFrame({ ...dagFrame, kind: 'unknown-kind' })).toBe(false)
  })

  it('rejects invalid dag-node-updated payloads', () => {
    expect(isTriadLiveEventFrame({ ...dagFrame, status: 'paused' })).toBe(false)
    expect(isTriadLiveEventFrame({ ...dagFrame, deliveryStatus: 'lost' })).toBe(false)
    expect(isTriadLiveEventFrame({ ...dagFrame, attemptCount: -1 })).toBe(false)
    expect(isTriadLiveEventFrame({ ...dagFrame, attemptCount: 1.5 })).toBe(false)
    expect(isTriadLiveEventFrame({ ...dagFrame, summary: 42 })).toBe(false)
    expect(isTriadLiveEventFrame({ ...dagFrame, reason: null })).toBe(false)
  })

  it('rejects invalid thread-reply-appended payloads', () => {
    expect(isTriadLiveEventFrame({ ...replyFrame, message: null })).toBe(false)
    expect(isTriadLiveEventFrame({ ...replyFrame, message: [] })).toBe(false)
    expect(isTriadLiveEventFrame({ ...replyFrame, message: {} })).toBe(false)
    expect(
      isTriadLiveEventFrame({
        ...replyFrame,
        message: { ...replyFrame.message, role: 'moderator' }
      })
    ).toBe(false)
    expect(
      isTriadLiveEventFrame({
        ...replyFrame,
        message: { ...replyFrame.message, createdAt: Number.NaN }
      })
    ).toBe(false)
    expect(
      isTriadLiveEventFrame({
        ...replyFrame,
        message: { ...replyFrame.message, dispatches: [{ ...dispatch, mode: 'serial' }] }
      })
    ).toBe(false)
    expect(
      isTriadLiveEventFrame({
        ...replyFrame,
        message: { ...replyFrame.message, dispatches: [{ ...dispatch, status: 'lost' }] }
      })
    ).toBe(false)
  })

  it('rejects invalid agent-output-delta payloads', () => {
    expect(isTriadLiveEventFrame({ ...deltaFrame, threadId: 7 })).toBe(false)
    expect(isTriadLiveEventFrame({ ...deltaFrame, text: null })).toBe(false)
  })
})
