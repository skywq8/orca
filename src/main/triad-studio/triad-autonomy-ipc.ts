import { randomUUID } from 'node:crypto'
import { detectConflictOperation } from '../git/source-control/mutations/git-conflict-operation'
import type { IpcHandleListener, IpcHandleRegistrar } from '../ipc/lazy-ipc-handle-group'
import type { RateLimitService } from '../rate-limits/service/rate-limit-service'
import { sendToAllFullWindows } from '../window/app-window-routing'
import { errorMessage } from '../../shared/errors/error-message'
import * as ch from '../../shared/triad-studio/triad-autonomy-channels'
import { triadFail } from '../../shared/triad-studio/triad-guards'
import * as guard from '../../shared/triad-studio/triad-ipc-guard'
import { TRIAD_LIVE_EVENT_CHANNEL } from '../../shared/triad-studio/triad-live-events'
import type { TriadGuardResult } from '../../shared/triad-studio/triad-types'
import type { TriadAutonomyAgentHooks } from './triad-autonomy-agent-runner'
import { createDefaultTriadAutonomyLiveDeps } from './triad-autonomy-default-wiring'
import { createTriadAutonomyHostRuntime } from './triad-autonomy-host-runtime'
import type { TriadAutonomyRunResult } from './triad-autonomy-role-policy'
import { createDefaultTriadMergeOrchestrator } from './triad-group-merge-ipc'
import { createTriadMergeGitOps } from './triad-merge-git-ops'
import { getExistingTriadPhase2DefaultRuntime } from './triad-phase2-default-runtime'

type IpcEvent = Parameters<IpcHandleListener>[0]
type Snapshot = ch.TriadAutonomyStatusSnapshot
type RunResult = TriadAutonomyRunResult
type StartIn = ch.TriadDecodedStartAutonomyInput
type ActiveRun = {
  runId: string
  pauseRequested: boolean
  started: boolean
  listeners: Set<() => void>
}
export type TriadAutonomyRunHooks = TriadAutonomyAgentHooks
export type TriadAutonomyIpcOptions = {
  runEngine: (input: StartIn, hooks: TriadAutonomyRunHooks, runId?: string) => Promise<RunResult>
  isTrustedSender: (sender: IpcEvent['sender']) => boolean
  preflightStart?: (input: StartIn) => TriadGuardResult | Promise<TriadGuardResult>
  emitDelta?: (input: { sessionId: string; text: string }) => boolean | void
  now?: () => number
  createRunId?: () => string
}

const ok = <T>(value: T) => ({ ok: true as const, value })

function toTerminal(base: Snapshot, res: RunResult, paused: boolean, at: number): Snapshot {
  const stop = paused && res.status === 'stopped'
  const { ok: _ok, pushed: _p, stoppedAtIntegrationBranch: _s, ...fields } = res
  return {
    ...base,
    ...fields,
    stopReason: stop ? 'user-paused' : res.stopReason,
    pitfallCandidates: [...res.pitfallCandidates],
    errorFingerprints: [...res.errorFingerprints],
    pauseRequested: paused,
    updatedAt: at
  }
}

export function registerTriadAutonomyIpcHandlers(
  ipc: IpcHandleRegistrar,
  options: TriadAutonomyIpcOptions
): void {
  const activeRuns = new Map<string, ActiveRun>()
  const snapshots = new Map<string, Snapshot>()
  const now = (): number => options.now?.() ?? Date.now()
  const emit = (sessionId: string, text: string) => options.emitDelta?.({ sessionId, text })
  const read = (id: string) => snapshots.get(id) ?? ch.createIdleTriadAutonomySnapshot(id, now())
  const on = (channel: ch.TriadAutonomyIpcHandleChannel, fn: (raw: unknown) => Promise<unknown>) =>
    ipc.handle(channel, async (event, payload) => {
      guard.assertTriadTrustedSender(options.isTrustedSender(event.sender), channel)
      try {
        return await fn(payload)
      } catch (caught) {
        if (caught instanceof guard.TriadUnauthorizedSenderError) {
          throw caught
        }
        return triadFail('triad_autonomy_ipc_error', errorMessage(caught))
      }
    })
  on(ch.TRIAD_AUTONOMY_IPC_CHANNELS.startAutonomy, async (raw) => {
    const decoded = ch.decodeTriadStartAutonomyInput(raw)
    if (!decoded.ok) {
      return decoded
    }
    const { projectId, goal, policy } = decoded.value
    if (activeRuns.has(projectId)) {
      return triadFail('autonomy_already_running', 'An autonomy run is already active.')
    }
    const runId = options.createRunId?.() ?? randomUUID()
    const entry: ActiveRun = { runId, pauseRequested: false, started: false, listeners: new Set() }
    activeRuns.set(projectId, entry)
    let init: Snapshot | null = null
    try {
      if (options.preflightStart) {
        const preflight = await options.preflightStart(decoded.value)
        if (!preflight.ok) {
          return preflight
        }
      }
      const idle = ch.createIdleTriadAutonomySnapshot(projectId, now())
      init = {
        ...idle,
        runId,
        status: 'running',
        goal,
        mode: policy.mode,
        pauseRequested: entry.pauseRequested
      }
      entry.started = true
      snapshots.set(projectId, init)
      emit(runId, `[autonomy:start] ${policy.mode} · ${goal}`)
      const hooks: TriadAutonomyRunHooks = {
        isPauseRequested: () => entry.pauseRequested,
        onPauseRequested: (listener) => {
          if (entry.pauseRequested) {
            listener()
            return () => undefined
          }
          entry.listeners.add(listener)
          return () => {
            entry.listeners.delete(listener)
          }
        }
      }
      const res = await options.runEngine(decoded.value, hooks, runId)
      const done = toTerminal(init, res, entry.pauseRequested, now())
      snapshots.set(projectId, done)
      emit(runId, `[autonomy:${done.status}] ${done.stopReason ?? 'done'}`)
      return ok(done)
    } catch (caught) {
      const detail = errorMessage(caught)
      if (init !== null) {
        snapshots.set(projectId, {
          ...init,
          status: 'failed',
          stopReason: 'tool-gate-failed',
          pauseRequested: entry.pauseRequested,
          updatedAt: now(),
          detail
        })
        emit(runId, `[autonomy:failed] ${detail}`)
      }
      return triadFail('triad_autonomy_run_failed', detail)
    } finally {
      entry.listeners.clear()
      if (activeRuns.get(projectId)?.runId === runId) {
        activeRuns.delete(projectId)
      }
    }
  })
  on(ch.TRIAD_AUTONOMY_IPC_CHANNELS.pauseAutonomy, async (raw) => {
    const decoded = ch.decodeTriadProjectIdInput(raw, 'pauseAutonomy')
    if (!decoded.ok) {
      return decoded
    }
    const id = decoded.value.projectId
    const active = activeRuns.get(id)
    if (!active) {
      return ok(read(id))
    }
    active.pauseRequested = true
    const listeners = [...active.listeners]
    active.listeners.clear()
    for (const listener of listeners) {
      try {
        listener()
      } catch {
        continue
      }
    }
    if (!active.started) {
      return ok(read(id))
    }
    const updated: Snapshot = { ...read(id), pauseRequested: true, updatedAt: now() }
    snapshots.set(id, updated)
    emit(active.runId, '[autonomy:pause-requested]')
    return ok(updated)
  })
  on(ch.TRIAD_AUTONOMY_IPC_CHANNELS.getAutonomyStatus, async (raw) => {
    const decoded = ch.decodeTriadProjectIdInput(raw, 'getAutonomyStatus')
    return decoded.ok ? ok(read(decoded.value.projectId)) : decoded
  })
}

export async function registerDefaultTriadAutonomyIpcHandlers(
  ipc: IpcHandleRegistrar,
  rateLimits?: RateLimitService | null
): Promise<void> {
  let emitAgentDelta: ((d: { sessionId: string; text: string }) => void) | undefined
  const [trust, liveDeps, mergeOrchestrator] = await Promise.all([
    import('../ipc/renderer-requests/main-renderer-sender-trust'),
    createDefaultTriadAutonomyLiveDeps((d) => emitAgentDelta?.(d)),
    createDefaultTriadMergeOrchestrator()
  ])
  const host = createTriadAutonomyHostRuntime({
    ...liveDeps,
    getRateLimits: rateLimits ? () => rateLimits.getState() : null,
    mergeOrchestrator,
    git: { ...createTriadMergeGitOps(), detectConflictOperation },
    getExistingLiveBus: () =>
      getExistingTriadPhase2DefaultRuntime()?.then((r) => r.liveBus) ?? null,
    broadcastDelta: (frame) => sendToAllFullWindows(TRIAD_LIVE_EVENT_CHANNEL, frame)
  })
  emitAgentDelta = host.emitDelta
  const isTrustedSender = trust.isFullTrustRendererSender
  registerTriadAutonomyIpcHandlers(ipc, { ...host, isTrustedSender })
}
