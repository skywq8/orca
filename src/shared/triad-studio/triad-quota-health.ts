import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../agent-usage/rate-limits/rate-limit-types'
import { isRecord, triadFail } from './triad-guards'
import { TRIAD_ALL_QUOTA_PROVIDERS } from './triad-quota-catalog'
import { mapRateLimitToTriadQuotaSummary } from './triad-quota-mapper'
import type { TriadGuardResult } from './triad-types'

export type TriadQuotaRoleTier = 'planner' | 'executor'
export type TriadProviderName = ProviderRateLimits['provider']
export type TriadQuotaHealthReason =
  | 'ok'
  | 'cooldown'
  | 'low-balance'
  | 'low-remaining-percent'
  | 'error'
  | 'not-configured'
  | 'unavailable'
  | 'unknown'

export type TriadQuotaRouterPolicy = {
  readonly plannerPool: readonly string[]
  readonly executorPool: readonly string[]
  readonly currencyThresholds: Readonly<Record<string, number>>
  readonly minRemainingPercent: number
  readonly cooldownMs: number
}

export type TriadProviderQuotaHealth = {
  readonly healthy: boolean
  readonly reason: TriadQuotaHealthReason
  readonly remainingPercent: number | null
  readonly lowestBalance?: {
    readonly currencyCode: string
    readonly total: number
    readonly threshold: number
  }
}

export const TRIAD_DEFAULT_PLANNER_POOL = ['claude', 'codex', 'antigravity', 'deepseek'] as const
export const TRIAD_DEFAULT_EXECUTOR_POOL = ['dsh', 'deepseek', 'zcode', 'kimi'] as const
export const TRIAD_DEFAULT_BALANCE_THRESHOLDS: Readonly<Record<string, number>> = {
  CNY: 2,
  USD: 0.3
}
export const TRIAD_DEFAULT_MIN_REMAINING_PERCENT = 10
export const TRIAD_DEFAULT_QUOTA_COOLDOWN_MS = 15 * 60 * 1000
export const TRIAD_DEFAULT_QUOTA_ROUTER_POLICY: TriadQuotaRouterPolicy = {
  plannerPool: TRIAD_DEFAULT_PLANNER_POOL,
  executorPool: TRIAD_DEFAULT_EXECUTOR_POOL,
  currencyThresholds: TRIAD_DEFAULT_BALANCE_THRESHOLDS,
  minRemainingPercent: TRIAD_DEFAULT_MIN_REMAINING_PERCENT,
  cooldownMs: TRIAD_DEFAULT_QUOTA_COOLDOWN_MS
}

export const TRIAD_PROVIDER_BY_ID = new Map<string, (typeof TRIAD_ALL_QUOTA_PROVIDERS)[number]>(
  TRIAD_ALL_QUOTA_PROVIDERS.map((entry) => [entry.provider, entry])
)

export const resolveTriadQuotaProvider = (agent: string): TriadProviderName | null => {
  const id = agent.trim().toLowerCase()
  return TRIAD_PROVIDER_BY_ID.get(id === 'dsh' ? 'deepseek' : id)?.provider ?? null
}

export function decodeQuotaPool(
  raw: unknown,
  key: string,
  fallback: readonly string[]
): TriadGuardResult<string[]> {
  if (raw === undefined) {
    return { ok: true, value: [...fallback] }
  }
  if (!Array.isArray(raw)) {
    return triadFail('invalid_quota_router_policy', `${key} must be an array.`)
  }
  const seen = new Set<string>()
  for (const item of raw) {
    if (typeof item !== 'string' || !item.trim()) {
      return triadFail('invalid_quota_router_policy', `${key} entries must be non-empty strings.`)
    }
    seen.add(item.trim().toLowerCase())
  }
  return seen.size === 0
    ? triadFail('invalid_quota_router_policy', `${key} must not be empty.`)
    : { ok: true, value: [...seen] }
}

export function decodeQuotaThresholds(raw: unknown): TriadGuardResult<Record<string, number>> {
  if (raw === undefined) {
    return { ok: true, value: { ...TRIAD_DEFAULT_BALANCE_THRESHOLDS } }
  }
  if (!isRecord(raw)) {
    return triadFail('invalid_quota_router_policy', 'currencyThresholds must be an object.')
  }
  const out: Record<string, number> = {}
  for (const [code, value] of Object.entries(raw)) {
    const k = code.trim().toUpperCase()
    if (!k || typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      return triadFail('invalid_quota_router_policy', `Invalid balance threshold for ${code}.`)
    }
    out[k] = value
  }
  return { ok: true, value: out }
}

function readExactRemainingPercent(
  reading: ProviderRateLimits
): { invalid: true } | { invalid: false; value: number | null } {
  const windows: (RateLimitWindow | null | undefined)[] = [
    reading.session,
    reading.weekly,
    reading.fableWeekly,
    reading.monthly,
    ...(reading.buckets ?? [])
  ]
  let highest: number | null = null
  for (const w of windows) {
    if (!w) {
      continue
    }
    if (!Number.isFinite(w.usedPercent)) {
      return { invalid: true }
    }
    if (highest === null || w.usedPercent > highest) {
      highest = w.usedPercent
    }
  }
  return {
    invalid: false,
    value: highest === null ? null : Math.max(0, Math.min(100, 100 - highest))
  }
}

function checkLowBalance(
  reading: ProviderRateLimits,
  thresholds: Readonly<Record<string, number>>
): { low: boolean; lowestBalance?: TriadProviderQuotaHealth['lowestBalance'] } {
  const match = (currencyCode: string, total: number) => {
    const code = currencyCode.trim().toUpperCase()
    const threshold = thresholds[code]
    return threshold !== undefined && Number.isFinite(total) && total <= threshold
      ? { currencyCode: code, total, threshold }
      : undefined
  }
  const prepaid = reading.prepaidBalance
  if (prepaid) {
    for (const entry of prepaid.entries) {
      const hit = match(entry.currencyCode, entry.total)
      if (hit) {
        return { low: true, lowestBalance: hit }
      }
    }
    if (!prepaid.available) {
      return { low: true }
    }
  }
  const extra = reading.extraUsage
  const extraHit =
    extra?.enabled === true && extra.unit === 'currency' && extra.balance !== null
      ? match(extra.currencyCode, extra.balance)
      : undefined
  return extraHit ? { low: true, lowestBalance: extraHit } : { low: false }
}

export function evaluateTriadProviderQuotaHealth(
  reading: ProviderRateLimits | null | undefined,
  policy: TriadQuotaRouterPolicy,
  cooldownUntilMs: number | undefined,
  nowMs: number
): TriadProviderQuotaHealth {
  if (cooldownUntilMs !== undefined && cooldownUntilMs > nowMs) {
    return { healthy: false, reason: 'cooldown', remainingPercent: null }
  }
  if (!reading || reading.status === 'idle' || reading.status === 'fetching') {
    return { healthy: false, reason: 'unknown', remainingPercent: null }
  }
  const exact = readExactRemainingPercent(reading)
  if (exact.invalid) {
    return { healthy: false, reason: 'unknown', remainingPercent: null }
  }
  const summary = mapRateLimitToTriadQuotaSummary({ ...reading })
  const balance = checkLowBalance(reading, policy.currencyThresholds)
  if (balance.low) {
    return {
      healthy: false,
      reason: 'low-balance',
      remainingPercent: exact.value,
      ...(balance.lowestBalance ? { lowestBalance: balance.lowestBalance } : {})
    }
  }
  if (exact.value !== null && exact.value <= policy.minRemainingPercent) {
    return { healthy: false, reason: 'low-remaining-percent', remainingPercent: exact.value }
  }
  if (summary.status === 'not-configured' || summary.status === 'error') {
    return { healthy: false, reason: summary.status, remainingPercent: exact.value }
  }
  if (reading.status === 'unavailable' || summary.status === 'unavailable') {
    return { healthy: false, reason: 'unknown', remainingPercent: exact.value }
  }
  const ok = summary.status === 'ok'
  return { healthy: ok, reason: ok ? 'ok' : 'unknown', remainingPercent: exact.value }
}
