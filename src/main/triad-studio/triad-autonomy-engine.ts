import { errorMessage } from '../../shared/errors/error-message'
import * as contract from '../../shared/triad-studio/triad-autonomy-contract'
import * as rp from './triad-autonomy-role-policy'
import { normalizeErrorFingerprint } from './triad-tools-cli-adapter'
import { checkDisjointWriteScopes, createHostBuildSemaphore } from './triad-write-scope-preflight'

type StopReason = rp.TriadAutonomyEngineStopReason

const stopOf = contract.evaluateTriadAutonomyLoopStop
const critiqueOf = contract.evaluateTriadCritiqueGate
const tierOf = contract.recommendTriadOrchestrationTier

const pushSeed = (seeds: rp.TriadPitfallCandidate[], summary: string, round: number) => {
  const fingerprint = normalizeErrorFingerprint(summary) || 'unknown-error'
  seeds.push({ fingerprint, summary, evidence: `round ${round}` })
  return fingerprint
}

export function createTriadAutonomyEngine(deps: rp.TriadAutonomyEngineDeps) {
  const queue = deps.refinerySemaphore ?? createHostBuildSemaphore(1)
  const run = async (input: rp.TriadAutonomyRunInput) => {
    const errorFingerprints: string[] = []
    const state = {
      completedRounds: 0,
      consecutiveNoProgressRounds: 0,
      totalAgentCalls: 0,
      callsInLastHour: 0,
      errorFingerprints,
      userPaused: false
    }
    const seeds: rp.TriadPitfallCandidate[] = []
    let tier: rp.TriadAutonomyRunResult['tier'] = null
    let branch: string | null = null
    let refineryPassed = false
    let planner = ''
    let executor = ''
    let verifier = ''
    let active: rp.TriadPreparedGroup[] = []
    const finalize = (r: StopReason) =>
      rp.buildRunResult(state, seeds, tier, branch, refineryPassed, r)
    const decoded = contract.decodeTriadAutonomyPolicy(input.policy ?? {})
    const projectId = input.projectId.trim()
    const goal = input.goal.trim()
    if (!decoded.ok || !projectId || !goal) {
      return finalize('invalid-input')
    }
    const policy = decoded.value
    const stopIf = (cond: boolean, reason: StopReason, msg = ''): void => {
      if (cond) {
        throw new rp.LoopStop(reason, msg)
      }
    }
    const checkPause = (): void => {
      if (deps.isPauseRequested?.()) {
        state.userPaused = true
        throw new rp.LoopStop('user-paused', 'User paused.')
      }
    }
    const reserve = (n: number): void => {
      checkPause()
      const t = state.totalAgentCalls + n - 1
      const reason = stopOf({ ...state, totalAgentCalls: t, callsInLastHour: t }, policy)
      stopIf(Boolean(reason), reason ?? 'budget-limit', `Stopped before ${n} call(s).`)
      state.totalAgentCalls += n
      state.callsInLastHour += n
    }
    const route = async (key: 'planner' | 'executor', cur = '', ex = '', hetero = false) => {
      checkPause()
      const out = await rp.routeRoleAgent(deps, { key, cur, ex, h: hetero })
      stopIf(out.exhausted, 'quota-exhausted', 'No quota-healthy role candidate.')
      return out.agent
    }
    const ask = (role: rp.TriadAutonomyRole, agent: string, prompt: string, worktreeId?: string) =>
      deps.runAgent({
        agent,
        prompt,
        launchEnvelope: rp.roleEnvelope(role, agent),
        ...(worktreeId ? { worktreeId } : {})
      })
    const assertGate = (ok: boolean, msg: string): void => stopIf(!ok, 'tool-gate-failed', msg)
    const failOn = (error?: string): void => {
      if (error === 'user-paused' || deps.isPauseRequested?.()) {
        state.userPaused = true
        throw new rp.LoopStop('user-paused', 'User paused.')
      }
      if (error) {
        throw new Error(error)
      }
    }
    for (;;) {
      state.userPaused = Boolean(deps.isPauseRequested?.())
      const brake = stopOf(state, policy)
      if (brake) {
        return finalize(brake)
      }
      try {
        const res =
          policy.mode === 'brainstorm'
            ? await rp.resolveBrainstormAgents(deps)
            : { agents: [await route('planner', planner)], exhausted: false }
        stopIf(res.exhausted, 'quota-exhausted', 'No quota-healthy brainstorm agent.')
        reserve(res.agents.length)
        const prompt = `[${policy.mode}] ${goal}`
        const pReplies = await Promise.all(res.agents.map((a) => ask('planner', a, prompt)))
        failOn(pReplies.find((r) => r.error)?.error)
        planner = res.agents[0] ?? ''
        const valued = pReplies.flatMap((r) => r.proposals ?? []).filter(rp.isValuableProposal)
        stopIf(valued.length === 0, 'value-gate-empty', 'No valued proposals.')
        const ev = pReplies.flatMap((r) => r.evidence ?? []).join(' ')
        const scores = valued.map((p) => `${p.id}:${p.valueScore}`).join(',')
        const critic = await route('planner', planner, planner, policy.preferHeterogeneousVerifier)
        reserve(1)
        const cReply = await ask('red-team', critic, `[red-team] ${goal}\n${scores} | ${ev}`)
        failOn(cReply.error)
        const gate = critiqueOf(cReply.critiques ?? [], policy.limits.maxCritiqueItems)
        stopIf(gate.decision === 'escalate-p0', 'p0-disagreement', 'P0 escalation.')
        let chosen = valued
        if (gate.decision === 'revise') {
          planner = await route('planner', planner)
          const txt = gate.items.map((i) => `${i.severity}:${i.summary}`).join('; ')
          reserve(1)
          const mode = rp.selectReworkContinuationMode()
          const rReply = await ask('planner', planner, `[revise:${mode}] ${goal}\n${txt}`)
          failOn(rReply.error)
          chosen = (rReply.proposals ?? []).filter(rp.isValuableProposal)
          stopIf(chosen.length === 0, 'value-gate-empty', 'Empty revision.')
        }
        const files = chosen.reduce((n, p) => n + Math.trunc(p.estimatedFiles), 0)
        tier = tierOf({ estimatedFiles: files, parallelIndependentGroups: chosen.length })
        const groups = chosen.map((g) => ({ id: g.id, allowedPaths: g.allowedPaths }))
        const scope = checkDisjointWriteScopes({ groups })
        const scMsg = scope.conflicts[0]?.message ?? scope.lockfileWarnings[0] ?? 'Scope conflict.'
        assertGate(scope.ok, scMsg)
        executor = await route('executor', executor)
        const isolated = tier !== 't0-solo'
        const prep: rp.TriadPreparedGroup[] = chosen.map((group) => ({ group }))
        active = prep
        checkPause()
        if (isolated) {
          await rp.provisionAutonomyGroups(deps.provisionWorktree, prep, checkPause)
        }
        const replies: rp.TriadAgentReply[] = []
        const lim = policy.limits.maxParallelGroups
        for (let i = 0; i < prep.length; i += lim) {
          const batch = prep.slice(i, i + lim)
          reserve(batch.length)
          const got = await Promise.all(
            batch.map((x) => ask('executor', executor, x.group.goal, x.worktreeId))
          )
          failOn(got.find((r) => r.error)?.error)
          if (got.some((r) => r.ok === false)) {
            throw new Error('Executor failed.')
          }
          replies.push(...got)
        }
        const diffs = replies.map((r) => r.diffStat?.trim() || 'no diff').join(' | ')
        const sum = chosen.map((p) => `${p.id} ${p.goal} ${p.allowedPaths.join(',')}`).join(';')
        verifier = await route('planner', verifier, executor, policy.preferHeterogeneousVerifier)
        reserve(1)
        const vp = rp.buildDecoupledVerifierPrompt(
          sum,
          diffs,
          `.claude/results/${projectId}-verify.json`,
          'executed'
        )
        const vReply = await ask('verifier', verifier, vp)
        failOn(vReply.error)
        if (vReply.ok !== true) {
          throw new Error('Verifier rejected.')
        }
        checkPause()
        if (isolated) {
          const ids = chosen.map((g) => g.id)
          const merged = deps.bigMerge ? await deps.bigMerge(projectId, ids) : null
          const err = merged?.ok === false ? `${merged.code}:${merged.message}` : 'merge failed'
          branch = merged?.ok ? merged.value.integrationBranch : branch
          const cleanErr = await rp.runAutonomyCleanup(deps.teardownWorktree, prep)
          active = []
          assertGate(merged?.ok === true, err)
          assertGate(cleanErr === null, `Teardown failed: ${cleanErr}`)
        }
        checkPause()
        const refinery = await queue
          .run(() => deps.runRefineryGate(projectId, branch, chosen))
          .catch((e: unknown) => ({ ok: false, detail: `Refinery threw: ${errorMessage(e)}` }))
        assertGate(refinery.ok, refinery.detail ?? 'Refinery failed.')
        refineryPassed = true
        state.consecutiveNoProgressRounds = 0
        state.completedRounds += 1
        state.userPaused = Boolean(deps.isPauseRequested?.())
        return finalize(stopOf(state, policy) ?? 'completed')
      } catch (error) {
        const cleanErr = await rp.runAutonomyCleanup(deps.teardownWorktree, active)
        active = []
        if (cleanErr !== null) {
          pushSeed(seeds, `Teardown failed: ${cleanErr}`, state.completedRounds + 1)
        }
        const raw = errorMessage(error).trim() || 'Autonomy round failed.'
        if (raw === 'user-paused' || deps.isPauseRequested?.()) {
          state.userPaused = true
          return finalize('user-paused')
        }
        if (error instanceof rp.LoopStop) {
          const stop =
            error.reason !== 'user-paused' && cleanErr ? 'tool-gate-failed' : error.reason
          return finalize(stop)
        }
        state.consecutiveNoProgressRounds += 1
        state.completedRounds += 1
        const msg = cleanErr ? `${raw}; teardown: ${cleanErr}` : raw
        state.errorFingerprints.push(pushSeed(seeds, msg, state.completedRounds))
      }
    }
  }
  return { run }
}
