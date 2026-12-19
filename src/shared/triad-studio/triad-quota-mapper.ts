import type {
  AntigravityChatBilledMethod,
  OwnerNotSetUpPlaceholder,
  PrepaidAccountBalance,
  ProviderApiSpend,
  ProviderRateLimits,
  ProviderRateLimitStatus,
  RateLimitWindow,
  UsageRateLimitFailureKind
} from '../agent-usage/rate-limits/rate-limit-types'
import type { TriadQuotaSummary } from './triad-types'

export type TriadQuotaMapperInput = {
  provider: ProviderRateLimits['provider'] | (string & {})
  status: ProviderRateLimitStatus
  session?: RateLimitWindow | null
  weekly?: RateLimitWindow | null
  fableWeekly?: RateLimitWindow | null
  monthly?: RateLimitWindow | null
  buckets?: readonly RateLimitWindow[]
  prepaidBalance?: PrepaidAccountBalance | null
  apiSpend?: ProviderApiSpend | null
  apiKeyBilling?: boolean
  chatBilledMethod?: AntigravityChatBilledMethod
  error?: string | null
  failureKind?: UsageRateLimitFailureKind
  ownerPlaceholder?: OwnerNotSetUpPlaceholder
  unsupportedUsage?: boolean
  usageMetadata?: ProviderRateLimits['usageMetadata']
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) {
    return 0
  }
  return Math.max(0, Math.min(100, Math.round(value)))
}

function pickHighestWindow(input: TriadQuotaMapperInput): RateLimitWindow | null {
  const candidates: RateLimitWindow[] = []
  for (const window of [input.session, input.weekly, input.fableWeekly, input.monthly]) {
    if (window) {
      candidates.push(window)
    }
  }
  if (input.buckets) {
    for (const bucket of input.buckets) {
      candidates.push(bucket)
    }
  }
  if (candidates.length === 0) {
    return null
  }
  let highest = candidates[0]
  for (let i = 1; i < candidates.length; i++) {
    if (candidates[i].usedPercent > highest.usedPercent) {
      highest = candidates[i]
    }
  }
  return highest
}

function formatPrepaidBalance(
  balance: PrepaidAccountBalance | null | undefined
): string | undefined {
  if (!balance?.available || balance.entries.length === 0) {
    return undefined
  }
  const primary = balance.entries[0]
  return `${primary.currencyCode} ${primary.total.toFixed(2)}`
}

function formatBillingDetail(
  apiKeyBilling: boolean | undefined,
  chatBilledMethod: AntigravityChatBilledMethod | undefined,
  apiSpend: ProviderApiSpend | null | undefined
): string | undefined {
  if (apiKeyBilling && apiSpend && apiSpend.costUsd !== null && Number.isFinite(apiSpend.costUsd)) {
    return `API billing · $${apiSpend.costUsd.toFixed(2)} today`
  }
  if (chatBilledMethod) {
    return `Billed via ${chatBilledMethod}`
  }
  if (apiKeyBilling) {
    return 'API key billing'
  }
  return undefined
}

export function mapRateLimitToTriadQuotaSummary(input: TriadQuotaMapperInput): TriadQuotaSummary {
  const failureKind = input.failureKind ?? input.usageMetadata?.failureKind
  const ownerPlaceholder = input.ownerPlaceholder ?? input.usageMetadata?.ownerNotSetUp
  const unsupportedUsage = input.unsupportedUsage ?? input.usageMetadata?.unsupportedUsage
  const apiKeyBilling = input.apiKeyBilling ?? input.usageMetadata?.apiKeyBilling
  const chatBilledMethod = input.chatBilledMethod ?? input.usageMetadata?.chatBilledMethod
  const highest = pickHighestWindow(input)
  const prepaidBalanceText = formatPrepaidBalance(input.prepaidBalance)
  const usedPercent = highest ? clampPercent(highest.usedPercent) : null
  const resetsAt = highest?.resetsAt ?? null

  if (input.status === 'fetching') {
    return {
      provider: input.provider,
      status: 'fetching',
      usedPercent,
      resetsAt,
      detail: 'Refreshing quota reading',
      ...(prepaidBalanceText ? { prepaidBalanceText } : {})
    }
  }

  if (
    ownerPlaceholder ||
    (input.status !== 'ok' &&
      (failureKind === 'missing-credentials' || failureKind === 'no-subscription'))
  ) {
    return {
      provider: input.provider,
      status: 'not-configured',
      usedPercent: null,
      resetsAt: null,
      detail: ownerPlaceholder
        ? `${ownerPlaceholder.ownerLabel} not configured`
        : (input.error ?? failureKind ?? 'Not configured')
    }
  }

  if (
    input.status === 'unavailable' ||
    unsupportedUsage === true ||
    (input.status !== 'ok' &&
      (failureKind === 'usage-unavailable' || failureKind === 'cli-unavailable'))
  ) {
    return {
      provider: input.provider,
      status: 'unavailable',
      usedPercent: null,
      resetsAt: null,
      detail: input.error ?? failureKind ?? 'Quota unavailable'
    }
  }

  if (input.status === 'ok') {
    const billingDetail = formatBillingDetail(apiKeyBilling, chatBilledMethod, input.apiSpend)
    const detail = prepaidBalanceText
      ? `Balance ${prepaidBalanceText}`
      : highest
        ? (highest.resetDescription ?? `${usedPercent ?? 0}% used`)
        : (billingDetail ?? 'Quota available')
    return {
      provider: input.provider,
      status: 'ok',
      usedPercent,
      resetsAt,
      detail,
      ...(prepaidBalanceText ? { prepaidBalanceText } : {})
    }
  }

  if (input.status === 'error' || failureKind !== undefined) {
    return {
      provider: input.provider,
      status: 'error',
      usedPercent,
      resetsAt,
      detail: input.error ?? failureKind ?? 'Failed to read quota',
      ...(prepaidBalanceText ? { prepaidBalanceText } : {})
    }
  }

  return {
    provider: input.provider,
    status: 'unavailable',
    usedPercent: null,
    resetsAt: null,
    detail: 'No quota reading yet'
  }
}
