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
    expect(result.candidates).toHaveLength(3)
    expect(result.candidates.map((item) => item.summary)).toEqual(['Fix flaky', 'two', 'Third'])
    expect(result.lines).toHaveLength(3)
    expect(result.lines[0]).toBe('- [pitfall-candidate] Fix flaky | round 1')
    expect(result.lines[1]).toBe('- [pitfall-candidate] two | only evidence')
    expect(result.lines[2]).toBe('- [pitfall-candidate] Third | three')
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
      provisionWorktree: async () => {
        provisionCalls += 1
        return { ok: true, value: { worktreeId: 'w1' } }
      },
      bigMerge: async () => {
        mergeCalls += 1
        return { ok: true, value: { integrationBranch: 'triad/integration' } }
      },
      runRefineryGate: async (projectId, branch, groups) => {
        refineryArgs = { projectId, branch, ids: groups.map((item) => item.id) }
        return { ok: true }
      },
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
    expect(verifierRequest?.prompt).not.toContain('EXECUTOR-SECRET-COT')
    expect(verifierRequest?.prompt).not.toContain('PLANNER-COT-1')
    expect(verifierRequest?.prompt).not.toContain('PLANNER-COT-2')
    expect(verifierRequest?.prompt).not.toContain('RED-COT')
    expect(verifierRequest?.prompt).not.toContain('REVISE-COT')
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
    expect(execRequests).toHaveLength(1)
    expect(execRequests[0]?.agent).toBe('dsh')
    expect(provisionCalls).toBe(0)
    expect(mergeCalls).toBe(0)
    expect(refineryArgs).toEqual({ projectId: 'proj-main', branch: null, ids: ['g2'] })
    expect(result.status).toBe('completed')
    expect(result.ok).toBe(true)
    expect(result.stopReason).toBe('completed')
    expect(result.tier).toBe('t0-solo')
    expect(result.integrationBranch).toBeNull()
    expect(result.refineryPassed).toBe(true)
    expect(result.pushed).toBe(false)
    expect(result.stoppedAtIntegrationBranch).toBe(true)
    expect(result.completedRounds).toBe(1)
    expect(result.totalAgentCalls).toBe(6)
    expect(result.errorFingerprints).toEqual([])
    expect(result.pitfallCandidates).toEqual([])
  })

  it('stops cleanly on empty value proposals in continuous mode', async () => {
    let executorCalls = 0
    let refineryCalls = 0
    const deps = engineDeps({
      detectAgents: () => ['claude'],
      getRateLimits: () => rateLimitsWith(['claude']),
      runAgent: async (request) => {
        if (request.prompt.startsWith('[evidence]')) {
          return { proposals: [proposal({ valueScore: 10 })] }
        }
        executorCalls += 1
        return { ok: true }
      },
      runRefineryGate: async () => {
        refineryCalls += 1
        return { ok: true }
      }
    })
    const result = await createTriadAutonomyEngine(deps).run({
      projectId: 'p-empty',
      goal: 'No value',
      policy: { limits: { maxTotalRounds: null } }
    })
    expect(executorCalls).toBe(0)
    expect(refineryCalls).toBe(0)
    expect(result.status).toBe('stopped')
    expect(result.ok).toBe(true)
    expect(result.stopReason).toBe('value-gate-empty')
    expect(result.totalAgentCalls).toBe(1)
    expect(result.tier).toBeNull()
  })

  it('uses layer 1 switch after quota health probe and skips account fallback', async () => {
    const events: string[] = []
    const requests: TriadAgentRequest[] = []
    const fallbackCalls: string[] = []
    const deps = engineDeps({
      detectAgents: () => ['claude', 'codex', 'dsh'],
      getRateLimits: () => {
        events.push('quota-probe')
        return rateLimitsWith(['codex', 'deepseek'])
      },
      trySameProviderSwitch: (tier, agent) => {
        events.push('layer1')
        return tier === 'planner' && agent === 'claude'
          ? { switched: true, agent: 'codex' }
          : { switched: false }
      },
      switchAccountAfterLimit: () => {
        fallbackCalls.push('account')
        return { switched: false }
      },
      switchAntigravityAfterLimit: () => {
        fallbackCalls.push('antigravity')
        return { switched: false }
      },
      runAgent: simpleAgent(requests)
    })
    const result = await createTriadAutonomyEngine(deps).run({
      projectId: 'p-switch',
      goal: 'Switch',
      policy: { mode: 'evidence' }
    })
    const plannerRequest = requests.find((item) => item.prompt.startsWith('[evidence]'))
    expect(plannerRequest?.agent).toBe('codex')
    expect(events[0]).toBe('quota-probe')
    expect(events.indexOf('layer1')).toBeGreaterThan(0)
    expect(events.indexOf('layer1')).toBeGreaterThan(events.indexOf('quota-probe'))
    expect(fallbackCalls).toEqual([])
    expect(result.status).toBe('completed')
  })

  it('keeps healthy accounts without invoking layer 1 switching', async () => {
    const switches: string[] = []
    const deps = engineDeps({
      detectAgents: () => ['claude', 'codex', 'dsh'],
      getRateLimits: () => rateLimitsWith(['claude', 'codex', 'deepseek']),
      trySameProviderSwitch: (tier, agent) => {
        switches.push(`${tier}:${agent}`)
        return { switched: true, agent: 'codex' }
      }
    })
    const routed = await routeRoleAgent(deps, { key: 'planner', cur: 'claude', ex: '', h: false })
    expect(routed).toEqual({ agent: 'claude', exhausted: false })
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
        trySameProviderSwitch: (tier, agent) => {
          switches.push(`${tier}:${agent}`)
          return next === null ? { switched: false } : { switched: true, agent: next }
        }
      })
      const routed = await routeRoleAgent(deps, { key: 'planner', cur: 'claude', ex, h })
      expect(routed).toEqual({ agent: expected, exhausted: false })
      expect(switches).toEqual(['planner:claude'])
    }
  })

  it('resolves brainstorm agents with filtering dedupe and quota switches', async () => {
    const switchCalls: string[] = []
    const deps = engineDeps({
      brainstormAgents: ['  Claude  ', 'CLAUDE', '   ', 'codex', 'ghost', 'deepseek'],
      detectAgents: () => [' claude ', 'codex', 'deepseek', ''],
      getRateLimits: () => rateLimitsWith(['claude', 'deepseek']),
      trySameProviderSwitch: (tier, agent) => {
        switchCalls.push(`${tier}:${agent}`)
        return agent === 'codex' ? { switched: true, agent: 'deepseek' } : { switched: false }
      }
    })
    const resolved = await resolveBrainstormAgents(deps)
    expect(resolved).toEqual({ agents: ['claude', 'deepseek'], exhausted: false })
    expect(switchCalls).toEqual(['planner:codex'])
    let calls = 0
    const emptyDeps = engineDeps({
      brainstormAgents: ['  ', 'ghost', 'claude'],
      detectAgents: () => [' claude '],
      getRateLimits: () => rateLimitsWith([]),
      trySameProviderSwitch: (tier, agent) => {
        switchCalls.push(`${tier}:${agent}`)
        return { switched: false }
      },
      runAgent: async () => {
        calls += 1
        return { proposals: [proposal()] }
      }
    })
    const result = await createTriadAutonomyEngine(emptyDeps).run({
      projectId: 'p-brainstorm-empty',
      goal: 'Empty brainstorm',
      policy: { mode: 'brainstorm', limits: { maxTotalRounds: null } }
    })
    expect(calls).toBe(0)
    expect(switchCalls).toEqual(['planner:codex', 'planner:claude'])
    expect(result.status).toBe('stopped')
    expect(result.ok).toBe(false)
    expect(result.stopReason).toBe('quota-exhausted')
    expect(result.totalAgentCalls).toBe(0)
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
      detectAgents: () => ['claude', 'deepseek'],
      getRateLimits: () => rateLimitsWith(['claude', 'deepseek']),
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
    expect(result.status).toBe('completed')
    expect(result.ok).toBe(true)
    expect(result.tier).toBe('t2-squad')
    expect(result.integrationBranch).toBe('triad/int-batch')
    expect(result.refineryPassed).toBe(true)
    expect(result.totalAgentCalls).toBe(7)
  })

  it('fails closed when an isolated tier lacks provisionWorktree', async () => {
    const requests: TriadAgentRequest[] = []
    let executorCalls = 0
    const deps = engineDeps({
      detectAgents: () => ['claude', 'deepseek'],
      getRateLimits: () => rateLimitsWith(['claude', 'deepseek']),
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
    expect(result.status).toBe('failed')
    expect(result.ok).toBe(false)
    expect(result.stopReason).toBe('tool-gate-failed')
    expect(result.tier).toBe('t2-squad')
    expect(result.refineryPassed).toBe(false)
    expect(result.totalAgentCalls).toBe(2)
  })

  it('excludes executor and prefers a heterogeneous verifier', async () => {
    const requests: TriadAgentRequest[] = []
    const deps = engineDeps({
      detectAgents: () => ['claude', 'deepseek'],
      getRateLimits: () => rateLimitsWith(['claude', 'deepseek']),
      runAgent: simpleAgent(requests)
    })
    const result = await createTriadAutonomyEngine(deps).run({
      projectId: 'p-hetero',
      goal: 'Hetero'
    })
    const plannerRequest = requests.find((item) => item.prompt.startsWith('[evidence]'))
    const criticRequest = requests.find((item) => item.prompt.startsWith('[red-team]'))
    const executorRequest = requests.find((item) => item.prompt === 'Ship feature')
    const verifierRequest = requests.find((item) =>
      item.prompt.startsWith('You are an independent verifier.')
    )
    expect(plannerRequest?.agent).toBe('claude')
    expect(criticRequest?.agent).toBe('deepseek')
    expect(executorRequest?.agent).toBe('deepseek')
    expect(verifierRequest?.agent).toBe('claude')
    expect(verifierRequest?.agent).not.toBe(executorRequest?.agent)
    expect(result.status).toBe('completed')
  })

  it('single-flights concurrent refinery gates through HostBuildSemaphore(1)', async () => {
    const semaphore = createHostBuildSemaphore(1)
    let active = 0
    let maxActive = 0
    let started = 0
    const gates: { resolve: () => void }[] = []
    let signalFirst: () => void = () => undefined
    let signalSecond: () => void = () => undefined
    const firstStarted = new Promise<void>((resolve) => {
      signalFirst = () => resolve()
    })
    const secondStarted = new Promise<void>((resolve) => {
      signalSecond = () => resolve()
    })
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
            signalFirst()
          }
          if (started === 2) {
            signalSecond()
          }
          await gate.promise
          active -= 1
          return { ok: true }
        }
      })
    const firstRun = createTriadAutonomyEngine(makeDeps('p-1')).run({
      projectId: 'p-1',
      goal: 'G1'
    })
    const secondRun = createTriadAutonomyEngine(makeDeps('p-2')).run({
      projectId: 'p-2',
      goal: 'G2'
    })
    await firstStarted
    expect(started).toBe(1)
    expect(active).toBe(1)
    gates[0]?.resolve()
    await secondStarted
    expect(started).toBe(2)
    expect(active).toBe(1)
    expect(maxActive).toBe(1)
    gates[1]?.resolve()
    const [firstResult, secondResult] = await Promise.all([firstRun, secondRun])
    expect(firstResult.status).toBe('completed')
    expect(secondResult.status).toBe('completed')
    expect(maxActive).toBe(1)
  })

  it('fails closed when refinery rejects and never invokes push or main actions', async () => {
    const forbiddenCalls: string[] = []
    const requests: TriadAgentRequest[] = []
    let provisionCalls = 0
    let mergeCalls = 0
    const forbidden = {
      push: () => {
        forbiddenCalls.push('push')
      },
      touchMain: () => {
        forbiddenCalls.push('main')
      }
    }
    const deps: TriadAutonomyEngineDeps = {
      ...engineDeps({
        detectAgents: () => ['claude', 'dsh'],
        getRateLimits: () => rateLimitsWith(['claude', 'deepseek']),
        provisionWorktree: async () => {
          provisionCalls += 1
          return { ok: true, value: { worktreeId: 'w1' } }
        },
        bigMerge: async () => {
          mergeCalls += 1
          return { ok: true, value: { integrationBranch: 'triad/int' } }
        },
        runAgent: simpleAgent(requests),
        runRefineryGate: async (projectId, branch, groups) => {
          expect(projectId).toBe('p-fail')
          expect(branch).toBeNull()
          expect(groups.map((item) => item.id)).toEqual(['g1'])
          return { ok: false, detail: 'post-merge tests red' }
        }
      }),
      ...forbidden
    }
    const result = await createTriadAutonomyEngine(deps).run({
      projectId: 'p-fail',
      goal: 'Refinery fail'
    })
    expect(provisionCalls).toBe(0)
    expect(mergeCalls).toBe(0)
    expect(forbiddenCalls).toEqual([])
    expect(requests).toHaveLength(4)
    expect(result.status).toBe('failed')
    expect(result.ok).toBe(false)
    expect(result.stopReason).toBe('tool-gate-failed')
    expect(result.refineryPassed).toBe(false)
    expect(result.pushed).toBe(false)
    expect(result.stoppedAtIntegrationBranch).toBe(true)
  })

  it('stops continuous mode on repeated error fingerprint and dedupes pitfall seeds', async () => {
    let calls = 0
    const deps = engineDeps({
      detectAgents: () => ['claude'],
      getRateLimits: () => rateLimitsWith(['claude']),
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
    expect(result.status).toBe('stopped')
    expect(result.ok).toBe(false)
    expect(result.stopReason).toBe('repeated-error-fingerprint')
    expect(result.completedRounds).toBe(2)
    expect(result.totalAgentCalls).toBe(2)
    expect(result.errorFingerprints).toEqual(['boom at line <n>', 'boom at line <n>'])
    expect(result.pitfallCandidates).toHaveLength(1)
    expect(result.pitfallCandidates[0]?.summary).toBe('Boom at line 12')
  })

  it('stops continuous mode on budget and rate physical brakes', async () => {
    const budgetDeps = engineDeps({
      detectAgents: () => ['claude'],
      getRateLimits: () => rateLimitsWith(['claude']),
      runAgent: async (request) => {
        if (request.prompt.startsWith('[evidence]')) {
          return { proposals: [proposal()] }
        }
        return { ok: true }
      }
    })
    const budgetResult = await createTriadAutonomyEngine(budgetDeps).run({
      projectId: 'p-budget',
      goal: 'Budget',
      policy: { limits: { maxTotalRounds: null, maxTotalAgentCalls: 1 } }
    })
    expect(budgetResult.status).toBe('stopped')
    expect(budgetResult.stopReason).toBe('budget-limit')
    expect(budgetResult.totalAgentCalls).toBe(1)
    const rateDeps = engineDeps({
      detectAgents: () => ['claude'],
      getRateLimits: () => rateLimitsWith(['claude']),
      runAgent: async (request) => {
        if (request.prompt.startsWith('[evidence]')) {
          return { proposals: [proposal()] }
        }
        return { ok: true }
      }
    })
    const rateResult = await createTriadAutonomyEngine(rateDeps).run({
      projectId: 'p-rate',
      goal: 'Rate',
      policy: { limits: { maxTotalRounds: null, maxCallsPerHour: 1 } }
    })
    expect(rateResult.status).toBe('stopped')
    expect(rateResult.stopReason).toBe('rate-limit')
    expect(rateResult.totalAgentCalls).toBe(1)
  })

  it('stops continuous mode on p0 disagreement and quota exhaustion', async () => {
    let p0ExecutorCalls = 0
    const p0Deps = engineDeps({
      detectAgents: () => ['claude', 'codex'],
      getRateLimits: () => rateLimitsWith(['claude', 'codex']),
      runAgent: async (request) => {
        if (request.prompt.startsWith('[evidence]')) {
          return { proposals: [proposal()] }
        }
        if (request.prompt.startsWith('[red-team]')) {
          const critique: TriadAutonomyCritiqueItem = {
            severity: 'P0',
            summary: 'unsafe plan',
            evidence: 'crit-0'
          }
          return { critiques: [critique] }
        }
        p0ExecutorCalls += 1
        return { ok: true }
      }
    })
    const p0Result = await createTriadAutonomyEngine(p0Deps).run({
      projectId: 'p-p0',
      goal: 'P0',
      policy: { limits: { maxTotalRounds: null } }
    })
    expect(p0ExecutorCalls).toBe(0)
    expect(p0Result.status).toBe('stopped')
    expect(p0Result.stopReason).toBe('p0-disagreement')
    expect(p0Result.totalAgentCalls).toBe(2)
    let quotaAgentCalls = 0
    const quotaDeps = engineDeps({
      detectAgents: () => ['claude'],
      getRateLimits: () => rateLimitsWith([]),
      runAgent: async () => {
        quotaAgentCalls += 1
        return { proposals: [proposal()] }
      }
    })
    const quotaResult = await createTriadAutonomyEngine(quotaDeps).run({
      projectId: 'p-quota',
      goal: 'Quota',
      policy: { limits: { maxTotalRounds: null } }
    })
    expect(quotaAgentCalls).toBe(0)
    expect(quotaResult.status).toBe('stopped')
    expect(quotaResult.stopReason).toBe('quota-exhausted')
    expect(quotaResult.totalAgentCalls).toBe(0)
  })
})
