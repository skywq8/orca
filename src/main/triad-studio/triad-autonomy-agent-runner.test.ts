import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import type { AgentSessionTurnCompletionEvent } from '../../shared/agent-session/view/agent-session-turn-completion-wire'
import type { AgentLaunchSurfaceFactory } from '../agent-launch/agent-launch-surface-factories'
import { detectConflictOperation } from '../git/source-control/mutations/git-conflict-operation'
import { TRIAD_AUTONOMY_TURN_TIMEOUT_MS } from './triad-autonomy-agent-protocol'
import {
  createTriadAutonomyAgentRunner,
  type TriadAutonomyAgentHooks,
  type TriadAutonomyAgentRunnerDeps,
  type TriadAutonomySessionHost
} from './triad-autonomy-agent-runner'
import {
  createEphemeralAutonomyGroupOps,
  createWorktreeCloseTracker
} from './triad-autonomy-default-wiring'
import { createTriadAutonomyHostRuntime } from './triad-autonomy-host-runtime'
import { createTriadPostMergeVerifier } from './triad-autonomy-post-merge-verifier'
import type { TriadAgentRequest, TriadAutonomyProposal } from './triad-autonomy-role-policy'
import type { TriadDeliveryRuntime } from './triad-dual-channel-delivery'
import { createTriadGroupMergeOrchestrator } from './triad-group-merge-orchestrator'
import { createTriadGroupStore } from './triad-group-store'
import { createTriadMergeGitOps } from './triad-merge-git-ops'

const execFileAsync = promisify(execFile)
const runGit = (cwd: string, args: readonly string[]) =>
  execFileAsync('git', [...args], { cwd, windowsHide: true })
const flushMicrotasks = async () => {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve()
  }
}

type Sub = Parameters<TriadAutonomySessionHost['subscribeTurnCompletions']>[0]

const PLAN_ENV: TriadAgentRequest['launchEnvelope'] = {
  chatOptions: { interactionMode: 'plan' }
}
const EXEC_ENV: TriadAgentRequest['launchEnvelope'] = {}

function makeCompletion(
  sessionId: string,
  outcome: 'success' | 'failure' = 'success',
  failureText?: string
): AgentSessionTurnCompletionEvent {
  return {
    type: 'completion',
    completion: {
      scope: {
        executionHostId: 'local',
        wslDistro: null,
        workspaceId: 'wt-1',
        workspaceKind: 'git-worktree'
      },
      sessionId,
      turnId: 'turn-1',
      outcome,
      completedAt: 1000,
      ...(failureText
        ? {
            failure: {
              kind: 'providerStartFailed',
              detail: { text: failureText, audience: 'person' }
            }
          }
        : {})
    }
  }
}

function makeRunnerHarness(
  opts: {
    assistantText?: string | null
    diffStat?: string | null
    deliverStatus?: 'journaled' | 'queued' | 'handed-to-terminal'
    emitSynchronously?: boolean
    createSessionOnDeliver?: boolean
    autoComplete?: boolean
    completionOutcome?: 'success' | 'failure'
    completionFailureText?: string
    hangDeliver?: Promise<void>
    hangCreateSession?: Promise<void>
    hangClose?: Promise<void>
    throwInDeliver?: string
    onReadAssistant?: () => void
    trackPendingClose?: (worktreeId: string, done: Promise<unknown>) => void
    onClose?: (sid: string) => void
    onDeliverBeforeReturn?: (
      sid: string,
      emit: (ev: AgentSessionTurnCompletionEvent) => void
    ) => void
  } = {}
) {
  const subs = new Map<string, Sub>()
  const closedSessions: { sid: string; reason: string }[] = []
  const deltas: { sessionId: string; text: string }[] = []
  const deliveredCalls: {
    worktreeId: string
    agent: string
    promptText: string
    interactionMode?: string
  }[] = []
  const timers: { ms: number; fn: () => void; cancelled: boolean }[] = []
  const signals: (AbortSignal | undefined)[] = []
  let seq = 0

  const emitToSubs = (ev: AgentSessionTurnCompletionEvent) => {
    for (const sub of Array.from(subs.values())) {
      sub.emit(ev)
    }
  }
  const closeToSubs = (sid: string) => {
    for (const sub of Array.from(subs.values())) {
      sub.onClosed?.(sid)
    }
  }
  const host: TriadAutonomySessionHost = {
    subscribeTurnCompletions: (sub) => {
      subs.set(sub.id, sub)
      return () => {
        subs.delete(sub.id)
      }
    },
    close: async (sid, reason) => {
      if (opts.hangClose) {
        await opts.hangClose
      }
      opts.onClose?.(sid)
      closedSessions.push({ sid, reason })
    }
  }
  const runtime: TriadDeliveryRuntime = JSON.parse('{}')
  const makeSurface = (): AgentLaunchSurfaceFactory => {
    const raw: AgentLaunchSurfaceFactory = JSON.parse('{}')
    type StructuredSurface = Awaited<
      ReturnType<AgentLaunchSurfaceFactory['createStructuredSession']>
    >
    const baseStructured: StructuredSurface = JSON.parse('{}')
    return {
      ...raw,
      createStructuredSession: async () => {
        if (opts.hangCreateSession) {
          await opts.hangCreateSession
        }
        return { ...baseStructured, sessionId: `sid-${(seq += 1)}` }
      }
    }
  }
  const deps: TriadAutonomyAgentRunnerDeps = {
    getDeliveryRuntime: () => runtime,
    getSessionHost: () => host,
    createSurfaceFactory: () => makeSurface(),
    resolveSharedWorktreeId: async (pid) => `shared-${pid}`,
    readLatestAssistantText: async () => {
      opts.onReadAssistant?.()
      return opts.assistantText === undefined ? '{"ok":true}' : opts.assistantText
    },
    readWorktreeDiffStat: async () => opts.diffStat ?? null,
    emitDelta: (d) => deltas.push(d),
    ...(opts.trackPendingClose ? { trackPendingClose: opts.trackPendingClose } : {}),
    scheduleTimeout: (ms, fn) => {
      const rec = { ms, fn, cancelled: false }
      timers.push(rec)
      return () => {
        rec.cancelled = true
      }
    },
    createOperationId: () => `op-${seq + 1}`,
    deliverInitialTurn: async (input) => {
      expect(subs.size).toBeGreaterThan(0)
      signals.push(input.signal)
      await expect(input.surfaces.createTerminalAgent(JSON.parse('{}'))).rejects.toThrow(
        'autonomy_requires_structured_agent'
      )
      deliveredCalls.push({
        worktreeId: input.worktreeId,
        agent: input.agent,
        promptText: input.promptText,
        ...(input.chatOptions?.interactionMode
          ? { interactionMode: input.chatOptions.interactionMode }
          : {})
      })
      const status = opts.deliverStatus ?? 'journaled'
      if (opts.createSessionOnDeliver ?? status !== 'handed-to-terminal') {
        const created = await input.surfaces.createStructuredSession({
          agent: input.agent,
          worktreeId: input.worktreeId
        })
        if (opts.hangDeliver) {
          await opts.hangDeliver
        }
        if (opts.throwInDeliver) {
          throw new Error(opts.throwInDeliver)
        }
        if (opts.onDeliverBeforeReturn) {
          opts.onDeliverBeforeReturn(created.sessionId, emitToSubs)
        } else if (opts.emitSynchronously) {
          emitToSubs(
            makeCompletion(
              created.sessionId,
              opts.completionOutcome ?? 'success',
              opts.completionFailureText
            )
          )
        } else if (opts.autoComplete !== false) {
          queueMicrotask(() =>
            emitToSubs(
              makeCompletion(
                created.sessionId,
                opts.completionOutcome ?? 'success',
                opts.completionFailureText
              )
            )
          )
        }
      }
      const baseOutcome = {
        source: 'launch' as const,
        retryable: false,
        neverResend: true,
        requiresManualAction: false,
        canAutoRetry: false
      }
      if (status === 'handed-to-terminal') {
        return { ...baseOutcome, status: 'handed-to-terminal', reason: 'terminal_only' }
      }
      return { ...baseOutcome, status }
    }
  }
  return {
    run: createTriadAutonomyAgentRunner(deps),
    subs,
    closedSessions,
    deltas,
    deliveredCalls,
    timers,
    signals,
    emitToSubs,
    closeToSubs
  }
}

function makeHooks() {
  let paused = false
  const listeners = new Set<() => void>()
  const hooks: TriadAutonomyAgentHooks = {
    isPauseRequested: () => paused,
    onPauseRequested: (fn) => {
      if (paused) {
        fn()
        return () => undefined
      }
      listeners.add(fn)
      return () => {
        listeners.delete(fn)
      }
    }
  }
  return {
    hooks,
    triggerPause: () => {
      paused = true
      for (const fn of Array.from(listeners)) {
        fn()
      }
      listeners.clear()
    }
  }
}

const runPlan = (
  h: ReturnType<typeof makeRunnerHarness>,
  hooks = makeHooks().hooks,
  prompt = 'Plan'
) => h.run({ agent: 'claude', prompt, launchEnvelope: PLAN_ENV }, hooks, { projectId: 'p1' })
const runVer = (
  h: ReturnType<typeof makeRunnerHarness>,
  prompt = 'You are an independent verifier. Check'
) =>
  h.run({ agent: 'claude', prompt, launchEnvelope: PLAN_ENV }, makeHooks().hooks, {
    projectId: 'p1'
  })
const runExec = (
  h: ReturnType<typeof makeRunnerHarness>,
  agent: string,
  prompt: string,
  worktreeId?: string,
  hooks = makeHooks().hooks
) =>
  h.run({ agent, prompt, ...(worktreeId ? { worktreeId } : {}), launchEnvelope: EXEC_ENV }, hooks, {
    projectId: 'p1'
  })

describe('triad autonomy structured agent runner', () => {
  it('runs all 4 roles cleanly, emits deltas, backfills executor diffStat, and cleans subscriptions', async () => {
    const planner = makeRunnerHarness({
      assistantText: JSON.stringify({
        evidence: ['checked wiring'],
        proposals: [
          {
            id: 'g1',
            goal: 'Harden wiring',
            allowedPaths: ['src/main/a.ts'],
            estimatedFiles: 1,
            valueScore: 92
          }
        ]
      })
    })
    const planRes = await planner.run(
      { agent: 'claude', prompt: 'Propose next step', launchEnvelope: PLAN_ENV },
      makeHooks().hooks,
      { projectId: 'p1', runId: 'run-1' }
    )
    expect(planRes).toEqual({
      evidence: ['checked wiring'],
      proposals: [
        {
          id: 'g1',
          goal: 'Harden wiring',
          allowedPaths: ['src/main/a.ts'],
          estimatedFiles: 1,
          valueScore: 92
        }
      ]
    })
    expect(planner.deliveredCalls[0]?.worktreeId).toBe('shared-p1')
    expect(planner.deliveredCalls[0]?.interactionMode).toBe('plan')
    expect(planner.timers[0]?.ms).toBe(TRIAD_AUTONOMY_TURN_TIMEOUT_MS.planner)
    expect(planner.timers[0]?.cancelled).toBe(true)
    expect(planner.subs.size).toBe(0)
    expect(planner.deltas).toEqual([
      { sessionId: 'run-1', text: '[autonomy:agent] start planner (claude)' },
      { sessionId: 'run-1', text: '[autonomy:agent] done planner (claude)' }
    ])

    const redTeam = makeRunnerHarness({
      assistantText: JSON.stringify({
        critiques: [{ severity: 'P1', summary: 'Missing edge check', evidence: 'a.ts:12' }]
      })
    })
    const redRes = await redTeam.run(
      { agent: 'codex', prompt: '[red-team] Audit proposal', launchEnvelope: PLAN_ENV },
      makeHooks().hooks,
      { projectId: 'p1' }
    )
    expect(redRes).toEqual({
      critiques: [{ severity: 'P1', summary: 'Missing edge check', evidence: 'a.ts:12' }]
    })
    expect(redTeam.timers[0]?.ms).toBe(TRIAD_AUTONOMY_TURN_TIMEOUT_MS['red-team'])

    const executor = makeRunnerHarness({
      assistantText: JSON.stringify({ ok: true }),
      diffStat: 'src/main/a.ts | 12 ++++++++++++'
    })
    const execRes = await executor.run(
      { agent: 'dsh', prompt: 'Implement g1', worktreeId: 'wt-g1', launchEnvelope: EXEC_ENV },
      makeHooks().hooks,
      { projectId: 'p1', runId: 'run-1' }
    )
    expect(execRes).toEqual({
      ok: true,
      diffStat: 'src/main/a.ts | 12 ++++++++++++'
    })
    expect(executor.deliveredCalls[0]?.worktreeId).toBe('wt-g1')
    expect(executor.timers[0]?.ms).toBe(TRIAD_AUTONOMY_TURN_TIMEOUT_MS.executor)

    const verifier = makeRunnerHarness({
      assistantText: JSON.stringify({ ok: true, error: '' })
    })
    expect(await runVer(verifier, 'You are an independent verifier. Verify g1')).toEqual({
      ok: true
    })
    expect(verifier.timers[0]?.ms).toBe(TRIAD_AUTONOMY_TURN_TIMEOUT_MS.verifier)
  })

  it('buffers synchronous early completion events arriving before deliverInitialTurn resolves', async () => {
    const h = makeRunnerHarness({
      emitSynchronously: true,
      assistantText: JSON.stringify({ ok: true, error: '' })
    })
    expect(await runVer(h, 'You are an independent verifier. Quick verify')).toEqual({ ok: true })
    expect(h.subs.size).toBe(0)
  })

  it('fails closed on empty replies, malformed JSON, terminal-only handoff, and unsupported agents', async () => {
    expect(await runVer(makeRunnerHarness({ assistantText: '   ' }))).toEqual({
      error: 'autonomy_invalid_agent_reply: empty assistant output.'
    })
    const badRes = await runPlan(
      makeRunnerHarness({ assistantText: 'not valid json output' }),
      undefined,
      'Plan next round'
    )
    expect(badRes.error).toContain('autonomy_invalid_agent_reply')
    const terminalOnly = makeRunnerHarness({ deliverStatus: 'handed-to-terminal' })
    expect(await runExec(terminalOnly, 'dsh', 'Run edit')).toEqual({
      error: 'autonomy_requires_structured_agent: dsh (terminal_only)'
    })
    expect(
      await makeRunnerHarness().run(
        { agent: 'not-a-real-cli', prompt: 'Plan', launchEnvelope: PLAN_ENV },
        makeHooks().hooks,
        { projectId: 'p1' }
      )
    ).toEqual({ error: 'Unsupported Triad agent: not-a-real-cli' })
  })

  it('immediately closes session on mid-turn pause, pre-pause, and in-flight pause', async () => {
    const pre = makeRunnerHarness()
    const preHooks = makeHooks()
    preHooks.triggerPause()
    expect(await runPlan(pre, preHooks.hooks)).toEqual({ error: 'user-paused' })
    expect(pre.deliveredCalls).toHaveLength(0)

    const mid = makeRunnerHarness({ autoComplete: false })
    const midHooks = makeHooks()
    const pending = runExec(mid, 'dsh', 'Long edit', 'wt-1', midHooks.hooks)
    await flushMicrotasks()
    midHooks.triggerPause()
    expect(await pending).toEqual({ error: 'user-paused' })
    expect(mid.closedSessions).toEqual([{ sid: 'sid-1', reason: 'user-close' }])
    expect(mid.timers[0]?.cancelled).toBe(true)
    expect(mid.subs.size).toBe(0)

    const inFlightHooks = makeHooks()
    const inFlight = makeRunnerHarness({
      autoComplete: false,
      onDeliverBeforeReturn: () => inFlightHooks.triggerPause()
    })
    expect(await runPlan(inFlight, inFlightHooks.hooks)).toEqual({ error: 'user-paused' })
    expect(inFlight.closedSessions).toEqual([{ sid: 'sid-1', reason: 'user-close' }])
  })

  it('closes session immediately on timeout and handles unexpected close or failed turn outcome', async () => {
    const timed = makeRunnerHarness({ autoComplete: false })
    const pending = runExec(timed, 'codex', 'Stuck turn', 'wt-2')
    await flushMicrotasks()
    expect(timed.timers).toHaveLength(1)
    timed.timers[0]?.fn()
    expect(await pending).toEqual({
      error: `autonomy_turn_timeout: executor (codex) exceeded ${TRIAD_AUTONOMY_TURN_TIMEOUT_MS.executor}ms.`
    })
    expect(timed.closedSessions).toEqual([{ sid: 'sid-1', reason: 'user-close' }])

    const closed = makeRunnerHarness({ autoComplete: false })
    const pendingClose = runVer(closed, 'You are an independent verifier. Verify')
    await flushMicrotasks()
    closed.closeToSubs('sid-1')
    expect(await pendingClose).toEqual({
      error: 'autonomy_session_closed: verifier (claude) closed unexpectedly.'
    })

    const failed = makeRunnerHarness({
      completionOutcome: 'failure',
      completionFailureText: 'rate limit exceeded'
    })
    expect(await runPlan(failed)).toEqual({ error: 'rate limit exceeded' })
  })

  it('handles stuck deliver pause/timeout, closes sessions on non-accepted/throw, and disarms timer before reading output', async () => {
    const hungPause = makeRunnerHarness({
      autoComplete: false,
      hangDeliver: new Promise(() => undefined)
    })
    const pauseCtrl = makeHooks()
    const p1 = runPlan(hungPause, pauseCtrl.hooks)
    await flushMicrotasks()
    pauseCtrl.triggerPause()
    expect(await p1).toEqual({ error: 'user-paused' })
    expect(hungPause.closedSessions).toEqual([{ sid: 'sid-1', reason: 'user-close' }])

    const hungTimeout = makeRunnerHarness({
      autoComplete: false,
      hangDeliver: new Promise(() => undefined)
    })
    const p2 = runExec(hungTimeout, 'codex', 'Edit', 'wt-h')
    await flushMicrotasks()
    hungTimeout.timers[0]?.fn()
    expect(await p2).toEqual({
      error: `autonomy_turn_timeout: executor (codex) exceeded ${TRIAD_AUTONOMY_TURN_TIMEOUT_MS.executor}ms.`
    })
    expect(hungTimeout.closedSessions).toEqual([{ sid: 'sid-1', reason: 'user-close' }])

    const leakedNonAcc = makeRunnerHarness({
      deliverStatus: 'handed-to-terminal',
      createSessionOnDeliver: true,
      autoComplete: false
    })
    expect(await runExec(leakedNonAcc, 'dsh', 'Edit')).toEqual({
      error: 'autonomy_requires_structured_agent: dsh (terminal_only)'
    })
    expect(leakedNonAcc.closedSessions).toEqual([{ sid: 'sid-1', reason: 'user-close' }])

    const thrown = makeRunnerHarness({ throwInDeliver: 'transport dropped', autoComplete: false })
    expect(await runPlan(thrown)).toEqual({ error: 'transport dropped' })
    expect(thrown.closedSessions).toEqual([{ sid: 'sid-1', reason: 'user-close' }])

    let cancelledBeforeRead = false
    const disarmed = makeRunnerHarness({
      assistantText: JSON.stringify({ ok: true, error: '' }),
      onReadAssistant: () => {
        cancelledBeforeRead = disarmed.timers[0]?.cancelled === true
      }
    })
    expect(await runVer(disarmed)).toEqual({ ok: true })
    expect(cancelledBeforeRead).toBe(true)
    expect(disarmed.closedSessions).toEqual([])

    let releaseCreate: () => void = () => undefined
    const events: string[] = []
    const tracker = createWorktreeCloseTracker(5_000)
    const late = makeRunnerHarness({
      autoComplete: false,
      hangCreateSession: new Promise<void>((r) => void (releaseCreate = r)),
      trackPendingClose: tracker.trackPendingClose,
      onClose: (sid) => events.push(`closed:${sid}`)
    })
    const latePause = makeHooks()
    const pLate = runPlan(late, latePause.hooks)
    await flushMicrotasks()
    latePause.triggerPause()
    expect(await pLate).toEqual({ error: 'user-paused' })
    expect(late.signals[0]?.aborted).toBe(true)
    const td = tracker.waitForWorktreeIdle('shared-p1').then(() => events.push('wt-removed'))
    await flushMicrotasks()
    expect(events).toEqual([])
    releaseCreate()
    await td
    expect(events).toEqual(['closed:sid-1', 'wt-removed'])
    expect(late.closedSessions).toEqual([{ sid: 'sid-1', reason: 'user-close' }])

    const hungClose = makeRunnerHarness({
      autoComplete: false,
      hangClose: new Promise(() => undefined)
    })
    const hcHooks = makeHooks()
    const pHc = runPlan(hungClose, hcHooks.hooks)
    await flushMicrotasks()
    hcHooks.triggerPause()
    await flushMicrotasks()
    expect(hungClose.timers[1]?.ms).toBe(5_000)
    hungClose.timers[1]?.fn()
    expect(await pHc).toEqual({ error: 'user-paused' })
  })
})

describe('triad autonomy ephemeral group + real git bigMerge + post-merge verifier e2e', () => {
  it('closes provisionWorktree -> real git executeBigMerge -> real post-merge verifier -> teardown cleanup', async () => {
    const root = await mkdtemp(join(tmpdir(), 'triad-autonomy-e2e-'))
    const repoDir = join(root, 'repo')
    try {
      await mkdir(join(repoDir, '.triad'), { recursive: true })
      await runGit(repoDir, ['init', '-b', 'dev'])
      await runGit(repoDir, ['config', 'user.email', 'triad@example.com'])
      await runGit(repoDir, ['config', 'user.name', 'Triad E2E'])
      await writeFile(
        join(repoDir, '.triad', 'verify.json'),
        '{"commands":[{"program":"pnpm","args":["run","verify"]}]}',
        'utf8'
      )
      await writeFile(join(repoDir, 'README.md'), 'base\n', 'utf8')
      await runGit(repoDir, ['add', '.'])
      await runGit(repoDir, ['commit', '-m', 'init'])

      const groupStore = createTriadGroupStore(join(root, 'triad-groups.json'))
      const seedGroup = (
        id: string,
        projectId: string,
        templateId: string,
        extra: Partial<Parameters<typeof groupStore.saveGroup>[0]> = {}
      ) =>
        groupStore.saveGroup({
          version: 1,
          id,
          projectId,
          title: id,
          goal: `goal-${id}`,
          tier: 't1-duo',
          templateId,
          status: 'draft',
          runId: `run-${id}`,
          createdAt: 100,
          updatedAt: 100,
          ...extra
        })
      for (const [id, pid, tpl] of [
        ['user-group', 'repo-e2e', 't1-duo-flow'],
        ['cross-user', 'other-project', 't1-duo-flow'],
        ['other-eph', 'other-project', 'triad-autonomy']
      ] as const) {
        expect((await seedGroup(id, pid, tpl)).ok).toBe(true)
      }

      const wts = new Map<string, { projectId: string; path: string; branch: string }>()
      let wtSeq = 0
      const removeWt = async (id: string) => {
        const hit = wts.get(id)
        if (hit) {
          await runGit(repoDir, ['worktree', 'remove', '--force', hit.path])
          wts.delete(id)
        }
      }
      const ephemeral = createEphemeralAutonomyGroupOps({
        groupStore,
        createWorktree: async (pid, gid) => {
          const wtId = `wt-${(wtSeq += 1)}`
          const branch = `triad-auto-${gid}-${wtSeq}`
          const wtPath = join(root, wtId)
          await runGit(repoDir, ['worktree', 'add', '-b', branch, wtPath, 'dev'])
          wts.set(wtId, { projectId: pid, path: wtPath, branch })
          return { ok: true, value: { worktreeId: wtId, branch } }
        },
        removeWorktree: async (id) => (await removeWt(id), { ok: true })
      })

      for (const id of ['user-group', 'cross-user', 'other-eph']) {
        expect(await ephemeral.provisionWorktree('repo-e2e', id)).toEqual({
          ok: false,
          code: 'autonomy_group_id_collision',
          message: `Group "${id}" already exists.`
        })
      }

      const proposal: TriadAutonomyProposal = {
        id: 'g-auto-1',
        goal: 'Add feature module',
        allowedPaths: ['src/feature.ts'],
        estimatedFiles: 1,
        valueScore: 95
      }
      const prov = await ephemeral.provisionWorktree('repo-e2e', proposal.id, proposal)
      expect(prov.ok).toBe(true)
      const wtPath = prov.ok ? wts.get(prov.value.worktreeId)?.path : undefined
      expect(wtPath).toBeTruthy()
      if (!prov.ok || !wtPath) {
        return
      }
      await mkdir(join(wtPath, 'src'), { recursive: true })
      await writeFile(join(wtPath, 'src', 'feature.ts'), 'export const feature = 42\n', 'utf8')
      await runGit(wtPath, ['add', 'src/feature.ts'])
      await runGit(wtPath, ['commit', '-m', 'add feature'])

      const realGit = createTriadMergeGitOps()
      const mergeOrchestrator = createTriadGroupMergeOrchestrator({
        store: groupStore,
        git: realGit,
        isFolderProject: async () => false,
        resolveRepoPath: async () => repoDir,
        resolveWorktreePath: async (id) => wts.get(id)?.path ?? null,
        resolveIntegrationWorktree: async (pid, id) => {
          const hit = wts.get(id)
          return hit?.projectId === pid
            ? { worktreeId: id, worktreePath: hit.path, branch: hit.branch }
            : null
        },
        createIntegrationWorktree: async ({ projectId, name, baseBranch }) => {
          const wtId = `wt-int-${(wtSeq += 1)}`
          const intPath = join(root, wtId)
          await runGit(repoDir, ['worktree', 'add', '-b', name, intPath, baseBranch])
          wts.set(wtId, { projectId, path: intPath, branch: name })
          return { ok: true, value: { worktreeId: wtId, worktreePath: intPath, branch: name } }
        },
        removeIntegrationWorktree: async (id) => (await removeWt(id), { ok: true })
      })

      const verified: { program: string; args: readonly string[]; cwd: string }[] = []
      const host = createTriadAutonomyHostRuntime({
        getRateLimits: null,
        readInstalledAgents: async () => ['claude', 'dsh'],
        ...ephemeral,
        mergeOrchestrator,
        resolveTargetPath: async (pid, br) =>
          br === null
            ? repoDir
            : ([...wts.values()].find((w) => w.projectId === pid && w.branch === br)?.path ?? null),
        git: { ...realGit, detectConflictOperation },
        verifyPostMerge: createTriadPostMergeVerifier({
          runProcess: async (spec) => (
            verified.push({
              program: spec.program,
              args: [...(spec.args ?? [])],
              cwd: spec.cwd ?? ''
            }),
            { code: 0, signal: null, stdout: 'ok', stderr: '', timedOut: false, truncated: false }
          )
        })
      })
      const merged = await host.bigMerge('repo-e2e', [proposal.id])
      expect(merged.ok).toBe(true)
      if (!merged.ok) {
        return
      }
      expect(
        await host.runRefineryGate('repo-e2e', merged.value.integrationBranch, [proposal])
      ).toEqual({ ok: true })
      expect([verified.length, verified[0]?.program, verified[0]?.args]).toEqual([
        1,
        'pnpm',
        ['run', 'verify']
      ])
      expect(verified[0]?.cwd).toContain('wt-int-')

      expect(await ephemeral.teardownWorktree(prov.value.worktreeId, proposal.id)).toEqual({
        ok: true
      })
      const [rem, oth] = await Promise.all([
        groupStore.loadGroups('repo-e2e'),
        groupStore.loadGroups('other-project')
      ])
      expect([rem.ok, rem.groups.map((g) => g.id)]).toEqual([true, ['user-group']])
      expect([oth.ok, oth.groups.map((g) => g.id).toSorted()]).toEqual([
        true,
        ['cross-user', 'other-eph']
      ])

      let createdRace = 0
      let raceBusy = true
      const raceOps = createEphemeralAutonomyGroupOps({
        groupStore,
        createWorktree: async () => ({
          ok: true,
          value: { worktreeId: `r-${(createdRace += 1)}` }
        }),
        removeWorktree: async () =>
          raceBusy ? { ok: false, code: 'rm_busy', message: 'busy' } : { ok: true }
      })
      const [rA, rB] = await Promise.all([
        raceOps.provisionWorktree('repo-e2e', 'race-slug'),
        raceOps.provisionWorktree('other-project', 'race-slug')
      ])
      expect([rA.ok, rB.ok].filter(Boolean)).toHaveLength(1)
      expect(createdRace).toBe(1)
      expect([rA, rB]).toContainEqual({
        ok: false,
        code: 'autonomy_group_id_collision',
        message: 'Group "race-slug" already exists.'
      })
      expect(await raceOps.teardownWorktree('r-1', 'race-slug')).toMatchObject({ code: 'rm_busy' })
      expect((await groupStore.loadGroups()).groups.some((g) => g.id === 'race-slug')).toBe(true)
      expect(await raceOps.provisionWorktree('repo-e2e', 'race-slug')).toMatchObject({
        code: 'autonomy_group_id_collision'
      })
      raceBusy = false
      const raceOwner = rA.ok ? 'repo-e2e' : 'other-project'
      expect(await raceOps.cleanupStaleEphemeralGroups(raceOwner)).toEqual({ ok: true })
      expect((await groupStore.loadGroups()).groups.some((g) => g.id === 'race-slug')).toBe(false)
      expect((await raceOps.provisionWorktree('repo-e2e', 'race-slug')).ok).toBe(true)
      expect(await raceOps.teardownWorktree('r-2', 'race-slug')).toEqual({ ok: true })

      let rbBusy = true
      const rbSwept: string[] = []
      const rbOps = createEphemeralAutonomyGroupOps({
        groupStore: {
          ...groupStore,
          saveGroup: async () => ({ ok: false, code: 'save_err', message: 'disk full' })
        },
        createWorktree: async () => ({ ok: true, value: { worktreeId: 'rb-wt' } }),
        removeWorktree: async (id) =>
          rbBusy
            ? { ok: false, code: 'rm_busy', message: 'locked' }
            : (rbSwept.push(id), { ok: true })
      })
      expect(await rbOps.provisionWorktree('repo-e2e', 'rb-id')).toMatchObject({ code: 'save_err' })
      expect(await rbOps.provisionWorktree('repo-e2e', 'rb-id')).toMatchObject({
        code: 'autonomy_group_id_collision'
      })
      rbBusy = false
      expect(await rbOps.cleanupStaleEphemeralGroups('repo-e2e')).toEqual({ ok: true })
      expect(rbSwept).toEqual(['rb-wt'])

      let rmCount = 0
      let delCount = 0
      const retryOps = createEphemeralAutonomyGroupOps({
        groupStore: {
          ...groupStore,
          deleteGroup: async (id) =>
            (delCount += 1) === 1
              ? { ok: false, code: 'io_err', message: 'retry me' }
              : groupStore.deleteGroup(id)
        },
        createWorktree: async () => ({ ok: true, value: { worktreeId: 'retry-wt' } }),
        removeWorktree: async () =>
          (rmCount += 1) === 1
            ? { ok: true }
            : { ok: false, code: 'selector_not_found', message: 'gone' }
      })
      expect((await retryOps.provisionWorktree('repo-e2e', 'retry-id')).ok).toBe(true)
      expect(await retryOps.teardownWorktree('retry-wt', 'retry-id')).toMatchObject({
        code: 'io_err'
      })
      expect(await retryOps.teardownWorktree('retry-wt', 'retry-id')).toEqual({ ok: true })
      expect(rmCount).toBe(1)

      const swept: string[] = []
      const restarted = createEphemeralAutonomyGroupOps({
        groupStore,
        createWorktree: async () => ({ ok: true, value: { worktreeId: 'unused' } }),
        removeWorktree: async (id) => {
          swept.push(id)
          return id === 'wt-stale'
            ? { ok: false, code: 'selector_not_found', message: 'gone' }
            : { ok: false, code: 'autonomy_teardown_failed', message: 'selector_not_found' }
        }
      })
      const stOpt = (wt: string) => ({ status: 'completed' as const, pinnedWorktreeId: wt })
      expect(
        (await seedGroup('stale-eph', 'repo-e2e', 'triad-autonomy', stOpt('wt-stale'))).ok
      ).toBe(true)
      expect((await seedGroup('stale-msg', 'repo-e2e', 'triad-autonomy', stOpt('wt-msg'))).ok).toBe(
        true
      )
      expect(await restarted.provisionWorktree('repo-e2e', 'stale-eph')).toMatchObject({
        code: 'autonomy_group_id_collision'
      })
      const restartedHost = createTriadAutonomyHostRuntime({
        getRateLimits: async () => JSON.parse('{}'),
        readInstalledAgents: async () => ['claude'],
        ...restarted,
        mergeOrchestrator,
        resolveTargetPath: async () => repoDir,
        git: { ...realGit, detectConflictOperation }
      })
      expect(await restartedHost.preflightStart({ projectId: 'repo-e2e' })).toEqual({ ok: true })
      expect(swept).toEqual(['wt-stale', 'wt-msg'])
      const afterSweep = (await groupStore.loadGroups()).groups.map((g) => g.id)
      expect(afterSweep).not.toContain('stale-eph')
      expect(afterSweep).not.toContain('stale-msg')
      expect(afterSweep).toContain('other-eph')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
