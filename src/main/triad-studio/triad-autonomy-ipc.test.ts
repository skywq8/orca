import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import type { IpcHandleListener, IpcHandleRegistrar } from '../ipc/lazy-ipc-handle-group'
import { detectConflictOperation } from '../git/source-control/mutations/git-conflict-operation'
import { TRIAD_AUTONOMY_IPC_CHANNELS } from '../../shared/triad-studio/triad-autonomy-channels'
import { TriadUnauthorizedSenderError } from '../../shared/triad-studio/triad-ipc-guard'
import type { TriadLiveAgentOutputFrame } from '../../shared/triad-studio/triad-live-events'
import type { TriadMergeSessionState } from '../../shared/triad-studio/triad-merge-contract'
import {
  createTriadAutonomyHostRuntime,
  normalizeInstalledAgentList,
  type TriadAutonomyHostRuntimeDeps
} from './triad-autonomy-host-runtime'
import {
  registerTriadAutonomyIpcHandlers,
  type TriadAutonomyIpcOptions
} from './triad-autonomy-ipc'
import type { TriadAutonomyProposal, TriadAutonomyRunResult } from './triad-autonomy-role-policy'
import { createTriadMergeGitOps } from './triad-merge-git-ops'

const execFileAsync = promisify(execFile)

async function runGit(cwd: string, args: readonly string[]): Promise<void> {
  await execFileAsync('git', [...args], { cwd, windowsHide: true })
}

type IpcEvent = Parameters<IpcHandleListener>[0]

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let release: (value: T) => void = () => undefined
  const promise = new Promise<T>((resolve) => {
    release = (value) => resolve(value)
  })
  return { promise, resolve: release }
}

function makeHarness(options: Partial<TriadAutonomyIpcOptions> = {}) {
  const handlers = new Map<string, IpcHandleListener>()
  const ipc: IpcHandleRegistrar = {
    handle: (channel, listener) => {
      handlers.set(channel, listener)
    }
  }
  const deltas: { sessionId: string; text: string }[] = []
  let tick = 1000
  let seq = 0
  const trustedEvent: IpcEvent = JSON.parse('{"sender":{}}')
  const untrustedEvent: IpcEvent = JSON.parse('{"sender":{}}')
  const defaultResult: TriadAutonomyRunResult = {
    ok: true,
    status: 'completed',
    stopReason: 'completed',
    tier: 't1-duo',
    integrationBranch: 'triad/integration-1',
    refineryPassed: true,
    pitfallCandidates: [{ fingerprint: 'fp-1', summary: 'Fix flake', evidence: 'round 1' }],
    pushed: false,
    stoppedAtIntegrationBranch: true,
    completedRounds: 1,
    totalAgentCalls: 4,
    errorFingerprints: []
  }
  registerTriadAutonomyIpcHandlers(ipc, {
    runEngine: options.runEngine ?? (async () => defaultResult),
    isTrustedSender: options.isTrustedSender ?? ((sender) => sender === trustedEvent.sender),
    ...(options.preflightStart ? { preflightStart: options.preflightStart } : {}),
    emitDelta: (input) => {
      deltas.push(input)
      options.emitDelta?.(input)
    },
    now: options.now ?? (() => (tick += 10)),
    createRunId: options.createRunId ?? (() => `run-${(seq += 1)}`)
  })
  const invoke = (channel: string, payload: unknown, trusted = true) => {
    const handler = handlers.get(channel)
    if (!handler) {
      throw new Error(`Missing handler for ${channel}`)
    }
    return handler(trusted ? trustedEvent : untrustedEvent, payload)
  }
  return { invoke, deltas, defaultResult }
}

describe('triad autonomy IPC handlers', () => {
  it('rejects untrusted senders across all three channels', async () => {
    const { invoke } = makeHarness()
    for (const channel of Object.values(TRIAD_AUTONOMY_IPC_CHANNELS)) {
      await expect(invoke(channel, { projectId: 'p1', goal: 'g' }, false)).rejects.toThrow(
        TriadUnauthorizedSenderError
      )
    }
  })

  it('rejects invalid payloads and relaxed safety gates without invoking engine', async () => {
    let calls = 0
    const { invoke } = makeHarness({
      runEngine: async () => {
        calls += 1
        throw new Error('should not run')
      }
    })
    expect(await invoke(TRIAD_AUTONOMY_IPC_CHANNELS.startAutonomy, { projectId: '' })).toEqual({
      ok: false,
      code: 'invalid_payload',
      message: 'Invalid startAutonomy payload.'
    })
    expect(
      await invoke(TRIAD_AUTONOMY_IPC_CHANNELS.startAutonomy, {
        projectId: 'p1',
        goal: 'Ship',
        policy: { safetyGates: { allowAutoPush: true } }
      })
    ).toEqual({
      ok: false,
      code: 'unsafe_autonomy_gate',
      message: 'Safety gate allowAutoPush cannot be relaxed.'
    })
    expect(await invoke(TRIAD_AUTONOMY_IPC_CHANNELS.pauseAutonomy, {})).toEqual({
      ok: false,
      code: 'invalid_payload',
      message: 'Invalid pauseAutonomy payload.'
    })
    expect(await invoke(TRIAD_AUTONOMY_IPC_CHANNELS.getAutonomyStatus, { projectId: ' ' })).toEqual(
      {
        ok: false,
        code: 'invalid_payload',
        message: 'Invalid getAutonomyStatus projectId.'
      }
    )
    expect(calls).toBe(0)
  })

  it('returns idle status initially and populates terminal status with emitDelta on completion', async () => {
    const { invoke, deltas } = makeHarness()
    const idle = await invoke(TRIAD_AUTONOMY_IPC_CHANNELS.getAutonomyStatus, { projectId: 'p1' })
    expect(idle).toEqual({
      ok: true,
      value: {
        projectId: 'p1',
        runId: null,
        status: 'idle',
        goal: '',
        mode: 'evidence',
        stopReason: null,
        tier: null,
        integrationBranch: null,
        refineryPassed: false,
        completedRounds: 0,
        totalAgentCalls: 0,
        pitfallCandidates: [],
        errorFingerprints: [],
        pauseRequested: false,
        updatedAt: 1010
      }
    })
    const started = await invoke(TRIAD_AUTONOMY_IPC_CHANNELS.startAutonomy, {
      projectId: 'p1',
      goal: 'Harden IPC',
      policy: { mode: 'brainstorm' }
    })
    expect(started).toEqual({
      ok: true,
      value: {
        projectId: 'p1',
        runId: 'run-1',
        status: 'completed',
        goal: 'Harden IPC',
        mode: 'brainstorm',
        stopReason: 'completed',
        tier: 't1-duo',
        integrationBranch: 'triad/integration-1',
        refineryPassed: true,
        completedRounds: 1,
        totalAgentCalls: 4,
        pitfallCandidates: [{ fingerprint: 'fp-1', summary: 'Fix flake', evidence: 'round 1' }],
        errorFingerprints: [],
        pauseRequested: false,
        updatedAt: 1030
      }
    })
    expect(deltas).toEqual([
      { sessionId: 'run-1', text: '[autonomy:start] brainstorm · Harden IPC' },
      { sessionId: 'run-1', text: '[autonomy:completed] completed' }
    ])
    const after = await invoke(TRIAD_AUTONOMY_IPC_CHANNELS.getAutonomyStatus, { projectId: 'p1' })
    expect(after).toEqual(started)
  })

  it('enforces single-flight per project and handles pause requests during active runs', async () => {
    const gate = deferred<TriadAutonomyRunResult>()
    let sawPause = false
    const { invoke, deltas, defaultResult } = makeHarness({
      runEngine: async (_input, hooks) => {
        const result = await gate.promise
        sawPause = hooks.isPauseRequested()
        return result
      }
    })
    const firstPromise = invoke(TRIAD_AUTONOMY_IPC_CHANNELS.startAutonomy, {
      projectId: 'p-live',
      goal: 'Long run'
    })
    const duplicate = await invoke(TRIAD_AUTONOMY_IPC_CHANNELS.startAutonomy, {
      projectId: 'p-live',
      goal: 'Duplicate run'
    })
    expect(duplicate).toEqual({
      ok: false,
      code: 'autonomy_already_running',
      message: 'An autonomy run is already active.'
    })
    const paused = await invoke(TRIAD_AUTONOMY_IPC_CHANNELS.pauseAutonomy, { projectId: 'p-live' })
    expect(paused).toMatchObject({
      ok: true,
      value: { projectId: 'p-live', runId: 'run-1', status: 'running', pauseRequested: true }
    })
    gate.resolve({
      ...defaultResult,
      ok: false,
      status: 'stopped',
      stopReason: 'no-progress-limit'
    })
    const finalResult = await firstPromise
    expect(sawPause).toBe(true)
    expect(finalResult).toMatchObject({
      ok: true,
      value: {
        projectId: 'p-live',
        runId: 'run-1',
        status: 'stopped',
        stopReason: 'user-paused',
        pauseRequested: true
      }
    })
    expect(deltas).toEqual([
      { sessionId: 'run-1', text: '[autonomy:start] evidence · Long run' },
      { sessionId: 'run-1', text: '[autonomy:pause-requested]' },
      { sessionId: 'run-1', text: '[autonomy:stopped] user-paused' }
    ])
  })

  it('releases active lock and records failed snapshot when engine throws', async () => {
    let attempts = 0
    const { invoke, deltas, defaultResult } = makeHarness({
      runEngine: async () => {
        attempts += 1
        if (attempts === 1) {
          throw new Error('engine exploded')
        }
        return defaultResult
      }
    })
    const failed = await invoke(TRIAD_AUTONOMY_IPC_CHANNELS.startAutonomy, {
      projectId: 'p-err',
      goal: 'Fail once'
    })
    expect(failed).toEqual({
      ok: false,
      code: 'triad_autonomy_run_failed',
      message: 'engine exploded'
    })
    expect(deltas).toEqual([
      { sessionId: 'run-1', text: '[autonomy:start] evidence · Fail once' },
      { sessionId: 'run-1', text: '[autonomy:failed] engine exploded' }
    ])
    const status = await invoke(TRIAD_AUTONOMY_IPC_CHANNELS.getAutonomyStatus, {
      projectId: 'p-err'
    })
    expect(status).toMatchObject({
      ok: true,
      value: {
        projectId: 'p-err',
        status: 'failed',
        stopReason: 'tool-gate-failed',
        detail: 'engine exploded'
      }
    })
    const retry = await invoke(TRIAD_AUTONOMY_IPC_CHANNELS.startAutonomy, {
      projectId: 'p-err',
      goal: 'Recover'
    })
    expect(retry).toMatchObject({
      ok: true,
      value: { projectId: 'p-err', runId: 'run-2', status: 'completed' }
    })
  })

  it('refuses startAutonomy upfront when preflightStart fails without invoking engine', async () => {
    let calls = 0
    const { invoke } = makeHarness({
      preflightStart: () => ({
        ok: false,
        code: 'rate_limits_unavailable',
        message: 'RateLimitService is unavailable.'
      }),
      runEngine: async () => {
        calls += 1
        throw new Error('should not run')
      }
    })
    const res = await invoke(TRIAD_AUTONOMY_IPC_CHANNELS.startAutonomy, {
      projectId: 'p-no-rl',
      goal: 'Ship'
    })
    expect(res).toEqual({
      ok: false,
      code: 'rate_limits_unavailable',
      message: 'RateLimitService is unavailable.'
    })
    expect(calls).toBe(0)
  })

  it('preserves failed status and stopReason even when pause was requested', async () => {
    const gate = deferred<TriadAutonomyRunResult>()
    const { invoke, defaultResult } = makeHarness({
      runEngine: () => gate.promise
    })
    const runPromise = invoke(TRIAD_AUTONOMY_IPC_CHANNELS.startAutonomy, {
      projectId: 'p-fail-pause',
      goal: 'Keep real failure'
    })
    await invoke(TRIAD_AUTONOMY_IPC_CHANNELS.pauseAutonomy, { projectId: 'p-fail-pause' })
    gate.resolve({
      ...defaultResult,
      ok: false,
      status: 'failed',
      stopReason: 'tool-gate-failed',
      refineryPassed: false
    })
    const res = await runPromise
    expect(res).toMatchObject({
      ok: true,
      value: {
        projectId: 'p-fail-pause',
        status: 'failed',
        stopReason: 'tool-gate-failed',
        pauseRequested: true
      }
    })
  })

  it('holds single-flight lock across async preflightStart and releases lock when preflight rejects', async () => {
    const preflightGate = deferred<{ ok: true } | { ok: false; code: string; message: string }>()
    let preflightCalls = 0
    let engineCalls = 0
    const { invoke } = makeHarness({
      preflightStart: async () => {
        preflightCalls += 1
        if (preflightCalls === 1) {
          return preflightGate.promise
        }
        return { ok: true }
      },
      runEngine: async () => {
        engineCalls += 1
        return {
          ok: true,
          status: 'completed',
          stopReason: 'completed',
          tier: 't0-solo',
          integrationBranch: null,
          refineryPassed: true,
          pitfallCandidates: [],
          pushed: false,
          stoppedAtIntegrationBranch: true,
          completedRounds: 1,
          totalAgentCalls: 1,
          errorFingerprints: []
        }
      }
    })
    const first = invoke(TRIAD_AUTONOMY_IPC_CHANNELS.startAutonomy, {
      projectId: 'p-race',
      goal: 'First'
    })
    const overlapping = await invoke(TRIAD_AUTONOMY_IPC_CHANNELS.startAutonomy, {
      projectId: 'p-race',
      goal: 'Overlapping'
    })
    expect(overlapping).toEqual({
      ok: false,
      code: 'autonomy_already_running',
      message: 'An autonomy run is already active.'
    })
    preflightGate.resolve({
      ok: false,
      code: 'rate_limits_unavailable',
      message: 'RateLimitService is unavailable.'
    })
    expect(await first).toEqual({
      ok: false,
      code: 'rate_limits_unavailable',
      message: 'RateLimitService is unavailable.'
    })
    expect(engineCalls).toBe(0)
    const recovered = await invoke(TRIAD_AUTONOMY_IPC_CHANNELS.startAutonomy, {
      projectId: 'p-race',
      goal: 'After release'
    })
    expect(recovered).toMatchObject({ ok: true, value: { status: 'completed' } })
    expect(engineCalls).toBe(1)
  })

  it('preserves pauseRequested from preflightStart onto init snapshot and broadcasts onPauseRequested immediately', async () => {
    const preflightGate = deferred<{ ok: true }>()
    const engineGate = deferred<TriadAutonomyRunResult>()
    let runningSnap: unknown = null
    let immediateCalls = 0
    const { invoke, deltas, defaultResult } = makeHarness({
      preflightStart: () => preflightGate.promise,
      runEngine: async (_input, hooks) => {
        runningSnap = await invoke(TRIAD_AUTONOMY_IPC_CHANNELS.getAutonomyStatus, {
          projectId: 'p-pre-pause'
        })
        hooks.onPauseRequested?.(() => (immediateCalls += 1))
        return engineGate.promise
      }
    })
    const runPromise = invoke(TRIAD_AUTONOMY_IPC_CHANNELS.startAutonomy, {
      projectId: 'p-pre-pause',
      goal: 'Pause during preflight'
    })
    expect(
      await invoke(TRIAD_AUTONOMY_IPC_CHANNELS.pauseAutonomy, { projectId: 'p-pre-pause' })
    ).toMatchObject({ ok: true, value: { status: 'idle', pauseRequested: false } })
    expect(deltas).toEqual([])
    preflightGate.resolve({ ok: true })
    for (let i = 0; i < 4; i += 1) {
      await Promise.resolve()
    }
    engineGate.resolve({
      ...defaultResult,
      ok: false,
      status: 'stopped',
      stopReason: 'user-paused'
    })
    const done = await runPromise
    expect(runningSnap).toMatchObject({
      ok: true,
      value: { status: 'running', pauseRequested: true }
    })
    expect(immediateCalls).toBe(1)
    expect(done).toMatchObject({
      ok: true,
      value: { status: 'stopped', stopReason: 'user-paused', pauseRequested: true }
    })

    const midGate = deferred<TriadAutonomyRunResult>()
    let midCalls = 0
    let unsubbed = 0
    const mid = makeHarness({
      runEngine: async (_input, hooks) => {
        hooks.onPauseRequested?.(() => (midCalls += 1))
        hooks.onPauseRequested?.(() => (unsubbed += 1))?.()
        return midGate.promise
      }
    })
    const midRun = mid.invoke(TRIAD_AUTONOMY_IPC_CHANNELS.startAutonomy, {
      projectId: 'p-mid-pause',
      goal: 'Mid-turn pause broadcast'
    })
    await mid.invoke(TRIAD_AUTONOMY_IPC_CHANNELS.pauseAutonomy, { projectId: 'p-mid-pause' })
    expect(midCalls).toBe(1)
    expect(unsubbed).toBe(0)
    midGate.resolve({
      ...mid.defaultResult,
      ok: false,
      status: 'stopped',
      stopReason: 'user-paused'
    })
    await midRun

    const failGate = deferred<{ ok: false; code: string; message: string }>()
    const failPre = makeHarness({ preflightStart: () => failGate.promise })
    const failedStart = failPre.invoke(TRIAD_AUTONOMY_IPC_CHANNELS.startAutonomy, {
      projectId: 'p-pre-fail',
      goal: 'Fail preflight after pause'
    })
    expect(
      await failPre.invoke(TRIAD_AUTONOMY_IPC_CHANNELS.pauseAutonomy, { projectId: 'p-pre-fail' })
    ).toMatchObject({ ok: true, value: { status: 'idle', pauseRequested: false } })
    failGate.resolve({ ok: false, code: 'rate_limits_unavailable', message: 'no limits' })
    expect(await failedStart).toMatchObject({ ok: false, code: 'rate_limits_unavailable' })
    expect(failPre.deltas).toEqual([])
    expect(
      await failPre.invoke(TRIAD_AUTONOMY_IPC_CHANNELS.getAutonomyStatus, {
        projectId: 'p-pre-fail'
      })
    ).toMatchObject({ ok: true, value: { status: 'idle', pauseRequested: false } })
  })
})

function makeSession(overrides: Partial<TriadMergeSessionState> = {}): TriadMergeSessionState {
  return {
    projectId: 'p1',
    baseRef: 'dev',
    integrationWorktreeId: 'wt-int',
    integrationWorktreePath: '/wt/int',
    integrationBranch: 'triad-merge-20261229-130000',
    status: 'merged',
    mergedGroupIds: ['g1'],
    remainingGroupIds: [],
    conflictedFiles: [],
    ...overrides
  }
}

function makeHostDeps(
  overrides: Partial<TriadAutonomyHostRuntimeDeps> = {}
): TriadAutonomyHostRuntimeDeps {
  return {
    getRateLimits: null,
    readInstalledAgents: async () => ['claude', 'dsh'],
    provisionWorktree: async () => ({ ok: true, value: { worktreeId: 'wt-1' } }),
    teardownWorktree: async () => ({ ok: true }),
    mergeOrchestrator: { executeBigMerge: async () => ({ ok: true, value: makeSession() }) },
    resolveTargetPath: async () => '/repo',
    git: {
      readStatus: async () => ({ entries: [] }),
      detectConflictOperation: async () => 'unknown',
      listCommittedFiles: async () => [],
      resolveDefaultBaseRef: async () => 'dev'
    },
    ...overrides
  }
}

describe('triad autonomy host runtime', () => {
  it('normalizes raw string arrays and wrapped agent lists', () => {
    expect(normalizeInstalledAgentList([' claude ', 'dsh', 'claude', '  ', 123])).toEqual([
      'claude',
      'dsh'
    ])
    expect(normalizeInstalledAgentList({ agents: ['codex', 'codex', ''] })).toEqual(['codex'])
    expect(normalizeInstalledAgentList(null)).toEqual([])
  })

  it('wires bigMerge to executeBigMerge and fails closed on conflicts and aborts', async () => {
    const mergeInputs: unknown[] = []
    const host = createTriadAutonomyHostRuntime(
      makeHostDeps({
        mergeOrchestrator: {
          executeBigMerge: async (input) => {
            mergeInputs.push(input)
            return {
              ok: true,
              value: makeSession({
                projectId: input.projectId,
                integrationWorktreePath: '/wt/integration-1',
                mergedGroupIds: input.groupIds
              })
            }
          }
        }
      })
    )
    expect(await host.bigMerge('p1', ['g1', 'g2'])).toEqual({
      ok: true,
      value: { integrationBranch: 'triad-merge-20261229-130000' }
    })
    expect(mergeInputs).toEqual([
      { projectId: 'p1', groupIds: ['g1', 'g2'], snapshotDirtyGroups: true }
    ])

    const conflicted = createTriadAutonomyHostRuntime(
      makeHostDeps({
        mergeOrchestrator: {
          executeBigMerge: async (input) => ({
            ok: true,
            value: makeSession({
              projectId: input.projectId,
              integrationBranch: 'triad-merge-20261229-130001',
              status: 'conflicted',
              mergedGroupIds: [],
              remainingGroupIds: ['g2'],
              conflictedGroupId: 'g1'
            })
          })
        }
      })
    )
    expect(await conflicted.bigMerge('p1', ['g1', 'g2'])).toEqual({
      ok: false,
      code: 'autonomy_merge_conflicted',
      message: 'Merge conflicted: g1.'
    })

    const aborted = createTriadAutonomyHostRuntime(
      makeHostDeps({
        mergeOrchestrator: {
          executeBigMerge: async (input) => ({
            ok: true,
            value: makeSession({
              projectId: input.projectId,
              integrationBranch: 'triad-merge-20261229-130002',
              status: 'aborted',
              mergedGroupIds: [],
              remainingGroupIds: ['g1']
            })
          })
        }
      })
    )
    expect(await aborted.bigMerge('p1', ['g1'])).toEqual({
      ok: false,
      code: 'autonomy_merge_not_merged',
      message: 'Merge not merged: aborted.'
    })
  })

  it('enforces real fail-closed refinery checks on integration branch, conflicts, secrets, scope and verifier', async () => {
    const chosen: TriadAutonomyProposal[] = [
      { id: 'g1', goal: 'Fix', allowedPaths: ['src/main/a.ts'], estimatedFiles: 1, valueScore: 90 }
    ]
    const gitBase = makeHostDeps().git
    const base = createTriadAutonomyHostRuntime(makeHostDeps())
    expect(await base.runRefineryGate('p1', 'main', chosen)).toEqual({
      ok: false,
      detail: 'Refinery rejected non-integration branch: main.'
    })
    expect(await base.runRefineryGate('p1', 'triad-merge-20261229-130000', chosen)).toEqual({
      ok: false,
      detail: 'post_merge_verifier_unconfigured'
    })

    const activeMerge = createTriadAutonomyHostRuntime(
      makeHostDeps({
        git: { ...gitBase, detectConflictOperation: async () => 'merge' },
        verifyPostMerge: () => ({ ok: true })
      })
    )
    expect(await activeMerge.runRefineryGate('p1', 'triad-merge-20261229-130000', chosen)).toEqual({
      ok: false,
      detail: 'Refinery detected active git operation: merge.'
    })

    const leaked = createTriadAutonomyHostRuntime(
      makeHostDeps({
        git: { ...gitBase, readStatus: async () => ({ entries: [{ path: '.env.local' }] }) },
        verifyPostMerge: () => ({ ok: true })
      })
    )
    expect(await leaked.runRefineryGate('p1', 'triad-merge-20261229-130000', chosen)).toEqual({
      ok: false,
      detail: 'Refinery blocked secrets: .env.local.'
    })

    const outOfScope = createTriadAutonomyHostRuntime(
      makeHostDeps({
        git: { ...gitBase, readStatus: async () => ({ entries: [{ path: 'src/other.ts' }] }) },
        verifyPostMerge: () => ({ ok: true })
      })
    )
    expect(await outOfScope.runRefineryGate('p1', 'triad-merge-20261229-130000', chosen)).toEqual({
      ok: false,
      detail: 'Refinery blocked out-of-scope: src/other.ts.'
    })

    const verifiedPaths: string[] = []
    const passing = createTriadAutonomyHostRuntime(
      makeHostDeps({
        verifyPostMerge: (targetPath) => {
          verifiedPaths.push(targetPath)
          return { ok: true }
        }
      })
    )
    await passing.bigMerge('p1', ['g1'])
    expect(await passing.runRefineryGate('p1', 'triad-merge-20261229-130000', chosen)).toEqual({
      ok: true
    })
    expect(verifiedPaths).toEqual(['/wt/int'])
  })

  it('audits real completed git merges and catches committed secrets or out-of-scope files on clean trees', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'triad-refinery-real-'))
    try {
      await runGit(repo, ['init', '-b', 'dev'])
      await runGit(repo, ['config', 'user.email', 'test@example.com'])
      await runGit(repo, ['config', 'user.name', 'Test'])
      await writeFile(join(repo, 'README.md'), 'init\n', 'utf8')
      await runGit(repo, ['add', 'README.md'])
      await runGit(repo, ['commit', '-m', 'init'])

      await runGit(repo, ['checkout', '-b', 'feat-clean'])
      await mkdir(join(repo, 'src', 'main'), { recursive: true })
      await writeFile(join(repo, 'src', 'main', 'a.ts'), 'export const a = 1\n', 'utf8')
      await runGit(repo, ['add', 'src/main/a.ts'])
      await runGit(repo, ['commit', '-m', 'add a'])

      await runGit(repo, ['checkout', '-b', 'triad-merge-20261229-140000', 'dev'])
      await runGit(repo, ['merge', '--no-ff', '--no-edit', 'feat-clean'])

      const realGit = { ...createTriadMergeGitOps(), detectConflictOperation }
      const makeRealHost = (branch: string) =>
        createTriadAutonomyHostRuntime(
          makeHostDeps({
            mergeOrchestrator: {
              executeBigMerge: async (input) => ({
                ok: true,
                value: {
                  projectId: input.projectId,
                  baseRef: 'dev',
                  integrationWorktreeId: 'wt-real',
                  integrationWorktreePath: repo,
                  integrationBranch: branch,
                  status: 'merged',
                  mergedGroupIds: input.groupIds,
                  remainingGroupIds: [],
                  conflictedFiles: []
                }
              })
            },
            resolveTargetPath: async () => repo,
            git: realGit,
            verifyPostMerge: () => ({ ok: true })
          })
        )
      const chosen: TriadAutonomyProposal[] = [
        {
          id: 'g1',
          goal: 'Clean',
          allowedPaths: ['src/main/a.ts'],
          estimatedFiles: 1,
          valueScore: 90
        }
      ]
      const cleanHost = makeRealHost('triad-merge-20261229-140000')
      await cleanHost.bigMerge('p-real', ['g1'])
      expect(
        await cleanHost.runRefineryGate('p-real', 'triad-merge-20261229-140000', chosen)
      ).toEqual({ ok: true })

      await runGit(repo, ['checkout', '-b', 'feat-secret', 'dev'])
      await writeFile(join(repo, '.env.local'), 'SECRET=1\n', 'utf8')
      await runGit(repo, ['add', '.env.local'])
      await runGit(repo, ['commit', '-m', 'leak secret'])
      await runGit(repo, ['checkout', '-b', 'triad-merge-20261229-140001', 'dev'])
      await runGit(repo, ['merge', '--no-ff', '--no-edit', 'feat-secret'])
      const secretHost = makeRealHost('triad-merge-20261229-140001')
      await secretHost.bigMerge('p-real', ['g1'])
      expect(
        await secretHost.runRefineryGate('p-real', 'triad-merge-20261229-140001', chosen)
      ).toEqual({ ok: false, detail: 'Refinery blocked secrets: .env.local.' })

      await runGit(repo, ['checkout', '-b', 'feat-outside', 'dev'])
      await mkdir(join(repo, 'src'), { recursive: true })
      await writeFile(join(repo, 'src', 'outside.ts'), 'export const x = 2\n', 'utf8')
      await runGit(repo, ['add', 'src/outside.ts'])
      await runGit(repo, ['commit', '-m', 'outside'])
      await runGit(repo, ['checkout', '-b', 'triad-merge-20261229-140002', 'dev'])
      await runGit(repo, ['merge', '--no-ff', '--no-edit', 'feat-outside'])
      const outsideHost = makeRealHost('triad-merge-20261229-140002')
      await outsideHost.bigMerge('p-real', ['g1'])
      expect(
        await outsideHost.runRefineryGate('p-real', 'triad-merge-20261229-140002', chosen)
      ).toEqual({ ok: false, detail: 'Refinery blocked out-of-scope: src/outside.ts.' })
    } finally {
      await rm(repo, { recursive: true, force: true })
    }
  })

  it('rejects missing rateLimits in preflight and broadcasts deltas when phase2 liveBus is cold', async () => {
    const frames: TriadLiveAgentOutputFrame[] = []
    const cold = createTriadAutonomyHostRuntime(
      makeHostDeps({
        getRateLimits: null,
        getExistingLiveBus: () => null,
        broadcastDelta: (frame) => frames.push(frame),
        now: () => 4242
      })
    )
    expect(cold.preflightStart()).toEqual({
      ok: false,
      code: 'rate_limits_unavailable',
      message: 'RateLimitService is unavailable.'
    })
    cold.emitDelta({ sessionId: 'run-cold', text: '[autonomy:start] evidence · Test' })
    expect(frames).toEqual([
      {
        kind: 'agent-output-delta',
        seq: 1,
        timestamp: 4242,
        sessionId: 'run-cold',
        runId: 'run-cold',
        text: '[autonomy:start] evidence · Test'
      }
    ])

    const liveDeltas: { sessionId: string; text: string }[] = []
    const warm = createTriadAutonomyHostRuntime(
      makeHostDeps({
        getExistingLiveBus: () => Promise.resolve({ emitDelta: (d) => void liveDeltas.push(d) }),
        broadcastDelta: (frame) => frames.push(frame)
      })
    )
    warm.emitDelta({ sessionId: 'run-warm', text: 'hello' })
    await Promise.resolve()
    expect(liveDeltas).toEqual([{ sessionId: 'run-warm', text: 'hello' }])
    expect(frames).toHaveLength(1)
  })
})
