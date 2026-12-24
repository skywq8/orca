import { translate } from '@/i18n/i18n'
import {
  TRIAD_THREADS_PROJECT_SOFT_LIMIT,
  type TriadThreadMessage
} from '../../../../shared/triad-studio/triad-mention-contract'
import type {
  TriadThreadListPayload,
  TriadDagNodeRuntimePayload
} from '../../../../shared/triad-studio/triad-phase2-channels'
import { projectDagNodeRuntimeFromLiveFrame } from '../../../../shared/triad-studio/triad-live-events'
import type {
  TriadLiveAgentOutputFrame,
  TriadLiveDagNodeFrame,
  TriadLiveEventFrame,
  TriadLiveThreadReplyFrame
} from '../../../../shared/triad-studio/triad-live-events'

export const TRIAD_LIVE_DELTA_MAX_CHARS = 2_000

export function triadDesktopOnlyMessage(): string {
  return translate('triad.web.desktopOnly', 'Triad Mode requires the Orca desktop app.')
}

export type TriadLiveSliceState = {
  dagStates: TriadDagNodeRuntimePayload[]
  messages: TriadThreadMessage[]
  nodeSummaries: Record<string, string>
  nodeWorktreeIds: Record<string, string>
  nodeSessionIds: Record<string, string>
  liveDeltas: Record<string, string>
  threadDeltas: Record<string, string>
  liveFinishedNodes: Record<string, string>
  activeDagRunId: string | null
}

export type TriadFailure = { ok: false; code: string; message: string }

export function triadErrorMessage(caught: unknown): string {
  return caught instanceof Error ? caught.message : String(caught)
}

export function triadFailure(caught: unknown): TriadFailure {
  return { ok: false, code: 'triad_phase2_client_error', message: triadErrorMessage(caught) }
}

export function describeTriadResult(code: string, message: string): string {
  return `${code}: ${message}`
}

export function emptyTriadThreadPayload(message: string): TriadThreadListPayload {
  return {
    ok: false,
    threads: [],
    archiveHint: {
      shouldSuggestArchive: false,
      count: 0,
      softLimit: TRIAD_THREADS_PROJECT_SOFT_LIMIT
    },
    warning: message
  }
}

export function emptyTriadLiveSlice(): TriadLiveSliceState {
  return {
    dagStates: [],
    messages: [],
    nodeSummaries: {},
    nodeWorktreeIds: {},
    nodeSessionIds: {},
    liveDeltas: {},
    threadDeltas: {},
    liveFinishedNodes: {},
    activeDagRunId: null
  }
}

export function emptyTriadLiveDagSlice(): Pick<
  TriadLiveSliceState,
  | 'dagStates'
  | 'nodeSummaries'
  | 'nodeWorktreeIds'
  | 'nodeSessionIds'
  | 'liveDeltas'
  | 'liveFinishedNodes'
  | 'activeDagRunId'
> {
  return {
    dagStates: [],
    nodeSummaries: {},
    nodeWorktreeIds: {},
    nodeSessionIds: {},
    liveDeltas: {},
    liveFinishedNodes: {},
    activeDagRunId: null
  }
}

export function appendTriadLiveDelta(
  prev: string,
  chunk: string,
  maxChars: number = TRIAD_LIVE_DELTA_MAX_CHARS
): string {
  const combined = `${prev}${chunk}`
  if (!Number.isFinite(maxChars) || maxChars <= 0) {
    return combined
  }
  const chars = Array.from(combined)
  const limit = Math.floor(maxChars)
  return chars.length > limit ? chars.slice(chars.length - limit).join('') : combined
}

function withoutKey(record: Record<string, string>, key: string): Record<string, string> {
  const next = { ...record }
  Reflect.deleteProperty(next, key)
  return next
}

function nextFinishedNodes(
  record: Record<string, string>,
  frame: TriadLiveDagNodeFrame
): Record<string, string> {
  if (frame.status === 'running' || frame.status === 'pending') {
    return record[frame.nodeId] === undefined ? record : withoutKey(record, frame.nodeId)
  }
  if (frame.status === 'completed' || frame.status === 'failed' || frame.status === 'cancelled') {
    return { ...record, [frame.nodeId]: frame.operationId ?? 'done' }
  }
  return record
}

export function reconcileDagStepStates(
  state: Pick<TriadLiveSliceState, 'liveFinishedNodes'>,
  nextStates: readonly TriadDagNodeRuntimePayload[],
  expectLiveCompletion: boolean
): TriadDagNodeRuntimePayload[] {
  return nextStates.map((next) => {
    if (
      !expectLiveCompletion ||
      next.deliveryStatus !== 'journaled' ||
      next.status !== 'completed'
    ) {
      return next
    }
    const doneOp = state.liveFinishedNodes[next.nodeId]
    const confirmed =
      doneOp !== undefined &&
      (next.operationId === undefined || doneOp === 'done' || doneOp === next.operationId)
    return confirmed ? next : { ...next, status: 'running' }
  })
}

function applyDagNodeFrame(
  state: TriadLiveSliceState,
  frame: TriadLiveDagNodeFrame
): TriadLiveSliceState {
  if (state.activeDagRunId !== null && frame.runId !== state.activeDagRunId) {
    return state
  }
  const projected = projectDagNodeRuntimeFromLiveFrame(frame)
  const known = state.dagStates.some((item) => item.nodeId === projected.nodeId)
  const dagStates = known
    ? state.dagStates.map((item) => (item.nodeId === projected.nodeId ? projected : item))
    : [...state.dagStates, projected]
  const next: TriadLiveSliceState = {
    ...state,
    dagStates,
    liveFinishedNodes: nextFinishedNodes(state.liveFinishedNodes, frame),
    nodeSummaries:
      frame.summary === undefined
        ? state.nodeSummaries
        : { ...state.nodeSummaries, [projected.nodeId]: frame.summary },
    nodeWorktreeIds:
      frame.worktreeId === undefined
        ? state.nodeWorktreeIds
        : { ...state.nodeWorktreeIds, [projected.nodeId]: frame.worktreeId },
    nodeSessionIds:
      frame.sessionId === undefined
        ? state.nodeSessionIds
        : { ...state.nodeSessionIds, [projected.nodeId]: frame.sessionId }
  }
  if (frame.sessionId === undefined) {
    return next
  }
  if (
    projected.status !== 'completed' &&
    projected.status !== 'failed' &&
    projected.status !== 'cancelled'
  ) {
    return next
  }
  return { ...next, liveDeltas: withoutKey(state.liveDeltas, frame.sessionId) }
}

function applyThreadReplyFrame(
  state: TriadLiveSliceState,
  frame: TriadLiveThreadReplyFrame
): TriadLiveSliceState {
  if (frame.message.threadId !== frame.threadId) {
    return state
  }
  if (state.messages.some((item) => item.id === frame.message.id)) {
    return state
  }
  return {
    ...state,
    messages: [...state.messages, frame.message],
    threadDeltas: withoutKey(state.threadDeltas, frame.threadId)
  }
}

function applyAgentOutputFrame(
  state: TriadLiveSliceState,
  frame: TriadLiveAgentOutputFrame
): TriadLiveSliceState {
  const liveDeltas = {
    ...state.liveDeltas,
    [frame.sessionId]: appendTriadLiveDelta(state.liveDeltas[frame.sessionId] ?? '', frame.text)
  }
  if (frame.threadId === undefined) {
    return { ...state, liveDeltas }
  }
  const threadId = frame.threadId
  return {
    ...state,
    liveDeltas,
    threadDeltas: {
      ...state.threadDeltas,
      [threadId]: appendTriadLiveDelta(state.threadDeltas[threadId] ?? '', frame.text)
    }
  }
}

export function applyTriadLiveEvent(
  state: TriadLiveSliceState,
  frame: TriadLiveEventFrame
): TriadLiveSliceState {
  if (frame.kind === 'dag-node-updated') {
    return applyDagNodeFrame(state, frame)
  }
  if (frame.kind === 'thread-reply-appended') {
    return applyThreadReplyFrame(state, frame)
  }
  return applyAgentOutputFrame(state, frame)
}
