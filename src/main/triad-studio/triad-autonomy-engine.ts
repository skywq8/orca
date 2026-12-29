import { errorMessage } from '../../shared/errors/error-message'
import * as contract from '../../shared/triad-studio/triad-autonomy-contract'
import * as rolePolicy from './triad-autonomy-role-policy'
import { normalizeErrorFingerprint } from './triad-tools-cli-adapter'
import { checkDisjointWriteScopes, createHostBuildSemaphore } from './triad-write-scope-preflight'

type AgentRole = rolePolicy.TriadAutonomyRole
type StopReason = rolePolicy.TriadAutonomyEngineStopReason
type PreparedGroup = { group: rolePolicy.TriadAutonomyProposal; worktreeId?: string }

const reworkMode = rolePolicy.selectReworkContinuationMode
const verifyPrompt = rolePolicy.buildDecoupledVerifierPrompt
const stopOf = contract.evaluateTriadAutonomyLoopStop
const critiqueOf = contract.evaluateTriadCritiqueGate
const tierOf = contract.recommendTriadOrchestrationTier

export function createTriadAutonomyEngine(deps: rolePolicy.TriadAutonomyEngineDeps) {
  const queue = deps.refinerySemaphore ?? createHostBuildSemaphore(1)
  const run = async (input: rolePolicy.TriadAutonomyRunInput) => {
    const fingerprints: string[] = []
    const state = {
      completedRounds: 0,
      consecutiveNoProgressRounds: 0,
      totalAgentCalls: 0,
      callsInLastHour: 0,
      errorFingerprints: fingerprints
    }
    const seeds: rolePolicy.TriadPitfallCandidate[] = []
    let tier: rolePolicy.TriadAutonomyRunResult['tier'] = null
    let branch: string | null = null
    let refineryPassed = false
    let planner = ''
    let executor = ''
    let verifier = ''
    let active: PreparedGroup[] = []
    const finalize = (reason: StopReason) =>
      rolePolicy.buildRunResult(state, seeds, tier, branch, refineryPassed, reason)
    const decoded = contract.decodeTriadAutonomyPolicy(input.policy ?? {})
    const projectId = input.projectId.trim()
    const goal = input.goal.trim()
    if (!decoded.ok || !projectId || !goal) {
      return finalize('invalid-input')
    }
    const policy = decoded.value
    const stopIf = (cond: boolean, reason: StopReason, message = ''): void => {
      if (cond) {
        throw new rolePolicy.LoopStop(reason, message)
      }
    }
    const reserve = (n: number): void => {
      const t = state.totalAgentCalls + n - 1
      const reason = stopOf({ ...state, totalAgentCalls: t, callsInLastHour: t }, policy)
      stopIf(Boolean(reason), reason ?? 'budget-limit', `Stopped before ${n} call(s).`)
      state.totalAgentCalls += n
      state.callsInLastHour += n
    }
    const route = async (key: 'planner' | 'executor', cur = '', ex = '', hetero = false) => {
      const out = await rolePolicy.routeRoleAgent(deps, { key, cur, ex, h: hetero })
      stopIf(out.exhausted, 'quota-exhausted', 'No quota-healthy role candidate.')
      return out.agent
    }
    type AskExtra = Partial<rolePolicy.TriadAgentRequest>
    const ask = (role: AgentRole, agent: string, prompt: string, extra: AskExtra = {}) =>
      deps.runAgent({
        agent,
        prompt,
        launchEnvelope: rolePolicy.roleEnvelope(role, agent),
        ...extra
      })
    const down = deps.teardownWorktree
    const cleanup = (items: PreparedGroup[]) =>
      Promise.all(items.map((i) => (i.worktreeId ? down?.(i.group.id, i.worktreeId) : undefined)))
    const assertGate = (ok: boolean, message: string): void =>
      stopIf(!ok, 'tool-gate-failed', message)
    const failOn = (error?: string): void => {
      if (error) {
        throw new Error(error)
      }
    }
    const acquire = async () => {
      const resolved =
        policy.mode === 'brainstorm'
          ? await rolePolicy.resolveBrainstormAgents(deps)
          : { agents: [await route('planner', planner)], exhausted: false }
      stopIf(resolved.exhausted, 'quota-exhausted', 'No quota-healthy brainstorm agent.')
      const agents = resolved.agents
      const prompt = `[${policy.mode}] ${goal}`
      reserve(agents.length)
      const replies = await Promise.all(agents.map((agent) => ask('planner', agent, prompt)))
      failOn(replies.find((r) => r.error)?.error)
      planner = agents[0] ?? ''
      return {
        evidence: replies.flatMap((r) => r.evidence ?? []),
        proposals: replies.flatMap((r) => r.proposals ?? [])
      }
    }
    const execAsk = (i: PreparedGroup) =>
      ask('executor', executor, i.group.goal, { worktreeId: i.worktreeId })
    for (;;) {
      const brake = stopOf(state, policy)
      if (brake) {
        return finalize(brake)
      }
      try {
        const got = await acquire()
        const valued = got.proposals.filter(rolePolicy.isValuableProposal)
        stopIf(valued.length === 0, 'value-gate-empty', 'No valued proposals.')
        const scores = valued.map((p) => `${p.id}:${p.valueScore}`).join(',')
        const brief = `${scores} | ${got.evidence.join(' ')}`
        const critic = await route('planner', planner, planner, policy.preferHeterogeneousVerifier)
        reserve(1)
        const cReply = await ask('red-team', critic, `[red-team] ${goal}\n${brief}`)
        failOn(cReply.error)
        const gate = critiqueOf(cReply.critiques ?? [], policy.limits.maxCritiqueItems)
        stopIf(gate.decision === 'escalate-p0', 'p0-disagreement', 'P0 escalation.')
        let chosen = valued
        if (gate.decision === 'revise') {
          planner = await route('planner', planner)
          const text = gate.items.map((i) => `${i.severity}:${i.summary}`).join('; ')
          reserve(1)
          const rReply = await ask('planner', planner, `[revise:${reworkMode()}] ${goal}\n${text}`)
          failOn(rReply.error)
          chosen = (rReply.proposals ?? []).filter(rolePolicy.isValuableProposal)
          stopIf(chosen.length === 0, 'value-gate-empty', 'Empty revision.')
        }
        const files = chosen.reduce((n, p) => n + Math.trunc(p.estimatedFiles), 0)
        tier = tierOf({ estimatedFiles: files, parallelIndependentGroups: chosen.length })
        const groups = chosen.map((g) => ({ id: g.id, allowedPaths: g.allowedPaths }))
        const scope = checkDisjointWriteScopes({ groups })
        const detail = scope.conflicts[0]?.message ?? scope.lockfileWarnings[0] ?? 'Scope conflict.'
        assertGate(scope.ok, detail)
        executor = await route('executor', executor)
        const isolated = tier !== 't0-solo'
        const prep: PreparedGroup[] = chosen.map((group) => ({ group }))
        active = prep
        if (isolated && !deps.provisionWorktree) {
          assertGate(false, 'provisionWorktree is required for isolated tiers.')
        }
        if (isolated && deps.provisionWorktree) {
          for (const item of prep) {
            const p = await deps.provisionWorktree(item.group)
            if (!p.ok) {
              throw new Error(`${p.code}: ${p.message}`)
            }
            item.worktreeId = p.value.worktreeId
          }
        }
        const limit = policy.limits.maxParallelGroups
        const replies: rolePolicy.TriadAgentReply[] = []
        for (let i = 0; i < prep.length; i += limit) {
          const batch = prep.slice(i, i + limit)
          reserve(batch.length)
          const got = await Promise.all(batch.map((item) => execAsk(item)))
          const failed = got.find((r) => r.ok === false || r.error)
          if (failed) {
            throw new Error(failed.error ?? 'Executor failed.')
          }
          replies.push(...got)
        }
        const diffs = replies.map((r) => r.diffStat?.trim() || 'no diff').join(' | ')
        const summary = chosen.map((p) => `${p.id} ${p.goal} ${p.allowedPaths.join(',')}`).join(';')
        const reportPath = `.claude/results/${projectId}-verify.json`
        verifier = await route('planner', verifier, executor, policy.preferHeterogeneousVerifier)
        const prompt = verifyPrompt(summary, diffs, reportPath, 'executed')
        reserve(1)
        const vReply = await ask('verifier', verifier, prompt)
        if (vReply.ok !== true || vReply.error) {
          throw new Error(vReply.error ?? 'Verifier rejected.')
        }
        if (isolated) {
          const ids = chosen.map((g) => g.id)
          const merged = deps.bigMerge ? await deps.bigMerge(projectId, ids) : null
          const err = merged?.ok === false ? `${merged.code}:${merged.message}` : 'merge failed'
          branch = merged?.ok ? merged.value.integrationBranch : branch
          await cleanup(prep)
          active = []
          assertGate(merged?.ok === true, err)
        }
        const refinery = await queue
          .run(() => deps.runRefineryGate(projectId, branch, chosen))
          .catch((e: unknown) => ({ ok: false, detail: `Refinery threw: ${errorMessage(e)}` }))
        assertGate(refinery.ok, refinery.detail ?? 'Refinery failed.')
        refineryPassed = true
        state.consecutiveNoProgressRounds = 0
        state.completedRounds += 1
        return finalize(stopOf(state, policy) ?? 'completed')
      } catch (error) {
        await cleanup(active)
        active = []
        if (error instanceof rolePolicy.LoopStop) {
          return finalize(error.reason)
        }
        const message = errorMessage(error).trim() || 'Autonomy round failed.'
        const fingerprint = normalizeErrorFingerprint(message) || 'unknown-error'
        state.errorFingerprints.push(fingerprint)
        state.consecutiveNoProgressRounds += 1
        state.completedRounds += 1
        seeds.push({ fingerprint, summary: message, evidence: `round ${state.completedRounds}` })
      }
    }
  }
  return { run }
}
