import { randomUUID } from 'node:crypto'
import { isTuiAgent } from '../../shared/agent-launch/catalog/tui-agent-config'
import type { AgentSessionTurnCompletionEvent } from '../../shared/agent-session/view/agent-session-turn-completion-wire'
import { errorMessage } from '../../shared/errors/error-message'
import type { AgentLaunchSurfaceFactory } from '../agent-launch/agent-launch-surface-factories'
import * as proto from './triad-autonomy-agent-protocol'
import type * as rp from './triad-autonomy-role-policy'
import { deliverTriadInitialTurn, type TriadDeliveryRuntime } from './triad-dual-channel-delivery'
import { toTriadHostOperationId } from './triad-host-operation-id'
import type { TriadTurnCompletionHost } from './triad-live-event-bus'

export type TriadAutonomyAgentHooks = {
  readonly isPauseRequested: () => boolean
  readonly onPauseRequested?: (listener: () => void) => () => void
}
export type TriadAutonomyAgentContext = { readonly projectId: string; readonly runId?: string }
export type TriadAutonomySessionHost = TriadTurnCompletionHost & {
  close: (sessionId: string, reason: 'user-close') => Promise<unknown>
}
export type TriadAutonomyAgentRunnerDeps = {
  readonly getDeliveryRuntime: () => TriadDeliveryRuntime | null
  readonly getSessionHost: () => TriadAutonomySessionHost | null
  readonly createSurfaceFactory: (opId: string) => AgentLaunchSurfaceFactory | null
  readonly resolveSharedWorktreeId: (projectId: string) => Promise<string | null>
  readonly readLatestAssistantText: (sessionId: string) => Promise<string | null>
  readonly readWorktreeDiffStat?: (worktreeId: string) => Promise<string | null>
  readonly emitDelta?: (input: { sessionId: string; text: string }) => void
  readonly trackPendingClose?: (worktreeId: string, done: Promise<unknown>) => void
  readonly deliverInitialTurn?: typeof deliverTriadInitialTurn
  readonly scheduleTimeout?: (ms: number, onTimeout: () => void) => () => void
  readonly createOperationId?: () => string
}

type TurnCompletion = Extract<AgentSessionTurnCompletionEvent, { type: 'completion' }>['completion']
type AbortKind = 'paused' | 'timeout'
type TurnSignal =
  | { kind: 'completion'; completion: TurnCompletion }
  | { kind: 'closed' | AbortKind }
type Race =
  | { ok: true; out: Awaited<ReturnType<typeof deliverTriadInitialTurn>> }
  | { ok: false; sig: TurnSignal }
type ScheduleFn = (ms: number, onTimeout: () => void) => () => void
type Host = TriadAutonomySessionHost
type Hooks = TriadAutonomyAgentHooks
type Ctx = TriadAutonomyAgentContext
type TurnSt = { sid: string | null; abort: AbortKind | null; off: boolean; done: Promise<unknown> }

const CLOSE_GRACE_MS = 5_000
const defaultTimeout: ScheduleFn = (ms, fn) => {
  const t = setTimeout(fn, ms)
  return () => clearTimeout(t)
}

function signalError(sig: TurnSignal, role: rp.TriadAutonomyRole, agent: string, ms: number) {
  if (sig.kind !== 'completion') {
    return sig.kind === 'paused'
      ? 'user-paused'
      : sig.kind === 'timeout'
        ? `autonomy_turn_timeout: ${role} (${agent}) exceeded ${ms}ms.`
        : `autonomy_session_closed: ${role} (${agent}) closed unexpectedly.`
  }
  const c = sig.completion
  return c.outcome === 'success'
    ? null
    : c.failure?.detail?.text.trim() || c.failure?.kind || `autonomy_agent_turn_${c.outcome}`
}

function createTurnControl(host: Host, opId: string, hooks: Hooks, ms: number, sched: ScheduleFn) {
  let targetId: string | null = null
  let resolveSig: ((sig: TurnSignal) => void) | null = null
  const promise = new Promise<TurnSignal>((r) => void (resolveSig = r))
  const early = new Map<string, TurnSignal>()
  const st: TurnSt = { sid: null, abort: null, off: false, done: Promise.resolve() }
  const settle = (sig: TurnSignal) => {
    resolveSig?.(sig)
    resolveSig = null
  }
  const push = (id: string, s: TurnSignal) => (targetId === id ? settle(s) : void early.set(id, s))
  const unsubTurn = host.subscribeTurnCompletions({
    id: `triad-auto-turn-${opId}`,
    emit: (ev) =>
      ev.type === 'completion' &&
      push(ev.completion.sessionId, { kind: 'completion', completion: ev.completion }),
    onClosed: (id) => push(id, { kind: 'closed' })
  })
  const ac = new AbortController()
  const stop = () => {
    if (st.sid !== null && !st.off) {
      st.off = true
      let cancel: (() => void) | undefined
      const cap = new Promise<void>((r) => void (cancel = sched(CLOSE_GRACE_MS, r)))
      st.done = Promise.race([
        host.close(st.sid, 'user-close').catch(() => undefined),
        cap
      ]).finally(() => cancel?.())
    }
    return st.done
  }
  const abort = (kind: AbortKind) => {
    st.abort ??= kind
    ac.abort()
    void stop()
    settle({ kind })
  }
  const gs = [hooks.onPauseRequested?.(() => abort('paused')), sched(ms, () => abort('timeout'))]
  const disarm = () => gs.splice(0).forEach((fn) => fn?.())
  const track = (sid: string) => {
    st.sid = sid
    if (st.abort !== null || hooks.isPauseRequested()) {
      void stop()
    }
  }
  const bind = (sid: string) => {
    targetId = sid
    const hit = early.get(sid)
    if (hit) {
      settle(hit)
    }
  }
  const dispose = () => {
    disarm()
    unsubTurn()
    early.clear()
  }
  return { st, promise, signal: ac.signal, stop, abort, disarm, track, bind, dispose }
}

export function createTriadAutonomyAgentRunner(deps: TriadAutonomyAgentRunnerDeps) {
  return async (req: rp.TriadAgentRequest, hooks: Hooks, ctx: Ctx): Promise<rp.TriadAgentReply> => {
    if (hooks.isPauseRequested()) {
      return { error: 'user-paused' }
    }
    if (!isTuiAgent(req.agent)) {
      return { error: `Unsupported Triad agent: ${req.agent}` }
    }
    const runtime = deps.getDeliveryRuntime()
    const host = deps.getSessionHost()
    if (!runtime || !host) {
      return { error: 'Orca structured agent runtime is not ready.' }
    }
    const worktreeId = req.worktreeId?.trim() || (await deps.resolveSharedWorktreeId(ctx.projectId))
    if (hooks.isPauseRequested()) {
      return { error: 'user-paused' }
    }
    const opId = deps.createOperationId?.() ?? `triad-auto-${randomUUID()}`
    const baseFactory = worktreeId ? deps.createSurfaceFactory(toTriadHostOperationId(opId)) : null
    if (!worktreeId || !baseFactory) {
      return { error: worktreeId ? 'Agent launch surfaces unavailable.' : 'No active workspace.' }
    }
    const role = proto.inferTriadAutonomyRole(req)
    const ms = proto.TRIAD_AUTONOMY_TURN_TIMEOUT_MS[role]
    const emit = (text: string) => ctx.runId && deps.emitDelta?.({ sessionId: ctx.runId, text })
    const sched = deps.scheduleTimeout ?? defaultTimeout
    const ctrl = createTurnControl(host, opId, hooks, ms, sched)
    try {
      emit(`[autonomy:agent] start ${role} (${req.agent})`)
      const dp = (deps.deliverInitialTurn ?? deliverTriadInitialTurn)({
        runtime,
        worktreeId,
        agent: req.agent,
        promptText: proto.buildTriadAutonomyStructuredPrompt(role, req.prompt),
        operationId: opId,
        attemptCount: 0,
        signal: ctrl.signal,
        surfaces: {
          ...baseFactory,
          createStructuredSession: async (args) => {
            const c = await baseFactory.createStructuredSession(args)
            ctrl.track(c.sessionId)
            return c
          },
          createTerminalAgent: () => Promise.reject(new Error('autonomy_requires_structured_agent'))
        },
        ...req.launchEnvelope
      })
      const raced = await Promise.race<Race>([
        dp.then((out) => ({ ok: true, out })),
        ctrl.promise.then((sig) => ({ ok: false, sig }))
      ])
      if (!raced.ok) {
        const late = dp.then(ctrl.stop, ctrl.stop)
        deps.trackPendingClose?.(worktreeId, late)
        await ctrl.st.done
        return { error: signalError(raced.sig, role, req.agent, ms) ?? 'user-paused' }
      }
      const { status, reason } = raced.out
      if ((status !== 'journaled' && status !== 'queued') || ctrl.st.sid === null) {
        await ctrl.stop()
        return { error: `autonomy_requires_structured_agent: ${req.agent} (${reason ?? status})` }
      }
      if (ctrl.st.abort !== null || hooks.isPauseRequested()) {
        ctrl.abort(ctrl.st.abort ?? 'paused')
      }
      ctrl.bind(ctrl.st.sid)
      const sig = await ctrl.promise
      ctrl.disarm()
      await ctrl.st.done
      const sigErr = signalError(sig, role, req.agent, ms)
      if (sigErr !== null) {
        return { error: sigErr }
      }
      const text = await deps.readLatestAssistantText(ctrl.st.sid)
      if (!text?.trim()) {
        return { error: 'autonomy_invalid_agent_reply: empty assistant output.' }
      }
      const diff =
        role === 'executor' ? await deps.readWorktreeDiffStat?.(worktreeId).catch(() => null) : null
      emit(`[autonomy:agent] done ${role} (${req.agent})`)
      const opt = diff ? { fallbackDiffStat: diff } : undefined
      return proto.parseTriadAutonomyAgentReply(role, text, opt)
    } catch (caught) {
      await ctrl.stop()
      return { error: errorMessage(caught) }
    } finally {
      ctrl.dispose()
    }
  }
}
