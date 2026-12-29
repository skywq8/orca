import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  createIdleTriadAutonomySnapshot,
  type TriadAutonomyPreloadApi,
  type TriadAutonomyStatusSnapshot,
  type TriadStartAutonomyInput
} from '../../../../shared/triad-studio/triad-autonomy-channels'
import type { TriadGuardResult } from '../../../../shared/triad-studio/triad-types'
import { deriveTriadAutonomyControlState, useTriadAutonomyStore } from './triad-autonomy-store'

const originalWindowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window')
const initialState = {
  snapshotsByProjectId: {},
  startingByProjectId: {},
  pausingByProjectId: {},
  refreshingByProjectId: {},
  errorByProjectId: {}
}

function snapshot(
  projectId: string,
  overrides: Partial<TriadAutonomyStatusSnapshot> = {}
): TriadAutonomyStatusSnapshot {
  return { ...createIdleTriadAutonomySnapshot(projectId, 1_000), ...overrides }
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise
  })
  return { promise, resolve }
}

function restoreWindow(): void {
  if (originalWindowDescriptor === undefined) {
    Reflect.deleteProperty(globalThis, 'window')
  } else {
    Object.defineProperty(globalThis, 'window', originalWindowDescriptor)
  }
}

function installAutonomyApi(api: Partial<TriadAutonomyPreloadApi>): void {
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: { api: { triadAutonomy: api } }
  })
}

describe('deriveTriadAutonomyControlState', () => {
  it('enables pause immediately while starting even if previous snapshot was stopped with pauseRequested', () => {
    const prevStopped = snapshot('proj-ctrl', { status: 'stopped', pauseRequested: true })

    expect(
      deriveTriadAutonomyControlState({
        goal: 'Ship phase 15',
        starting: true,
        pausing: false,
        snapshot: prevStopped
      })
    ).toEqual({
      isActive: true,
      displayStatus: 'running',
      pausePending: false,
      startDisabled: true,
      pauseDisabled: false
    })
  })

  it('disables pause when pausing or when running snapshot already has pauseRequested', () => {
    const runningPaused = snapshot('proj-ctrl', {
      runId: 'run-1',
      status: 'running',
      pauseRequested: true
    })

    expect(
      deriveTriadAutonomyControlState({
        goal: 'Ship',
        starting: true,
        pausing: false,
        snapshot: runningPaused
      })
    ).toEqual({
      isActive: true,
      displayStatus: 'running',
      pausePending: true,
      startDisabled: true,
      pauseDisabled: true
    })

    expect(
      deriveTriadAutonomyControlState({
        goal: 'Ship',
        starting: true,
        pausing: true,
        snapshot: snapshot('proj-ctrl', { runId: 'run-1', status: 'running' })
      }).pauseDisabled
    ).toBe(true)

    expect(
      deriveTriadAutonomyControlState({
        goal: '   ',
        starting: false,
        pausing: false,
        snapshot: snapshot('proj-ctrl', { status: 'idle' })
      })
    ).toEqual({
      isActive: false,
      displayStatus: 'idle',
      pausePending: false,
      startDisabled: true,
      pauseDisabled: true
    })
  })
})

describe('useTriadAutonomyStore', () => {
  beforeEach(() => {
    restoreWindow()
    useTriadAutonomyStore.setState(initialState)
  })

  afterEach(() => {
    restoreWindow()
    useTriadAutonomyStore.setState(initialState)
  })

  it('records desktopOnly error isolated per project when preload API is absent', async () => {
    const result = await useTriadAutonomyStore.getState().refreshStatus('proj-a')

    expect(result).toBeNull()
    expect(useTriadAutonomyStore.getState().errorByProjectId['proj-a']).toBe(
      'Triad Mode requires the Orca desktop app.'
    )
    expect(useTriadAutonomyStore.getState().errorByProjectId['proj-b']).toBeUndefined()
    useTriadAutonomyStore.getState().clearError('proj-a')
    expect(useTriadAutonomyStore.getState().errorByProjectId['proj-a']).toBeNull()
  })

  it('allows concurrent refreshStatus and pauseAutonomy during active startAutonomy without clearing starting', async () => {
    const startGate = deferred<TriadGuardResult<TriadAutonomyStatusSnapshot>>()
    const runningSnap = snapshot('proj-live', { runId: 'run-live', status: 'running' })
    const pausedSnap = snapshot('proj-live', {
      runId: 'run-live',
      status: 'running',
      pauseRequested: true
    })
    const stoppedSnap = snapshot('proj-live', {
      runId: 'run-live',
      status: 'stopped',
      stopReason: 'user-paused',
      pauseRequested: true
    })
    const calls: TriadStartAutonomyInput[] = []
    installAutonomyApi({
      startAutonomy: (input) => {
        calls.push(input)
        return startGate.promise
      },
      getAutonomyStatus: async () => ({ ok: true, value: runningSnap }),
      pauseAutonomy: async () => ({ ok: true, value: pausedSnap })
    })

    const input: TriadStartAutonomyInput = {
      projectId: 'proj-live',
      goal: 'Continuous patrol',
      policy: { mode: 'brainstorm', limits: { maxTotalRounds: null, maxParallelGroups: 2 } },
      brainstormAgents: ['claude', 'codex']
    }
    const startingPromise = useTriadAutonomyStore.getState().startAutonomy(input)
    expect(useTriadAutonomyStore.getState().startingByProjectId['proj-live']).toBe(true)

    await useTriadAutonomyStore.getState().refreshStatus('proj-live', { preserveError: true })
    expect(useTriadAutonomyStore.getState().snapshotsByProjectId['proj-live']).toEqual(runningSnap)
    expect(useTriadAutonomyStore.getState().startingByProjectId['proj-live']).toBe(true)
    expect(useTriadAutonomyStore.getState().refreshingByProjectId['proj-live']).toBe(false)

    await useTriadAutonomyStore.getState().pauseAutonomy('proj-live')
    expect(useTriadAutonomyStore.getState().snapshotsByProjectId['proj-live']).toEqual(pausedSnap)
    expect(useTriadAutonomyStore.getState().startingByProjectId['proj-live']).toBe(true)
    expect(useTriadAutonomyStore.getState().pausingByProjectId['proj-live']).toBe(false)

    startGate.resolve({ ok: true, value: stoppedSnap })
    await expect(startingPromise).resolves.toEqual(stoppedSnap)
    expect(calls).toEqual([input])
    expect(useTriadAutonomyStore.getState().snapshotsByProjectId['proj-live']).toEqual(stoppedSnap)
    expect(useTriadAutonomyStore.getState().startingByProjectId['proj-live']).toBe(false)
  })

  it('ignores stale out-of-order refreshStatus responses from before start or after finish', async () => {
    const preStartRefresh = deferred<TriadGuardResult<TriadAutonomyStatusSnapshot>>()
    const midRunRefresh = deferred<TriadGuardResult<TriadAutonomyStatusSnapshot>>()
    const startGate = deferred<TriadGuardResult<TriadAutonomyStatusSnapshot>>()
    let refreshCount = 0
    installAutonomyApi({
      getAutonomyStatus: () => {
        refreshCount += 1
        return refreshCount === 1 ? preStartRefresh.promise : midRunRefresh.promise
      },
      startAutonomy: () => startGate.promise
    })

    const earlyPromise = useTriadAutonomyStore.getState().refreshStatus('proj-race')
    const startPromise = useTriadAutonomyStore.getState().startAutonomy({
      projectId: 'proj-race',
      goal: 'Guard race'
    })
    const midPromise = useTriadAutonomyStore
      .getState()
      .refreshStatus('proj-race', { preserveError: true })

    preStartRefresh.resolve({
      ok: true,
      value: snapshot('proj-race', { status: 'idle', runId: null })
    })
    await earlyPromise
    expect(useTriadAutonomyStore.getState().snapshotsByProjectId['proj-race']).toBeUndefined()

    const completedSnap = snapshot('proj-race', { runId: 'run-9', status: 'completed' })
    startGate.resolve({ ok: true, value: completedSnap })
    await startPromise
    expect(useTriadAutonomyStore.getState().snapshotsByProjectId['proj-race']).toEqual(
      completedSnap
    )

    midRunRefresh.resolve({
      ok: true,
      value: snapshot('proj-race', { runId: 'run-9', status: 'running' })
    })
    await midPromise
    expect(useTriadAutonomyStore.getState().snapshotsByProjectId['proj-race']).toEqual(
      completedSnap
    )
  })

  it('syncs backend failed snapshot with detail when startAutonomy fails or throws while preserving error', async () => {
    const failedSnap = snapshot('proj-fail', {
      runId: 'run-fail',
      status: 'failed',
      stopReason: 'tool-gate-failed',
      detail: 'Verifier crashed on build'
    })
    installAutonomyApi({
      startAutonomy: async () => ({
        ok: false,
        code: 'triad_autonomy_run_failed',
        message: 'Verifier crashed on build'
      }),
      getAutonomyStatus: async () => ({ ok: true, value: failedSnap })
    })

    const res = await useTriadAutonomyStore.getState().startAutonomy({
      projectId: 'proj-fail',
      goal: 'Run build'
    })

    expect(res).toBeNull()
    expect(useTriadAutonomyStore.getState().startingByProjectId['proj-fail']).toBe(false)
    expect(useTriadAutonomyStore.getState().errorByProjectId['proj-fail']).toBe(
      'triad_autonomy_run_failed: Verifier crashed on build'
    )
    expect(useTriadAutonomyStore.getState().snapshotsByProjectId['proj-fail']).toEqual(failedSnap)

    installAutonomyApi({
      startAutonomy: async () => {
        throw new Error('transport closed')
      },
      getAutonomyStatus: async () => ({
        ok: true,
        value: snapshot('proj-fail', { status: 'failed', detail: 'transport closed' })
      })
    })
    await useTriadAutonomyStore.getState().startAutonomy({
      projectId: 'proj-fail',
      goal: 'Retry'
    })
    expect(useTriadAutonomyStore.getState().errorByProjectId['proj-fail']).toBe('transport closed')
    expect(useTriadAutonomyStore.getState().snapshotsByProjectId['proj-fail']?.detail).toBe(
      'transport closed'
    )
  })

  it('keeps preserveError silent during polling and isolates errors between projects', async () => {
    useTriadAutonomyStore.setState({
      errorByProjectId: { 'proj-x': 'pause_failed: busy', 'proj-y': null }
    })
    installAutonomyApi({
      getAutonomyStatus: async ({ projectId }) => ({
        ok: true,
        value: snapshot(projectId, { runId: 'run-x', status: 'running' })
      })
    })

    await useTriadAutonomyStore.getState().refreshStatus('proj-x', { preserveError: true })
    expect(useTriadAutonomyStore.getState().errorByProjectId['proj-x']).toBe('pause_failed: busy')
    expect(useTriadAutonomyStore.getState().errorByProjectId['proj-y']).toBeNull()
  })

  it('prevents stale refreshStatus from reverting pauseRequested or clearing error, and honors skipIfBusy', async () => {
    const slowRefresh = deferred<TriadGuardResult<TriadAutonomyStatusSnapshot>>()
    const pauseSnap = snapshot('proj-seq', {
      runId: 'run-seq',
      status: 'running',
      pauseRequested: true
    })
    let refreshCalls = 0
    installAutonomyApi({
      getAutonomyStatus: () => {
        refreshCalls += 1
        return slowRefresh.promise
      },
      pauseAutonomy: async () => ({ ok: true, value: pauseSnap })
    })

    const refreshPromise = useTriadAutonomyStore.getState().refreshStatus('proj-seq')
    await expect(
      useTriadAutonomyStore.getState().refreshStatus('proj-seq', { skipIfBusy: true })
    ).resolves.toBeNull()
    expect(refreshCalls).toBe(1)

    await useTriadAutonomyStore.getState().pauseAutonomy('proj-seq')
    useTriadAutonomyStore.setState((s) => ({
      errorByProjectId: { ...s.errorByProjectId, 'proj-seq': 'keep_this_error' }
    }))

    slowRefresh.resolve({
      ok: true,
      value: snapshot('proj-seq', { runId: 'run-seq', status: 'running', pauseRequested: false })
    })
    await refreshPromise

    expect(useTriadAutonomyStore.getState().snapshotsByProjectId['proj-seq']?.pauseRequested).toBe(
      true
    )
    expect(useTriadAutonomyStore.getState().errorByProjectId['proj-seq']).toBe('keep_this_error')
  })
})
