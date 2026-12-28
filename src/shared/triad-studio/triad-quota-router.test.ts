import { describe, expect, it } from 'vitest'
import { createEmptyRateLimitState } from '../agent-usage/rate-limits/rate-limit-state-factory'
import type {
  ProviderRateLimits,
  RateLimitState
} from '../agent-usage/rate-limits/rate-limit-types'
import {
  TRIAD_DEFAULT_QUOTA_ROUTER_POLICY,
  decodeTriadQuotaRouterPolicy,
  evaluateTriadProviderQuotaHealth,
  resolveTriadQuotaProvider,
  selectTriadRoleCandidate
} from './triad-quota-router'

const NOW = 1_700_000_000_000

function reading(
  provider: ProviderRateLimits['provider'],
  overrides: Partial<ProviderRateLimits> = {}
): ProviderRateLimits {
  return {
    provider,
    session: null,
    weekly: null,
    updatedAt: NOW,
    error: null,
    status: 'ok',
    ...overrides
  }
}

function makeState(patch: Partial<RateLimitState>): RateLimitState {
  return { ...createEmptyRateLimitState(), ...patch }
}

describe('triad-quota-router', () => {
  it('validates router policy and maps dsh to deepseek', () => {
    expect(decodeTriadQuotaRouterPolicy({})).toEqual({
      ok: true,
      value: TRIAD_DEFAULT_QUOTA_ROUTER_POLICY
    })
    expect(decodeTriadQuotaRouterPolicy({ plannerPool: [] })).toMatchObject({ ok: false })
    expect(decodeTriadQuotaRouterPolicy({ minRemainingPercent: 101 })).toMatchObject({ ok: false })
    expect(decodeTriadQuotaRouterPolicy({ currencyThresholds: { CNY: -1 } })).toMatchObject({
      ok: false
    })
    expect(decodeTriadQuotaRouterPolicy({ cooldownMs: 0 })).toMatchObject({ ok: false })
    expect(resolveTriadQuotaProvider('dsh')).toBe('deepseek')
    expect(resolveTriadQuotaProvider('claude')).toBe('claude')
    expect(resolveTriadQuotaProvider('unknown-cli')).toBeNull()
  })

  it('enforces per-currency CNY/USD balance, remaining percent, and cooldown boundaries', () => {
    const p = TRIAD_DEFAULT_QUOTA_ROUTER_POLICY
    const cnyLow = reading('deepseek', {
      prepaidBalance: {
        available: true,
        entries: [{ currencyCode: 'CNY', total: 2, granted: 0, toppedUp: 2 }]
      }
    })
    const cnyOk = reading('deepseek', {
      prepaidBalance: {
        available: true,
        entries: [{ currencyCode: 'CNY', total: 2.01, granted: 0, toppedUp: 2.01 }]
      }
    })
    const usdLow = reading('codex', {
      extraUsage: {
        enabled: true,
        disabledReason: null,
        resetsAt: null,
        unit: 'currency',
        balance: 0.3,
        currencyCode: 'usd',
        spent: 9.7,
        spendLimit: 10,
        spentPercent: 97
      }
    })
    const usdOk = reading('codex', {
      extraUsage: {
        enabled: true,
        disabledReason: null,
        resetsAt: null,
        unit: 'currency',
        balance: 0.31,
        currencyCode: 'USD',
        spent: 9.69,
        spendLimit: 10,
        spentPercent: 96.9
      }
    })
    const pctLow = reading('claude', {
      session: { usedPercent: 90, windowMinutes: 300, resetsAt: null, resetDescription: null }
    })
    const pctOk = reading('claude', {
      session: { usedPercent: 89, windowMinutes: 300, resetsAt: null, resetDescription: null }
    })
    expect(evaluateTriadProviderQuotaHealth(cnyLow, p, undefined, NOW).reason).toBe('low-balance')
    expect(evaluateTriadProviderQuotaHealth(cnyOk, p, undefined, NOW).healthy).toBe(true)
    expect(evaluateTriadProviderQuotaHealth(usdLow, p, undefined, NOW).reason).toBe('low-balance')
    expect(evaluateTriadProviderQuotaHealth(usdOk, p, undefined, NOW).healthy).toBe(true)
    expect(evaluateTriadProviderQuotaHealth(pctLow, p, undefined, NOW).reason).toBe(
      'low-remaining-percent'
    )
    expect(evaluateTriadProviderQuotaHealth(pctOk, p, undefined, NOW).healthy).toBe(true)
    expect(evaluateTriadProviderQuotaHealth(pctOk, p, NOW + 1, NOW).reason).toBe('cooldown')
    expect(evaluateTriadProviderQuotaHealth(pctOk, p, NOW, NOW).healthy).toBe(true)
  })

  it('prefers Layer 1 same-provider account switch before Layer 2 cross-provider failover', () => {
    const state = makeState({
      claude: reading('claude', {
        session: { usedPercent: 95, windowMinutes: 300, resetsAt: null, resetDescription: null }
      }),
      codex: reading('codex', {
        session: { usedPercent: 20, windowMinutes: 300, resetsAt: null, resetDescription: null }
      })
    })
    expect(
      selectTriadRoleCandidate({
        tier: 'planner',
        detectedAgents: ['claude', 'codex'],
        rateLimits: state,
        currentAgent: 'claude',
        sameProviderBackupCount: 1,
        nowMs: NOW
      })
    ).toMatchObject({ action: 'switch-same-provider-account', agent: 'claude', provider: 'claude' })
    expect(
      selectTriadRoleCandidate({
        tier: 'planner',
        detectedAgents: ['claude', 'codex'],
        rateLimits: state,
        currentAgent: 'claude',
        sameProviderBackupCount: 0,
        nowMs: NOW
      })
    ).toMatchObject({ action: 'switch-agent', agent: 'codex', provider: 'codex', reason: 'ok' })
  })

  it('avoids same-harness verifier, flags fallback when forced, uses unknown dsh, and halts when exhausted', () => {
    const okState = makeState({
      claude: reading('claude', {
        session: { usedPercent: 10, windowMinutes: 300, resetsAt: null, resetDescription: null }
      }),
      codex: reading('codex', {
        session: { usedPercent: 10, windowMinutes: 300, resetsAt: null, resetDescription: null }
      })
    })
    expect(
      selectTriadRoleCandidate({
        tier: 'planner',
        detectedAgents: ['claude', 'codex'],
        rateLimits: okState,
        excludeAgent: 'claude',
        preferHeterogeneousVerifier: true,
        nowMs: NOW
      })
    ).toMatchObject({ action: 'switch-agent', agent: 'codex', heterogeneousFallback: false })
    expect(
      selectTriadRoleCandidate({
        tier: 'planner',
        detectedAgents: ['claude'],
        rateLimits: okState,
        excludeAgent: 'claude',
        preferHeterogeneousVerifier: true,
        nowMs: NOW
      })
    ).toMatchObject({ action: 'switch-agent', agent: 'claude', heterogeneousFallback: true })
    expect(
      selectTriadRoleCandidate({
        tier: 'executor',
        detectedAgents: ['dsh', 'deepseek'],
        rateLimits: createEmptyRateLimitState(),
        nowMs: NOW
      })
    ).toMatchObject({ action: 'switch-agent', agent: 'dsh', reason: 'unknown' })
    expect(
      selectTriadRoleCandidate({
        tier: 'executor',
        detectedAgents: ['dsh', 'deepseek'],
        rateLimits: makeState({
          deepseek: reading('deepseek', {
            prepaidBalance: {
              available: true,
              entries: [{ currencyCode: 'CNY', total: 1, granted: 0, toppedUp: 1 }]
            }
          })
        }),
        nowMs: NOW
      })
    ).toMatchObject({ action: 'halt-quota-exhausted', tier: 'executor', reason: 'quota-exhausted' })
  })

  it('handles unavailable prepaid zero balances, disabled extraUsage, unavailable status fallback, float percents, and NaN', () => {
    const p = TRIAD_DEFAULT_QUOTA_ROUTER_POLICY
    const unavailZero = reading('deepseek', {
      prepaidBalance: {
        available: false,
        entries: [{ currencyCode: 'USD', total: 0, granted: 0, toppedUp: 0 }]
      }
    })
    const unavailEmpty = reading('deepseek', { prepaidBalance: { available: false, entries: [] } })
    const disabledExtra = reading('codex', {
      extraUsage: {
        enabled: false,
        disabledReason: 'off',
        resetsAt: null,
        unit: 'currency',
        balance: 0.1,
        currencyCode: 'USD',
        spent: 9.9,
        spendLimit: 10,
        spentPercent: 99
      }
    })
    const floatOk = reading('claude', {
      session: { usedPercent: 89.6, windowMinutes: 300, resetsAt: null, resetDescription: null }
    })
    const nanWindow = reading('claude', {
      session: {
        usedPercent: Number.NaN,
        windowMinutes: 300,
        resetsAt: null,
        resetDescription: null
      }
    })
    const unavailableReading = reading('codex', { status: 'unavailable' })

    expect(evaluateTriadProviderQuotaHealth(unavailZero, p, undefined, NOW)).toMatchObject({
      healthy: false,
      reason: 'low-balance',
      lowestBalance: { currencyCode: 'USD', total: 0, threshold: 0.3 }
    })
    expect(evaluateTriadProviderQuotaHealth(unavailEmpty, p, undefined, NOW)).toMatchObject({
      healthy: false,
      reason: 'low-balance'
    })
    expect(evaluateTriadProviderQuotaHealth(disabledExtra, p, undefined, NOW)).toMatchObject({
      healthy: true,
      reason: 'ok'
    })
    const floatHealth = evaluateTriadProviderQuotaHealth(floatOk, p, undefined, NOW)
    expect(floatHealth.healthy).toBe(true)
    expect(floatHealth.remainingPercent).toBeCloseTo(10.4, 5)
    expect(evaluateTriadProviderQuotaHealth(nanWindow, p, undefined, NOW)).toMatchObject({
      healthy: false,
      reason: 'unknown'
    })
    expect(evaluateTriadProviderQuotaHealth(unavailableReading, p, undefined, NOW)).toMatchObject({
      healthy: false,
      reason: 'unknown'
    })
    expect(
      selectTriadRoleCandidate({
        tier: 'planner',
        detectedAgents: ['codex'],
        rateLimits: makeState({ codex: unavailableReading }),
        nowMs: NOW
      })
    ).toMatchObject({ action: 'switch-agent', agent: 'codex', reason: 'unknown' })
  })
})
