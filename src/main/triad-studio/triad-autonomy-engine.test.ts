import { describe, expect, it } from 'vitest'
import type {
  ProviderRateLimits,
  RateLimitRuntimeTarget,
  RateLimitState
} from '../../shared/agent-usage/rate-limits/rate-limit-types'
import type { TriadAutonomyCritiqueItem } from '../../shared/triad-studio/triad-autonomy-contract'
import { createTriadAutonomyEngine } from './triad-autonomy-engine'
import {
  buildPitfallCandidateProposal,
  resolveBrainstormAgents,
  resolveTriadRoleSandbox,
  routeRoleAgent,
  type TriadAgentReply,
  type TriadAgentRequest,
  type TriadAutonomyEngineDeps,
  type TriadAutonomyProposal
} from './triad-autonomy-role-policy'
import { createHostBuildSemaphore } from './triad-write-scope-preflight'

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let release: () => void = () => undefined
  const promise = new Promise<void>((resolve) => {
    release = () => resolve()
  })
  return { promise, resolve: release }
}

const hostTarget: RateLimitRuntimeTarget = { runtime: 'host', wslDistro: null }

function providerReading(
  provider: ProviderRateLimits['provider'],
  healthy: boolean
): ProviderRateLimits {
  const usedPercent = healthy ? 10 : 95
  return {
    provider,
    session: { usedPercent, windowMinutes: 300, resetsAt: null, resetDescription: null },
    weekly: { usedPercent, windowMinutes: 10080, resetsAt: null, resetDescription: null },
    updatedAt: 1,
    error: healthy ? null : 'quota error',
    status: healthy ? 'ok' : 'error'
  }
}

function rateLimitsWith(healthy: readonly string[]): RateLimitState {
  const has = (name: string): boolean => healthy.includes(name)
  return {
    claude: providerReading('claude', has('claude')),
    codex: providerReading('codex', has('codex')),
    gemini: providerReading('gemini', has('gemini')),
    opencodeGo: providerReading('opencode-go', has('opencode-go')),
    kimi: providerReading('kimi', has('kimi')),
    minimax: providerReading('minimax', has('minimax')),
    grok: providerReading('grok', has('grok')),
    antigravity: providerReading('antigravity', has('antigravity')),
    cursor: providerReading('cursor', has('cursor')),
    copilot: providerReading('copilot', has('copilot')),
    zcode: providerReading('zcode', has('zcode')),
    muse: providerReading('muse', has('muse')),
    deepseek: providerReading('deepseek', has('deepseek')),
    mistralVibe: providerReading('mistral-vibe', has('mistral-vibe')),
    minimaxCookieConfigured: false,
    minimaxApiKeyConfigured: false,
    opencodeGoApiKeyConfigured: false,
    grokAuthConfigured: false,
    cursorAuthConfigured: false,
    copilotAuthConfigured: false,
    claudeTarget: hostTarget,
    codexTarget: hostTarget,
    inactiveClaudeAccounts: [],
    inactiveCodexAccounts: []
  }
}

function proposal(overrides: Partial<TriadAutonomyProposal> = {}): TriadAutonomyProposal {
  return {
    id: 'g1',
    goal: 'Ship feature',
    allowedPaths: ['src/main/triad-studio/feature.ts'],
    estimatedFiles: 1,
    valueScore: 80,
    ...overrides
  }
}

const withA = (a: readonly string[]) => ({
  detectAgents: () => [...a],
  getRateLimits: () => rateLimitsWith(a)
})

function engineDeps(overrides: Partial<TriadAutonomyEngineDeps> = {}): TriadAutonomyEngineDeps {
  return {
    runAgent: async () => ({ ok: true }),
    runRefineryGate: async () => ({ ok: true }),
    detectAgents: () => ['claude', 'dsh'],
    getRateLimits: () => rateLimitsWith(['claude', 'deepseek']),
    trySameProviderSwitch: () => ({ switched: false }),
    ...overrides
  }
}

function simpleAgent(
  requests: TriadAgentRequest[],
  diffStat = 'M feature',
  proposals = [proposal()]
): (request: TriadAgentRequest) => Promise<TriadAgentReply> {
  return async (request) => {
    requests.push(request)
    if (request.prompt.startsWith('[evidence]')) {
      return { proposals }
    }
    if (request.prompt.startsWith('[red-team]')) {
      return { critiques: [] }
    }
    if (request.prompt === 'Ship feature') {
      return { ok: true, diffStat }
    }
    return { ok: true }
  }
}

describe('triad autonomy role policy', () => {
  it('keeps planner roles read-only plan and executor workspace-write', () => {
    for (const role of ['planner', 'red-team', 'verifier'] as const) {
      expect(resolveTriadRoleSandbox(role)).toEqual({
        role,
        mode: 'read-only-plan',
        permissionMode: 'ask',
        interactionMode: 'plan'
      })
    }
    expect(resolveTriadRoleSandbox('executor')).toEqual({
      role: 'executor',
      mode: 'workspace-write',
      permissionMode: 'accept-edits',
      interactionMode: 'default'
    })
  })

  it('builds at most three deduped pitfall candidate cards without editing AGENTS.md', () => {
    const result = buildPitfallCandidateProposal([
      { fingerprint: 'same', summary: '  Fix   flaky ', evidence: ' round 1\n' },
      { fingerprint: 'SAME', summary: 'duplicate', evidence: 'round 2' },
      { fingerprint: 'two', summary: '', evidence: 'only evidence' },
      { fingerprint: 'three', summary: 'Third', evidence: '' },
      { fingerprint: 'four', summary: 'Fourth', evidence: 'e4' },
      { fingerprint: '', summary: '', evidence: '' }
    ])
    expect(result.modifiesAgentsMd).toBe(false)
    expect(result.candidates.map((item) => item.summary)).toEqual(['Fix flaky', 'two', 'Third'])
    expect(result.lines).toEqual([
      '- [pitfall-candidate] Fix flaky | round 1',
      '- [pitfall-candidate] two | only evidence',
      '- [pitfall-candidate] Third | three'
    ])
  })
})

describe('triad autonomy engine', () => {
  it('chains evidence brainstorm revision verifier and refinery with strict sandboxes', async () => {
    const requests: TriadAgentRequest[] = []
    const plannerCalls: TriadAgentRequest[] = []
    const plannerGates = [deferred(), deferred()]
    const bothPlanners = deferred()
    let provisionCalls = 0
    let mergeCalls = 0
    let refineryArgs: { projectId: string; branch: string | null; ids: string[] } | undefined
    const deps = engineDeps({
      brainstormAgents: ['claude', 'codex'],
      detectAgents: () => ['claude', 'codex', 'dsh'],
      getRateLimits: () => rateLimitsWith(['claude', 'codex', 'deepseek']),
      provisionWorktree: async () => ({
        ok: true,
        value: { worktreeId: `w${(provisionCalls += 1)}` }
      }),
      bigMerge: async () => ({
        ok: true,
        value: { integrationBranch: `triad/integration-${(mergeCalls += 1)}` }
      }),
      runRefineryGate: async (projectId, branch, groups) => (
        (refineryArgs = { projectId, branch, ids: groups.map((item) => item.id) }),
        { ok: true }
      ),
      runAgent: async (request) => {
        requests.push(request)
        if (request.prompt.startsWith('[brainstorm]')) {
          const index = plannerCalls.length
          plannerCalls.push(request)
          if (plannerCalls.length === 2) {
            bothPlanners.resolve()
          }
          const gate = plannerGates[index]
          if (gate) {
            await gate.promise
          }
          return index === 0
            ? { evidence: ['ev-1'], generatorThought: 'PLANNER-COT-1' }
            : {
                evidence: ['ev-2'],
                proposals: [proposal()],
                generatorThought: 'PLANNER-COT-2'
              }
        }
        if (request.prompt.startsWith('[red-team]')) {
          const critique: TriadAutonomyCritiqueItem = {
            severity: 'P1',
            summary: 'tighten scope',
            evidence: 'crit-1'
          }
          return { critiques: [critique], generatorThought: 'RED-COT' }
        }
        if (request.prompt.startsWith('[revise:')) {
          return {
            proposals: [proposal({ id: 'g2', goal: 'Ship revised feature' })],
            generatorThought: 'REVISE-COT'
          }
        }
        if (request.prompt === 'Ship revised feature') {
          return {
            ok: true,
            diffStat: 'M src/main/triad-studio/feature.ts',
            generatorThought: 'EXECUTOR-SECRET-COT'
          }
        }
        return { ok: true }
      }
    })
    const runPromise = createTriadAutonomyEngine(deps).run({
      projectId: 'proj-main',
      goal: 'Build Phase 15B',
      policy: { mode: 'brainstorm' }
    })
    await bothPlanners.promise
    expect(plannerCalls).toHaveLength(2)
    expect(plannerCalls.map((item) => item.agent)).toEqual(['claude', 'codex'])
    plannerGates[0]?.resolve()
    plannerGates[1]?.resolve()
    const result = await runPromise
    const criticRequest = requests.find((item) => item.prompt.startsWith('[red-team]'))
    const reviseRequest = requests.find((item) => item.prompt.startsWith('[revise:'))
    const executorRequest = requests.find((item) => item.prompt === 'Ship revised feature')
    const verifierRequest = requests.find((item) =>
      item.prompt.startsWith('You are an independent verifier.')
    )
    expect(criticRequest?.agent).toBe('codex')
    expect(criticRequest?.prompt).toContain('ev-1')
    expect(criticRequest?.prompt).toContain('ev-2')
    expect(reviseRequest?.prompt).toContain('[revise:focused]')
    expect(reviseRequest?.prompt).toContain('tighten scope')
    expect(executorRequest?.agent).toBe('dsh')
    expect(executorRequest?.worktreeId).toBeUndefined()
    expect(verifierRequest?.agent).toBe('claude')
    expect(verifierRequest?.prompt).toContain(
      'Contract summary:\ng2 Ship revised feature src/main/triad-studio/feature.ts'
    )
    expect(verifierRequest?.prompt).toContain('Diff stat:\nM src/main/triad-studio/feature.ts')
    expect(verifierRequest?.prompt).toContain(
      'path: .claude/results/proj-main-verify.json\nstatus: executed'
    )
    for (const secret of [
      'EXECUTOR-SECRET-COT',
      'PLANNER-COT-1',
      'PLANNER-COT-2',
      'RED-COT',
      'REVISE-COT'
    ]) {
      expect(verifierRequest?.prompt).not.toContain(secret)
    }
    const planRequests = requests.filter(
      (item) => item.launchEnvelope.chatOptions?.interactionMode === 'plan'
    )
    const execRequests = requests.filter(
      (item) => item.launchEnvelope.chatOptions?.interactionMode === 'default'
    )
    expect(planRequests).toHaveLength(5)
    expect(
      planRequests.every((item) => item.launchEnvelope.chatOptions?.permissionMode === 'ask')
    ).toBe(true)
    expect([execRequests.length, execRequests[0]?.agent, provisionCalls, mergeCalls]).toEqual([
      1,
      'dsh',
      0,
      0
    ])
    expect(refineryArgs).toEqual({ projectId: 'proj-main', branch: null, ids: ['g2'] })
    expect(result).toMatchObject({
      status: 'completed',
      ok: true,
      stopReason: 'completed',
      tier: 't0-solo',
      integrationBranch: null,
      refineryPassed: true,
      pushed: false,
      stoppedAtIntegrationBranch: true,
      completedRounds: 1,
      totalAgentCalls: 6,
      errorFingerprints: [],
      pitfallCandidates: []
    })
  })

  it('stops cleanly on empty value proposals in continuous mode', async () => {
    let executorCalls = 0
    let refineryCalls = 0
    const deps = engineDeps({
      ...withA(['claude']),
      runAgent: async (r) =>
        r.prompt.startsWith('[evidence]')
          ? { proposals: [proposal({ valueScore: 10 })] }
          : { ok: Boolean((executorCalls += 1)) },
      runRefineryGate: async () => ({ ok: Boolean((refineryCalls += 1)) })
    })
    const result = await createTriadAutonomyEngine(deps).run({
      projectId: 'p-empty',
      goal: 'No value',
      policy: { limits: { maxTotalRounds: null } }
    })
    expect([executorCalls, refineryCalls]).toEqual([0, 0])
    expect(result).toMatchObject({
      status: 'stopped',
      ok: true,
      stopReason: 'value-gate-empty',
      totalAgentCalls: 1,
      tier: null
    })
  })

  it('uses layer 1 switch after quota health probe and skips account fallback', async () => {
    const events: string[] = []
    const requests: TriadAgentRequest[] = []
    const fallbackCalls: string[] = []
    const rec = (k: string) => () => (fallbackCalls.push(k), { switched: false as const })
    const deps = engineDeps({
      detectAgents: () => ['claude', 'codex', 'dsh'],
      getRateLimits: () => (events.push('quota-probe'), rateLimitsWith(['codex', 'deepseek'])),
      trySameProviderSwitch: (tier, agent) => (
        events.push('layer1'),
        tier === 'planner' && agent === 'claude'
          ? { switched: true, agent: 'codex' }
          : { switched: false }
      ),
      switchAccountAfterLimit: rec('account'),
      switchAntigravityAfterLimit: rec('antigravity'),
      runAgent: simpleAgent(requests)
    })
    const result = await createTriadAutonomyEngine(deps).run({
      projectId: 'p-switch',
      goal: 'Switch',
      policy: { mode: 'evidence' }
    })
    expect(requests.find((item) => item.prompt.startsWith('[evidence]'))?.agent).toBe('codex')
    expect(events[0]).toBe('quota-probe')
    expect(events.indexOf('layer1')).toBeGreaterThan(events.indexOf('quota-probe'))
    expect([fallbackCalls, result.status]).toEqual([[], 'completed'])
  })

  it('keeps healthy accounts without invoking layer 1 switching', async () => {
    const switches: string[] = []
    const deps = engineDeps({
      detectAgents: () => ['claude', 'codex', 'dsh'],
      getRateLimits: () => rateLimitsWith(['claude', 'codex', 'deepseek']),
      trySameProviderSwitch: (t, a) => (
        switches.push(`${t}:${a}`),
        { switched: true, agent: 'codex' }
      )
    })
    expect(await routeRoleAgent(deps, { key: 'planner', cur: 'claude', ex: '', h: false })).toEqual(
      { agent: 'claude', exhausted: false }
    )
    expect(switches).toEqual([])
  })

  it('falls back to layer 2 when layer 1 returns unusable agents', async () => {
    const cases: [string | null, string, boolean, string][] = [
      ['ghost', '', false, 'codex'],
      ['codex', 'codex', true, 'deepseek'],
      [null, '', false, 'codex']
    ]
    for (const [next, ex, h, expected] of cases) {
      const switches: string[] = []
      const deps = engineDeps({
        detectAgents: () => ['claude', 'codex', 'deepseek'],
        getRateLimits: () => rateLimitsWith(['codex', 'deepseek']),
        trySameProviderSwitch: (t, a) => (
          switches.push(`${t}:${a}`),
          next === null ? { switched: false } : { switched: true, agent: next }
        )
      })
      expect(await routeRoleAgent(deps, { key: 'planner', cur: 'claude', ex, h })).toEqual({
        agent: expected,
        exhausted: false
      })
      expect(switches).toEqual(['planner:claude'])
    }
  })

  it('resolves brainstorm agents with filtering dedupe and quota switches', async () => {
    const switchCalls: string[] = []
    const deps = engineDeps({
      brainstormAgents: ['  Claude  ', 'CLAUDE', '   ', 'codex', 'ghost', 'deepseek'],
      detectAgents: () => [' claude ', 'codex', 'deepseek', ''],
      getRateLimits: () => rateLimitsWith(['claude', 'deepseek']),
      trySameProviderSwitch: (t, a) => (
        switchCalls.push(`${t}:${a}`),
        a === 'codex' ? { switched: true, agent: 'deepseek' } : { switched: false }
      )
    })
    expect(await resolveBrainstormAgents(deps)).toEqual({
      agents: ['claude', 'deepseek'],
      exhausted: false
    })
    expect(switchCalls).toEqual(['planner:codex'])
    let calls = 0
    const emptyDeps = engineDeps({
      brainstormAgents: ['  ', 'ghost', 'claude'],
      detectAgents: () => [' claude '],
      getRateLimits: () => rateLimitsWith([]),
      trySameProviderSwitch: (t, a) => (switchCalls.push(`${t}:${a}`), { switched: false }),
      runAgent: async () => ({ proposals: ((calls += 1), [proposal()]) })
    })
    const result = await createTriadAutonomyEngine(emptyDeps).run({
      projectId: 'p-brainstorm-empty',
      goal: 'Empty brainstorm',
      policy: { mode: 'brainstorm', limits: { maxTotalRounds: null } }
    })
    expect([calls, switchCalls]).toEqual([0, ['planner:codex', 'planner:claude']])
    expect(result).toMatchObject({
      status: 'stopped',
      ok: false,
      stopReason: 'quota-exhausted',
      totalAgentCalls: 0
    })
  })

  it('batches parallel groups to maxParallelGroups without dropping proposals', async () => {
    const proposals = [1, 2, 3, 4].map((index) =>
      proposal({ id: `g${index}`, goal: `Task ${index}`, allowedPaths: [`src/t${index}.ts`] })
    )
    const gates = [1, 2, 3, 4].map(() => deferred())
    const two = deferred()
    const started: string[] = []
    let activeExec = 0
    let maxExec = 0
    const tornDown: string[] = []
    const mergeCalls: string[] = []
    const refineryCalls: string[] = []
    const deps = engineDeps({
      ...withA(['claude', 'deepseek']),
      provisionWorktree: async (group) => ({ ok: true, value: { worktreeId: `w-${group.id}` } }),
      teardownWorktree: async (groupId, worktreeId) => {
        tornDown.push(`${groupId}:${worktreeId}`)
        return { ok: true }
      },
      bigMerge: async (projectId, groupIds) => {
        mergeCalls.push(`${projectId}:${groupIds.join(',')}`)
        return { ok: true, value: { integrationBranch: 'triad/int-batch' } }
      },
      runRefineryGate: async (projectId, branch, groups) => {
        refineryCalls.push(`${projectId}:${branch}:${groups.map((item) => item.id).join(',')}`)
        return { ok: true }
      },
      runAgent: async (request) => {
        if (request.prompt.startsWith('[evidence]')) {
          return { proposals }
        }
        if (request.prompt.startsWith('[red-team]')) {
          return { critiques: [] }
        }
        const match = /^Task (\d)$/.exec(request.prompt)
        const gate = match ? gates[Number(match[1] ?? '') - 1] : undefined
        if (!gate) {
          return { ok: true }
        }
        started.push(request.prompt)
        activeExec += 1
        maxExec = Math.max(maxExec, activeExec)
        if (started.length === 2) {
          two.resolve()
        }
        await gate.promise
        activeExec -= 1
        return { ok: true, diffStat: `M ${request.prompt}` }
      }
    })
    const run = createTriadAutonomyEngine(deps).run({
      projectId: 'p-batch',
      goal: 'Batch',
      policy: { mode: 'evidence', limits: { maxParallelGroups: 2, maxTotalAgentCalls: 20 } }
    })
    await two.promise
    expect(started).toEqual(['Task 1', 'Task 2'])
    expect(activeExec).toBe(2)
    gates.forEach((gate) => gate.resolve())
    const result = await run
    expect(started).toEqual(['Task 1', 'Task 2', 'Task 3', 'Task 4'])
    expect(maxExec).toBe(2)
    expect(tornDown).toEqual(['g1:w-g1', 'g2:w-g2', 'g3:w-g3', 'g4:w-g4'])
    expect(mergeCalls).toEqual(['p-batch:g1,g2,g3,g4'])
    expect(refineryCalls).toEqual(['p-batch:triad/int-batch:g1,g2,g3,g4'])
    expect(result).toMatchObject({
      status: 'completed',
      ok: true,
      tier: 't2-squad',
      integrationBranch: 'triad/int-batch',
      refineryPassed: true,
      totalAgentCalls: 7
    })
  })

  it('fails closed when an isolated tier lacks provisionWorktree', async () => {
    const requests: TriadAgentRequest[] = []
    let executorCalls = 0
    const deps = engineDeps({
      ...withA(['claude', 'deepseek']),
      runAgent: async (request) => {
        requests.push(request)
        if (request.prompt.startsWith('[evidence]')) {
          return {
            proposals: [
              proposal({ id: 'g1', goal: 'A', allowedPaths: ['src/main/a.ts'] }),
              proposal({ id: 'g2', goal: 'B', allowedPaths: ['src/main/b.ts'] })
            ]
          }
        }
        if (request.prompt.startsWith('[red-team]')) {
          return { critiques: [] }
        }
        executorCalls += 1
        return { ok: true, diffStat: 'M x' }
      }
    })
    const result = await createTriadAutonomyEngine(deps).run({
      projectId: 'p-no-provision',
      goal: 'Isolation',
      policy: { mode: 'evidence' }
    })
    expect(executorCalls).toBe(0)
    expect(requests).toHaveLength(2)
    expect(result).toMatchObject({
      status: 'failed',
      ok: false,
      stopReason: 'tool-gate-failed',
      tier: 't2-squad',
      refineryPassed: false,
      totalAgentCalls: 2
    })
  })

  it('excludes executor and prefers a heterogeneous verifier', async () => {
    const requests: TriadAgentRequest[] = []
    const deps = engineDeps({
      ...withA(['claude', 'deepseek']),
      runAgent: simpleAgent(requests)
    })
    const result = await createTriadAutonomyEngine(deps).run({ projectId: 'p-hetero', goal: 'H' })
    const find = (p: string) => requests.find((item) => item.prompt.startsWith(p))
    expect([
      find('[evidence]')?.agent,
      find('[red-team]')?.agent,
      requests.find((item) => item.prompt === 'Ship feature')?.agent,
      find('You are an independent verifier.')?.agent
    ]).toEqual(['claude', 'deepseek', 'deepseek', 'claude'])
    expect(result.status).toBe('completed')
  })

  it('single-flights concurrent refinery gates through HostBuildSemaphore(1)', async () => {
    const semaphore = createHostBuildSemaphore(1)
    let active = 0
    let maxActive = 0
    let started = 0
    const gates: { resolve: () => void }[] = []
    const [firstStarted, secondStarted] = [deferred(), deferred()]
    const makeDeps = (projectId: string): TriadAutonomyEngineDeps =>
      engineDeps({
        refinerySemaphore: semaphore,
        runAgent: simpleAgent([], `M ${projectId}.ts`),
        runRefineryGate: async () => {
          active += 1
          maxActive = Math.max(maxActive, active)
          started += 1
          const gate = deferred()
          gates.push(gate)
          if (started === 1) {
            firstStarted.resolve()
          }
          if (started === 2) {
            secondStarted.resolve()
          }
          await gate.promise
          active -= 1
          return { ok: true }
        }
      })
    const runOne = (p: string, g: string) =>
      createTriadAutonomyEngine(makeDeps(p)).run({ projectId: p, goal: g })
    const [firstRun, secondRun] = [runOne('p-1', 'G1'), runOne('p-2', 'G2')]
    await firstStarted.promise
    expect([started, active]).toEqual([1, 1])
    gates[0]?.resolve()
    await secondStarted.promise
    expect([started, active, maxActive]).toEqual([2, 1, 1])
    gates[1]?.resolve()
    const [firstResult, secondResult] = await Promise.all([firstRun, secondRun])
    expect([firstResult.status, secondResult.status, maxActive]).toEqual([
      'completed',
      'completed',
      1
    ])
  })

  it('fails closed when refinery rejects and never invokes push or main actions', async () => {
    const forbiddenCalls: string[] = []
    const requests: TriadAgentRequest[] = []
    let provisionCalls = 0
    let mergeCalls = 0
    const forbidden = {
      push: () => forbiddenCalls.push('push'),
      touchMain: () => forbiddenCalls.push('main')
    }
    const deps: TriadAutonomyEngineDeps = {
      ...engineDeps({
        provisionWorktree: async () => ({
          ok: true,
          value: { worktreeId: `w${(provisionCalls += 1)}` }
        }),
        bigMerge: async () => ({
          ok: true,
          value: { integrationBranch: `triad/int-${(mergeCalls += 1)}` }
        }),
        runAgent: simpleAgent(requests),
        runRefineryGate: async (projectId, branch, groups) => {
          expect([projectId, branch, groups.map((item) => item.id)]).toEqual([
            'p-fail',
            null,
            ['g1']
          ])
          return { ok: false, detail: 'post-merge tests red' }
        }
      }),
      ...forbidden
    }
    const result = await createTriadAutonomyEngine(deps).run({
      projectId: 'p-fail',
      goal: 'Refinery fail'
    })
    expect([provisionCalls, mergeCalls]).toEqual([0, 0])
    expect(forbiddenCalls).toEqual([])
    expect(requests).toHaveLength(4)
    expect(result).toMatchObject({
      status: 'failed',
      ok: false,
      stopReason: 'tool-gate-failed',
      refineryPassed: false,
      pushed: false,
      stoppedAtIntegrationBranch: true
    })
  })

  it('stops continuous mode on repeated error fingerprint and dedupes pitfall seeds', async () => {
    let calls = 0
    const deps = engineDeps({
      ...withA(['claude']),
      runAgent: async () => {
        calls += 1
        throw new Error(calls === 1 ? 'Boom at line 12' : 'Boom at line 99')
      }
    })
    const result = await createTriadAutonomyEngine(deps).run({
      projectId: 'p-fingerprint',
      goal: 'Fingerprint',
      policy: { limits: { maxTotalRounds: null } }
    })
    expect(calls).toBe(2)
    expect(result).toMatchObject({
      status: 'stopped',
      ok: false,
      stopReason: 'repeated-error-fingerprint',
      completedRounds: 2,
      totalAgentCalls: 2,
      errorFingerprints: ['boom at line <n>', 'boom at line <n>']
    })
    expect(result.pitfallCandidates).toHaveLength(1)
    expect(result.pitfallCandidates[0]?.summary).toBe('Boom at line 12')
  })

  it('stops continuous mode on budget and rate physical brakes', async () => {
    const mk = () =>
      engineDeps({
        ...withA(['claude']),
        runAgent: async (r) =>
          r.prompt.startsWith('[evidence]') ? { proposals: [proposal()] } : { ok: true }
      })
    const b = await createTriadAutonomyEngine(mk()).run({
      projectId: 'p-budget',
      goal: 'Budget',
      policy: { limits: { maxTotalRounds: null, maxTotalAgentCalls: 1 } }
    })
    expect(b).toMatchObject({ status: 'stopped', stopReason: 'budget-limit', totalAgentCalls: 1 })
    const r = await createTriadAutonomyEngine(mk()).run({
      projectId: 'p-rate',
      goal: 'Rate',
      policy: { limits: { maxTotalRounds: null, maxCallsPerHour: 1 } }
    })
    expect(r).toMatchObject({ status: 'stopped', stopReason: 'rate-limit', totalAgentCalls: 1 })
  })

  it('stops continuous mode on p0 disagreement and quota exhaustion', async () => {
    let p0Exec = 0
    const p0Crit: TriadAutonomyCritiqueItem = {
      severity: 'P0',
      summary: 'unsafe plan',
      evidence: 'crit-0'
    }
    const p0Res = await createTriadAutonomyEngine(
      engineDeps({
        detectAgents: () => ['claude', 'codex'],
        getRateLimits: () => rateLimitsWith(['claude', 'codex']),
        runAgent: async (req) =>
          req.prompt.startsWith('[evidence]')
            ? { proposals: [proposal()] }
            : req.prompt.startsWith('[red-team]')
              ? { critiques: [p0Crit] }
              : { ok: Boolean((p0Exec += 1)) }
      })
    ).run({ projectId: 'p-p0', goal: 'P0', policy: { limits: { maxTotalRounds: null } } })
    expect(p0Exec).toBe(0)
    expect(p0Res).toMatchObject({
      status: 'stopped',
      stopReason: 'p0-disagreement',
      totalAgentCalls: 2
    })
    let qCalls = 0
    const qRes = await createTriadAutonomyEngine(
      engineDeps({
        detectAgents: () => ['claude'],
        getRateLimits: () => rateLimitsWith([]),
        runAgent: async () => ({ proposals: ((qCalls += 1), [proposal()]) })
      })
    ).run({ projectId: 'p-quota', goal: 'Quota', policy: { limits: { maxTotalRounds: null } } })
    expect(qCalls).toBe(0)
    expect(qRes).toMatchObject({
      status: 'stopped',
      stopReason: 'quota-exhausted',
      totalAgentCalls: 0
    })
  })

  it('halts immediately on isPauseRequested and fails closed on teardownWorktree failure', async () => {
    const isoAgent =
      (onVerify?: () => void) =>
      async (req: TriadAgentRequest): Promise<TriadAgentReply> => {
        if (req.prompt.startsWith('[evidence]')) {
          return { proposals: [proposal({ estimatedFiles: 5 })] }
        }
        if (req.prompt.startsWith('[red-team]')) {
          return { critiques: [] }
        }
        if (req.prompt.startsWith('You are an independent verifier.')) {
          onVerify?.()
          return { ok: true }
        }
        return { ok: true, diffStat: '1 file' }
      }
    const isoBase = {
      provisionWorktree: async () => ({ ok: true as const, value: { worktreeId: 'wt-p' } }),
      teardownWorktree: async () => ({ ok: true as const })
    }
    const runIso = (ov: Partial<TriadAutonomyEngineDeps>, projectId: string) =>
      createTriadAutonomyEngine(engineDeps({ ...isoBase, ...ov })).run({
        projectId,
        goal: projectId
      })
    let paused = false
    let merges = 0
    let refineries = 0
    const pRes = await runIso(
      {
        isPauseRequested: () => paused,
        bigMerge: async () => ({ ok: true, value: { integrationBranch: `m-${(merges += 1)}` } }),
        runRefineryGate: async () => ({ ok: Boolean((refineries += 1)) }),
        runAgent: isoAgent(() => void (paused = true))
      },
      'p-pause'
    )
    expect([merges, refineries]).toEqual([0, 0])
    expect(pRes).toMatchObject({
      status: 'stopped',
      stopReason: 'user-paused',
      errorFingerprints: [],
      completedRounds: 0
    })

    let mergePaused = false
    const mpRes = await runIso(
      {
        isPauseRequested: () => mergePaused,
        bigMerge: async () => {
          mergePaused = true
          return { ok: false, code: 'conflict', message: 'merge conflicted' }
        },
        runAgent: isoAgent()
      },
      'p-merge-pause'
    )
    expect(mpRes).toMatchObject({
      status: 'stopped',
      stopReason: 'user-paused',
      errorFingerprints: []
    })

    const tdRes = await runIso(
      {
        teardownWorktree: async () => ({ ok: false, code: 'rm_busy', message: 'locked' }),
        bigMerge: async () => ({ ok: true, value: { integrationBranch: 'triad-merge-busy' } }),
        runRefineryGate: async () => ({ ok: Boolean((refineries += 1)) }),
        runAgent: isoAgent()
      },
      'p-td-fail'
    )
    expect(refineries).toBe(0)
    expect(tdRes).toMatchObject({ ok: false, status: 'failed', stopReason: 'tool-gate-failed' })
  })
})
