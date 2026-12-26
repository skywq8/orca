import { afterEach, describe, expect, it } from 'vitest'
import type { TriadLiveDagNodeFrame } from '../../../../shared/triad-studio/triad-live-events'
import { emptyTriadLiveSlice } from './triad-live-state'
import {
  applyTriadMultiRunDagFrame,
  reconcileTriadMultiRunStep,
  selectTriadRunLiveView
} from './triad-multi-run-state'
import { useTriadPhase2Store } from './triad-phase2-store'

function frame(overrides: Partial<TriadLiveDagNodeFrame> = {}): TriadLiveDagNodeFrame {
  return {
    kind: 'dag-node-updated',
    seq: 1,
    timestamp: 1_000,
    runId: 'run-a',
    nodeId: 'executor',
    status: 'running',
    attemptCount: 0,
    ...overrides
  }
}

describe('triad-multi-run-state', () => {
  it('isolates concurrent runA and runB frames without dropping background updates', () => {
    let runs = applyTriadMultiRunDagFrame(
      {},
      frame({
        runId: 'run-a',
        nodeId: 'executor',
        status: 'running',
        worktreeId: 'wt-a',
        sessionId: 'sess-a',
        summary: 'Working on A'
      })
    )
    runs = applyTriadMultiRunDagFrame(
      runs,
      frame({
        runId: 'run-b',
        nodeId: 'executor',
        status: 'completed',
        operationId: 'op-b',
        worktreeId: 'wt-b',
        sessionId: 'sess-b',
        summary: 'Finished B'
      })
    )
    const viewA = selectTriadRunLiveView(runs, 'run-a')
    const viewB = selectTriadRunLiveView(runs, 'run-b')
    expect(viewA.activeDagRunId).toBe('run-a')
    expect(viewA.dagStates).toEqual([{ nodeId: 'executor', status: 'running', attemptCount: 0 }])
    expect(viewA.nodeSummaries).toEqual({ executor: 'Working on A' })
    expect(viewA.nodeWorktreeIds).toEqual({ executor: 'wt-a' })
    expect(viewA.nodeSessionIds).toEqual({ executor: 'sess-a' })

    expect(viewB.activeDagRunId).toBe('run-b')
    expect(viewB.dagStates).toEqual([
      { nodeId: 'executor', status: 'completed', attemptCount: 0, operationId: 'op-b' }
    ])
    expect(viewB.nodeSummaries).toEqual({ executor: 'Finished B' })
    expect(viewB.nodeWorktreeIds).toEqual({ executor: 'wt-b' })
    expect(viewB.nodeSessionIds).toEqual({ executor: 'sess-b' })
    expect(viewB.liveFinishedNodes).toEqual({ executor: 'op-b' })
  })

  it('reconciles step states per runId against that run own liveFinishedNodes', () => {
    const runs = applyTriadMultiRunDagFrame(
      {},
      frame({ runId: 'run-b', nodeId: 'executor', status: 'completed', operationId: 'op-b' })
    )
    const stepA = reconcileTriadMultiRunStep(runs, {
      runId: 'run-a',
      states: [
        {
          nodeId: 'executor',
          status: 'completed',
          deliveryStatus: 'journaled',
          operationId: 'op-a',
          attemptCount: 1
        }
      ],
      paused: false,
      error: null,
      expectLiveCompletion: true
    })
    expect(stepA.run.dagStates[0]?.status).toBe('running')
    const stepB = reconcileTriadMultiRunStep(stepA.runsById, {
      runId: 'run-b',
      states: [
        {
          nodeId: 'executor',
          status: 'completed',
          deliveryStatus: 'journaled',
          operationId: 'op-b',
          attemptCount: 1
        }
      ],
      paused: false,
      error: null,
      expectLiveCompletion: true
    })
    expect(stepB.run.dagStates[0]?.status).toBe('completed')
  })
})

describe('useTriadPhase2Store.selectActiveDagRun', () => {
  afterEach(() => {
    useTriadPhase2Store.setState({
      ...emptyTriadLiveSlice(),
      runsById: {},
      dagPaused: false,
      error: null
    })
  })

  it('preserves background runB live frames while viewing runA and switches losslessly', () => {
    useTriadPhase2Store.setState({
      ...emptyTriadLiveSlice(),
      runsById: {},
      activeDagRunId: 'run-a'
    })
    const store = useTriadPhase2Store.getState()
    store.applyLiveEvent(
      frame({
        runId: 'run-a',
        nodeId: 'planner',
        status: 'running',
        worktreeId: 'wt-a',
        sessionId: 'sess-a',
        summary: 'Planning A'
      })
    )
    store.applyLiveEvent(
      frame({
        runId: 'run-b',
        nodeId: 'executor',
        status: 'completed',
        worktreeId: 'wt-b',
        sessionId: 'sess-b',
        summary: 'Shipped B'
      })
    )

    expect(useTriadPhase2Store.getState().activeDagRunId).toBe('run-a')
    expect(useTriadPhase2Store.getState().nodeSummaries).toEqual({ planner: 'Planning A' })

    useTriadPhase2Store.getState().selectActiveDagRun('run-b')
    expect(useTriadPhase2Store.getState().activeDagRunId).toBe('run-b')
    expect(useTriadPhase2Store.getState().nodeSummaries).toEqual({ executor: 'Shipped B' })
    expect(useTriadPhase2Store.getState().nodeWorktreeIds).toEqual({ executor: 'wt-b' })
    expect(useTriadPhase2Store.getState().nodeSessionIds).toEqual({ executor: 'sess-b' })

    useTriadPhase2Store.getState().selectActiveDagRun('run-a')
    expect(useTriadPhase2Store.getState().activeDagRunId).toBe('run-a')
    expect(useTriadPhase2Store.getState().nodeSummaries).toEqual({ planner: 'Planning A' })
    expect(useTriadPhase2Store.getState().nodeWorktreeIds).toEqual({ planner: 'wt-a' })
  })
})
