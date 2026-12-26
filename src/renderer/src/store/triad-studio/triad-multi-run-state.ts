import {
  deriveConfirmedFinishedNodes,
  prepareTriadDagResumeStates,
  type TriadDagRunRecord
} from '../../../../shared/triad-studio/triad-dag-run-history'
import {
  projectDagNodeRuntimeFromLiveFrame,
  type TriadLiveDagNodeFrame
} from '../../../../shared/triad-studio/triad-live-events'
import type { TriadDagNodeRuntimePayload } from '../../../../shared/triad-studio/triad-phase2-channels'
import { reconcileDagStepStates } from './triad-live-state'

export type TriadSingleRunLiveState = {
  dagStates: TriadDagNodeRuntimePayload[]
  nodeSummaries: Record<string, string>
  nodeWorktreeIds: Record<string, string>
  nodeSessionIds: Record<string, string>
  liveFinishedNodes: Record<string, string>
  dagPaused: boolean
  error: string | null
}

export type TriadMultiRunMap = Record<string, TriadSingleRunLiveState>

export function emptyTriadSingleRunLiveState(): TriadSingleRunLiveState {
  return {
    dagStates: [],
    nodeSummaries: {},
    nodeWorktreeIds: {},
    nodeSessionIds: {},
    liveFinishedNodes: {},
    dagPaused: false,
    error: null
  }
}

function nextFinishedNodes(
  record: Record<string, string>,
  frame: TriadLiveDagNodeFrame
): Record<string, string> {
  if (frame.status === 'running' || frame.status === 'pending') {
    if (record[frame.nodeId] === undefined) {
      return record
    }
    const next = { ...record }
    Reflect.deleteProperty(next, frame.nodeId)
    return next
  }
  if (frame.status === 'completed' || frame.status === 'failed' || frame.status === 'cancelled') {
    return { ...record, [frame.nodeId]: frame.operationId ?? 'done' }
  }
  return record
}

export function applyTriadMultiRunDagFrame(
  runsById: TriadMultiRunMap,
  frame: TriadLiveDagNodeFrame
): TriadMultiRunMap {
  const prev = runsById[frame.runId] ?? emptyTriadSingleRunLiveState()
  const projected = projectDagNodeRuntimeFromLiveFrame(frame)
  const known = prev.dagStates.some((item) => item.nodeId === projected.nodeId)
  const dagStates = known
    ? prev.dagStates.map((item) => (item.nodeId === projected.nodeId ? projected : item))
    : [...prev.dagStates, projected]
  const nextRun: TriadSingleRunLiveState = {
    ...prev,
    dagStates,
    liveFinishedNodes: nextFinishedNodes(prev.liveFinishedNodes, frame),
    nodeSummaries:
      frame.summary === undefined
        ? prev.nodeSummaries
        : { ...prev.nodeSummaries, [projected.nodeId]: frame.summary },
    nodeWorktreeIds:
      frame.worktreeId === undefined
        ? prev.nodeWorktreeIds
        : { ...prev.nodeWorktreeIds, [projected.nodeId]: frame.worktreeId },
    nodeSessionIds:
      frame.sessionId === undefined
        ? prev.nodeSessionIds
        : { ...prev.nodeSessionIds, [projected.nodeId]: frame.sessionId }
  }
  return { ...runsById, [frame.runId]: nextRun }
}

export function reconcileTriadMultiRunStep(
  runsById: TriadMultiRunMap,
  params: {
    runId: string
    states: readonly TriadDagNodeRuntimePayload[]
    paused: boolean
    error: string | null
    expectLiveCompletion: boolean
  }
): { runsById: TriadMultiRunMap; run: TriadSingleRunLiveState } {
  const prev = runsById[params.runId] ?? emptyTriadSingleRunLiveState()
  const dagStates = reconcileDagStepStates(prev, params.states, params.expectLiveCompletion)
  const run: TriadSingleRunLiveState = {
    ...prev,
    dagStates,
    dagPaused: params.paused,
    error: params.error
  }
  return { runsById: { ...runsById, [params.runId]: run }, run }
}

export function hydrateTriadMultiRunRecord(
  runsById: TriadMultiRunMap,
  record: TriadDagRunRecord,
  resume: boolean
): { runsById: TriadMultiRunMap; view: TriadSingleRunLiveState } {
  const dagStates = resume
    ? prepareTriadDagResumeStates(record.templateSnapshot, record.states)
    : record.states.map((state) => ({ ...state }))
  const view: TriadSingleRunLiveState = {
    dagStates,
    liveFinishedNodes: deriveConfirmedFinishedNodes(dagStates),
    nodeSummaries: { ...record.nodeSummaries },
    nodeWorktreeIds: { ...record.nodeWorktreeIds },
    nodeSessionIds: { ...record.nodeSessionIds },
    dagPaused: record.status === 'paused',
    error: null
  }
  return { runsById: { ...runsById, [record.runId]: view }, view }
}

export function removeTriadMultiRun(
  runsById: TriadMultiRunMap,
  runId: string | null
): TriadMultiRunMap {
  if (runId === null || runsById[runId] === undefined) {
    return runsById
  }
  const next = { ...runsById }
  Reflect.deleteProperty(next, runId)
  return next
}

export function selectTriadRunLiveView(
  runsById: TriadMultiRunMap,
  runId: string | null
): TriadSingleRunLiveState & { activeDagRunId: string | null } {
  if (runId === null) {
    return { ...emptyTriadSingleRunLiveState(), activeDagRunId: null }
  }
  return { ...(runsById[runId] ?? emptyTriadSingleRunLiveState()), activeDagRunId: runId }
}
