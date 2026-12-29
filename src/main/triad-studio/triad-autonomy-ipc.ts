import { randomUUID } from 'node:crypto'
import type { IpcHandleListener, IpcHandleRegistrar } from '../ipc/lazy-ipc-handle-group'
import type { RateLimitService } from '../rate-limits/service/rate-limit-service'
import { errorMessage } from '../../shared/errors/error-message'
import * as ch from '../../shared/triad-studio/triad-autonomy-channels'
import { triadFail } from '../../shared/triad-studio/triad-guards'
import * as guard from '../../shared/triad-studio/triad-ipc-guard'
import { TRIAD_LIVE_EVENT_CHANNEL } from '../../shared/triad-studio/triad-live-events'
import type { TriadGuardResult } from '../../shared/triad-studio/triad-types'
import { detectConflictOperation } from '../git/source-control/mutations/git-conflict-operation'
import { createTriadAutonomyHostRuntime } from './triad-autonomy-host-runtime'
import type { TriadAutonomyRunResult } from './triad-autonomy-role-policy'
import { createDefaultTriadMergeOrchestrator } from './triad-group-merge-ipc'
import { createTriadMergeGitOps } from './triad-merge-git-ops'

type IpcEvent = Parameters<IpcHandleListener>[0]
type Snapshot = ch.TriadAutonomyStatusSnapshot
type RunResult = TriadAutonomyRunResult
type StartIn = ch.TriadDecodedStartAutonomyInput
type ActiveRun = { runId: string; pauseRequested: boolean }
export type TriadAutonomyRunHooks = { readonly isPauseRequested: () => boolean }
export type TriadAutonomyIpcOptions = {
  runEngine: (input: StartIn, hooks: TriadAutonomyRunHooks) => Promise<RunResult>
  isTrustedSender: (sender: IpcEvent['sender']) => boolean
  preflightStart?: (input: StartIn) => TriadGuardResult | Promise<TriadGuardResult>
  emitDelta?: (input: { sessionId: string; text: string }) => boolean | void
  now?: () => number
  createRunId?: () => string
}

const ok = <T>(value: T) => ({ ok: true as const, value })
const NO_RT = 'Orca runtime is not ready.'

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
  const on = (
    channel: ch.TriadAutonomyIpcHandleChannel,
    fn: (raw: unknown) => Promise<unknown>
  ) => {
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
  }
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
    const entry: ActiveRun = { runId, pauseRequested: false }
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
      init = { ...idle, runId, status: 'running', goal, mode: policy.mode }
      snapshots.set(projectId, init)
      emit(runId, `[autonomy:start] ${policy.mode} · ${goal}`)
      const res = await options.runEngine(decoded.value, {
        isPauseRequested: () => entry.pauseRequested
      })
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
  const [stateMod, trustMod, agentsMod, phase2Mod, winMod, mergeOrchestrator] = await Promise.all([
    import('../startup/main-process-state'),
    import('../ipc/renderer-requests/main-renderer-sender-trust'),
    import('../runtime/rpc/methods/preflight/installed-agents'),
    import('./triad-phase2-default-runtime'),
    import('../window/app-window-routing'),
    createDefaultTriadMergeOrchestrator()
  ])
  const getRt = () => stateMod.mainProcessState.core.runtime
  type Rt = NonNullable<ReturnType<typeof getRt>>
  type RtOut<T> = { ok: true; value: T } | { ok: false; code: string; message: string }
  const runRt = <T>(code: string, fn: (rt: Rt) => Promise<T>): Promise<RtOut<T>> => {
    const rt = getRt()
    const err = (e: unknown) => triadFail(code, errorMessage(e))
    return rt ? fn(rt).then(ok, err) : Promise.resolve(triadFail('runtime_unavailable', NO_RT))
  }
  const rmOpts = { force: true, waitForBackgroundRemoval: true }
  const wtFlags = { nameWasGenerated: true, wslUserAct: true } as const
  const hostRuntime = createTriadAutonomyHostRuntime({
    getRateLimits: rateLimits ? () => rateLimits.getState() : null,
    readInstalledAgents: () =>
      runRt('agents', (rt) => agentsMod.listInstalledWorkspaceAgents(rt, {})).then((r) =>
        r.ok ? r.value : []
      ),
    provisionWorktree: (pid, id) =>
      runRt('autonomy_worktree_failed', async (rt) => {
        const req = { repoSelector: `id:${pid}`, name: `triad-auto-${id}`, ...wtFlags }
        return { worktreeId: (await rt.createManagedWorktree(req)).worktree.id }
      }),
    teardownWorktree: (id) =>
      runRt('autonomy_teardown_failed', (rt) => rt.removeManagedWorktree(`id:${id}`, rmOpts)).then(
        (r) => (r.ok ? { ok: true } : r)
      ),
    mergeOrchestrator,
    resolveTargetPath: async (pid, branch) => {
      const rt = getRt()
      if (!rt) {
        return null
      }
      if (branch === null) {
        return rt.listRepos().find((r) => r.id === pid)?.path ?? null
      }
      const { worktrees } = await rt.listManagedWorktrees(undefined, Number.MAX_SAFE_INTEGER)
      return worktrees.find((w) => w.repoId === pid && w.branch === branch)?.path ?? null
    },
    git: { ...createTriadMergeGitOps(), detectConflictOperation },
    getExistingLiveBus: () =>
      phase2Mod.getExistingTriadPhase2DefaultRuntime()?.then((r) => r.liveBus) ?? null,
    broadcastDelta: (frame) => winMod.sendToAllFullWindows(TRIAD_LIVE_EVENT_CHANNEL, frame)
  })
  registerTriadAutonomyIpcHandlers(ipc, {
    ...hostRuntime,
    isTrustedSender: trustMod.isFullTrustRendererSender
  })
}
