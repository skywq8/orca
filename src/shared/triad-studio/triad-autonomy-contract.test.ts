import { describe, expect, it } from 'vitest'
import {
  TRIAD_DEFAULT_AUTONOMY_POLICY,
  decodeTriadAutonomyPolicy,
  evaluateTriadAutonomyLoopStop,
  evaluateTriadCritiqueGate,
  recommendTriadOrchestrationTier
} from './triad-autonomy-contract'

describe('triad-autonomy-contract', () => {
  it('decodes defaults and allows continuous brainstorm mode while rejecting invalid bounds', () => {
    expect(decodeTriadAutonomyPolicy({})).toEqual({
      ok: true,
      value: TRIAD_DEFAULT_AUTONOMY_POLICY
    })
    expect(
      decodeTriadAutonomyPolicy({
        mode: 'brainstorm',
        preferHeterogeneousVerifier: false,
        limits: { maxParallelGroups: 5, maxTotalRounds: null, maxSpendUsd: 12.5 }
      })
    ).toMatchObject({
      ok: true,
      value: {
        mode: 'brainstorm',
        preferHeterogeneousVerifier: false,
        limits: { maxParallelGroups: 5, maxTotalRounds: null, maxSpendUsd: 12.5 }
      }
    })
    expect(decodeTriadAutonomyPolicy({ mode: 'yolo' })).toMatchObject({ ok: false })
    expect(decodeTriadAutonomyPolicy({ preferHeterogeneousVerifier: 'yes' })).toMatchObject({
      ok: false
    })
    expect(decodeTriadAutonomyPolicy({ limits: { maxParallelGroups: 6 } })).toMatchObject({
      ok: false
    })
    expect(decodeTriadAutonomyPolicy({ limits: { maxTotalRounds: 11 } })).toMatchObject({
      ok: false
    })
    expect(decodeTriadAutonomyPolicy({ limits: { maxRepeatedFingerprint: 4 } })).toMatchObject({
      ok: false
    })
    expect(decodeTriadAutonomyPolicy({ limits: { maxTotalAgentCalls: 201 } })).toMatchObject({
      ok: false
    })
    expect(decodeTriadAutonomyPolicy({ limits: { maxCallsPerHour: 301 } })).toMatchObject({
      ok: false
    })
    expect(decodeTriadAutonomyPolicy({ limits: { maxSpendUsd: 0 } })).toMatchObject({ ok: false })
  })

  it('rejects any attempt to relax any of the 8 immutable safety gates', () => {
    const tampered = [
      { allowAutoPush: true },
      { allowMainOrUpstreamTouch: true },
      { allowSecretFileAccess: true },
      { allowDataDeletion: true },
      { allowAgentsMdEdit: true },
      { allowSharedGuardConcurrency: true },
      { stopAtIntegrationBranch: false },
      { requirePostMergeVerification: false }
    ]
    for (const safetyGates of tampered) {
      expect(decodeTriadAutonomyPolicy({ safetyGates })).toMatchObject({
        ok: false,
        code: 'unsafe_autonomy_gate'
      })
    }
    expect(decodeTriadAutonomyPolicy({ safetyGates: 'off' })).toMatchObject({
      ok: false,
      code: 'unsafe_autonomy_gate'
    })
  })

  it('evaluates P0/P1/P2 critique gates, caps at 5 items, and recommends orchestration tiers', () => {
    expect(evaluateTriadCritiqueGate([])).toEqual({
      decision: 'approved',
      items: [],
      truncated: false
    })
    const sixItems = Array.from({ length: 6 }, (_, i) => ({
      severity: i === 5 ? ('P0' as const) : ('P2' as const),
      summary: `issue-${i}`,
      evidence: `file.ts:${i}`
    }))
    const res = evaluateTriadCritiqueGate(sixItems)
    expect(res.decision).toBe('escalate-p0')
    expect(res.items).toHaveLength(5)
    expect(res.truncated).toBe(true)
    expect(
      evaluateTriadCritiqueGate([{ severity: 'P1', summary: 'fix', evidence: 'a.ts:1' }]).decision
    ).toBe('revise')
    expect(recommendTriadOrchestrationTier({ estimatedFiles: 1 })).toBe('t0-solo')
    expect(recommendTriadOrchestrationTier({ estimatedFiles: 3 })).toBe('t1-duo')
    expect(
      recommendTriadOrchestrationTier({ estimatedFiles: 2, parallelIndependentGroups: 2 })
    ).toBe('t2-squad')
    expect(recommendTriadOrchestrationTier({ estimatedFiles: 7 })).toBe('t2-squad')
  })

  it('enforces physical brakes in continuous mode (maxTotalRounds=null) and priority order', () => {
    const continuous = {
      ...TRIAD_DEFAULT_AUTONOMY_POLICY,
      limits: { ...TRIAD_DEFAULT_AUTONOMY_POLICY.limits, maxTotalRounds: null, maxSpendUsd: 5 }
    }
    const base = {
      completedRounds: 10,
      consecutiveNoProgressRounds: 0,
      totalAgentCalls: 10,
      callsInLastHour: 10,
      spentUsd: 1,
      errorFingerprints: []
    }
    expect(evaluateTriadAutonomyLoopStop(base, continuous)).toBeNull()
    expect(
      evaluateTriadAutonomyLoopStop({ ...base, errorFingerprints: ['E1', 'E2', 'E1'] }, continuous)
    ).toBe('repeated-error-fingerprint')
    expect(evaluateTriadAutonomyLoopStop({ ...base, spentUsd: 5 }, continuous)).toBe('budget-limit')
    expect(evaluateTriadAutonomyLoopStop({ ...base, totalAgentCalls: 40 }, continuous)).toBe(
      'budget-limit'
    )
    expect(evaluateTriadAutonomyLoopStop({ ...base, callsInLastHour: 60 }, continuous)).toBe(
      'rate-limit'
    )
    expect(
      evaluateTriadAutonomyLoopStop({ ...base, consecutiveNoProgressRounds: 2 }, continuous)
    ).toBe('no-progress-limit')
    expect(
      evaluateTriadAutonomyLoopStop(
        { ...base, hasP0Disagreement: true, userPaused: true },
        continuous
      )
    ).toBe('p0-disagreement')
    expect(evaluateTriadAutonomyLoopStop(base, TRIAD_DEFAULT_AUTONOMY_POLICY)).toBe('max-rounds')
    expect(
      evaluateTriadAutonomyLoopStop({ ...base, completedRounds: 1, goalCompleted: true })
    ).toBe('completed')
  })
})
