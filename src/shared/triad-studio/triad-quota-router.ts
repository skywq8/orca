import type { RateLimitState } from '../agent-usage/rate-limits/rate-limit-types'
import { isRecord, triadFail } from './triad-guards'
import {
  TRIAD_DEFAULT_EXECUTOR_POOL,
  TRIAD_DEFAULT_MIN_REMAINING_PERCENT,
  TRIAD_DEFAULT_PLANNER_POOL,
  TRIAD_DEFAULT_QUOTA_COOLDOWN_MS,
  TRIAD_DEFAULT_QUOTA_ROUTER_POLICY,
  TRIAD_PROVIDER_BY_ID,
  decodeQuotaPool,
  decodeQuotaThresholds,
  evaluateTriadProviderQuotaHealth,
  resolveTriadQuotaProvider,
  type TriadProviderName,
  type TriadProviderQuotaHealth,
  type TriadQuotaHealthReason,
  type TriadQuotaRoleTier,
  type TriadQuotaRouterPolicy
} from './triad-quota-health'
import type { TriadGuardResult } from './triad-types'

export {
  TRIAD_DEFAULT_BALANCE_THRESHOLDS,
  TRIAD_DEFAULT_EXECUTOR_POOL,
  TRIAD_DEFAULT_MIN_REMAINING_PERCENT,
  TRIAD_DEFAULT_PLANNER_POOL,
  TRIAD_DEFAULT_QUOTA_COOLDOWN_MS,
  TRIAD_DEFAULT_QUOTA_ROUTER_POLICY,
  evaluateTriadProviderQuotaHealth,
  resolveTriadQuotaProvider,
  type TriadProviderName,
  type TriadProviderQuotaHealth,
  type TriadQuotaHealthReason,
  type TriadQuotaRoleTier,
  type TriadQuotaRouterPolicy
} from './triad-quota-health'

export type TriadEvaluatedCandidate = {
  readonly agent: string
  readonly provider: TriadProviderName | null
  readonly health: TriadProviderQuotaHealth
}
export type TriadRoleCandidateDecision =
  | {
      readonly action: 'switch-same-provider-account' | 'switch-agent' | 'keep-current'
      readonly tier: TriadQuotaRoleTier
      readonly agent: string
      readonly provider: TriadProviderName | null
      readonly reason: TriadQuotaHealthReason
      readonly heterogeneousFallback: boolean
    }
  | {
      readonly action: 'halt-quota-exhausted'
      readonly tier: TriadQuotaRoleTier
      readonly reason: 'quota-exhausted'
      readonly evaluated: TriadEvaluatedCandidate[]
    }
export type TriadRoleCandidateInput = {
  tier: TriadQuotaRoleTier
  detectedAgents: readonly string[]
  rateLimits: RateLimitState
  policy?: TriadQuotaRouterPolicy
  currentAgent?: string
  sameProviderBackupCount?: number
  cooldownsByProvider?: Readonly<Record<string, number>>
  excludeAgent?: string
  preferHeterogeneousVerifier?: boolean
  forceSwitchCurrent?: boolean
  nowMs: number
}

export function decodeTriadQuotaRouterPolicy(
  raw: unknown
): TriadGuardResult<TriadQuotaRouterPolicy> {
  if (!isRecord(raw)) {
    return triadFail('invalid_quota_router_policy', 'Quota router policy must be an object.')
  }
  const plannerPool = decodeQuotaPool(raw.plannerPool, 'plannerPool', TRIAD_DEFAULT_PLANNER_POOL)
  const executorPool = decodeQuotaPool(
    raw.executorPool,
    'executorPool',
    TRIAD_DEFAULT_EXECUTOR_POOL
  )
  const currencyThresholds = decodeQuotaThresholds(raw.currencyThresholds)
  if (!plannerPool.ok) {
    return plannerPool
  }
  if (!executorPool.ok) {
    return executorPool
  }
  if (!currencyThresholds.ok) {
    return currencyThresholds
  }
  const minRemainingPercent = raw.minRemainingPercent ?? TRIAD_DEFAULT_MIN_REMAINING_PERCENT
  const cooldownMs = raw.cooldownMs ?? TRIAD_DEFAULT_QUOTA_COOLDOWN_MS
  if (
    typeof minRemainingPercent !== 'number' ||
    !Number.isFinite(minRemainingPercent) ||
    minRemainingPercent < 0 ||
    minRemainingPercent > 100
  ) {
    return triadFail('invalid_quota_router_policy', 'minRemainingPercent must be in [0, 100].')
  }
  if (typeof cooldownMs !== 'number' || !Number.isFinite(cooldownMs) || cooldownMs <= 0) {
    return triadFail('invalid_quota_router_policy', 'cooldownMs must be a positive finite number.')
  }
  return {
    ok: true,
    value: {
      plannerPool: plannerPool.value,
      executorPool: executorPool.value,
      currencyThresholds: currencyThresholds.value,
      minRemainingPercent,
      cooldownMs
    }
  }
}

export function selectTriadRoleCandidate(
  input: TriadRoleCandidateInput
): TriadRoleCandidateDecision {
  const policy = input.policy ?? TRIAD_DEFAULT_QUOTA_ROUTER_POLICY
  const detected = new Set(input.detectedAgents.map((id) => id.trim().toLowerCase()))
  const current = input.currentAgent?.trim().toLowerCase()
  const exclude = input.excludeAgent?.trim().toLowerCase()
  const excludeProvider = exclude ? resolveTriadQuotaProvider(exclude) : null
  const preferHetero = Boolean(input.preferHeterogeneousVerifier && exclude)
  const cooldowns = input.cooldownsByProvider ?? {}
  const healthOf = (provider: TriadProviderName | null) => {
    const key = provider ? TRIAD_PROVIDER_BY_ID.get(provider)?.stateKey : undefined
    return evaluateTriadProviderQuotaHealth(
      key ? input.rateLimits[key] : null,
      policy,
      provider ? cooldowns[provider] : undefined,
      input.nowMs
    )
  }
  const sameHarness = (agent: string, provider: TriadProviderName | null) =>
    Boolean(
      exclude && (agent === exclude || (excludeProvider !== null && provider === excludeProvider))
    )
  if (current && detected.has(current)) {
    const provider = resolveTriadQuotaProvider(current)
    const health = healthOf(provider)
    const canSame =
      (input.sameProviderBackupCount ?? 0) > 0 && (!preferHetero || !sameHarness(current, provider))
    if (canSame && (!health.healthy || input.forceSwitchCurrent)) {
      return {
        action: 'switch-same-provider-account',
        tier: input.tier,
        agent: current,
        provider,
        reason: health.reason,
        heterogeneousFallback: false
      }
    }
  }
  const evaluated = (input.tier === 'planner' ? policy.plannerPool : policy.executorPool)
    .map((raw) => raw.trim().toLowerCase())
    .filter((agent) => detected.has(agent) && !(input.forceSwitchCurrent && agent === current))
    .map((agent): TriadEvaluatedCandidate => {
      const provider = resolveTriadQuotaProvider(agent)
      return { agent, provider, health: healthOf(provider) }
    })
  const rank = (item: TriadEvaluatedCandidate): number =>
    (item.health.healthy ? 0 : item.health.reason === 'unknown' ? 1 : 4) +
    (preferHetero && sameHarness(item.agent, item.provider) ? 2 : 0)
  const picked = evaluated.filter((item) => rank(item) < 4).sort((a, b) => rank(a) - rank(b))[0]
  if (!picked) {
    return {
      action: 'halt-quota-exhausted',
      tier: input.tier,
      reason: 'quota-exhausted',
      evaluated
    }
  }
  return {
    action: picked.agent === current && !input.forceSwitchCurrent ? 'keep-current' : 'switch-agent',
    tier: input.tier,
    agent: picked.agent,
    provider: picked.provider,
    reason: picked.health.reason,
    heterogeneousFallback: preferHetero && sameHarness(picked.agent, picked.provider)
  }
}
