import {
  formatPrepaidBalanceEntry,
  formatPrepaidBalanceSummary
} from '../agent-usage/display/prepaid-balance-format'
import { hasUsageData } from '../agent-usage/display/usage-provider-windows'
import type {
  ProviderRateLimits,
  RateLimitState
} from '../agent-usage/rate-limits/rate-limit-types'
import { mapRateLimitToTriadQuotaSummary } from './triad-quota-mapper'
import type { TriadQuotaBadgeStatus } from './triad-types'

export type TriadQuotaStateKey =
  | 'antigravity'
  | 'claude'
  | 'codex'
  | 'deepseek'
  | 'zcode'
  | 'kimi'
  | 'gemini'
  | 'minimax'
  | 'copilot'
  | 'cursor'
  | 'grok'
  | 'opencodeGo'
  | 'muse'
  | 'mistralVibe'

type TriadQuotaConfiguredKey =
  | 'minimaxCookieConfigured'
  | 'minimaxApiKeyConfigured'
  | 'opencodeGoApiKeyConfigured'
  | 'grokAuthConfigured'
  | 'cursorAuthConfigured'
  | 'copilotAuthConfigured'
  | 'zcodePlanApiKeyConfigured'
  | 'deepseekApiKeyConfigured'

export type TriadQuotaProviderCatalogEntry = {
  provider: ProviderRateLimits['provider']
  shortCode: string
  label: string
  stateKey: TriadQuotaStateKey
  configuredKeys: readonly TriadQuotaConfiguredKey[]
}

const quotaProvider = (
  provider: ProviderRateLimits['provider'],
  shortCode: string,
  label: string,
  stateKey: TriadQuotaStateKey,
  configuredKeys: readonly TriadQuotaConfiguredKey[] = []
): TriadQuotaProviderCatalogEntry => ({ provider, shortCode, label, stateKey, configuredKeys })

export const TRIAD_ALL_QUOTA_PROVIDERS: readonly TriadQuotaProviderCatalogEntry[] = [
  quotaProvider('antigravity', 'AG', 'Antigravity', 'antigravity'),
  quotaProvider('claude', 'CL', 'Claude', 'claude'),
  quotaProvider('codex', 'CX', 'Codex', 'codex'),
  quotaProvider('deepseek', 'DS', 'DeepSeek', 'deepseek', ['deepseekApiKeyConfigured']),
  quotaProvider('zcode', 'ZC', 'ZCode', 'zcode', ['zcodePlanApiKeyConfigured']),
  quotaProvider('kimi', 'KM', 'Kimi', 'kimi'),
  quotaProvider('gemini', 'GM', 'Gemini', 'gemini'),
  quotaProvider('minimax', 'MM', 'MiniMax', 'minimax', [
    'minimaxCookieConfigured',
    'minimaxApiKeyConfigured'
  ]),
  quotaProvider('copilot', 'CP', 'Copilot', 'copilot', ['copilotAuthConfigured']),
  quotaProvider('cursor', 'CR', 'Cursor', 'cursor', ['cursorAuthConfigured']),
  quotaProvider('grok', 'GK', 'Grok', 'grok', ['grokAuthConfigured']),
  quotaProvider('opencode-go', 'OG', 'OpenCode Go', 'opencodeGo', ['opencodeGoApiKeyConfigured']),
  quotaProvider('muse', 'MS', 'Muse', 'muse'),
  quotaProvider('mistral-vibe', 'MV', 'Mistral Vibe', 'mistralVibe')
]

export type TriadQuotaRibbonItem = {
  provider: ProviderRateLimits['provider']
  shortCode: string
  label: string
  stateKey: TriadQuotaStateKey
  status: TriadQuotaBadgeStatus
  usedPercent: number | null
  displayText: string
  detail: string
  balanceSummaryText?: string
  resetsAt: number | null
  configured: boolean
  hasReading: boolean
}

export function isQuotaProviderConfigured(
  rateLimits: RateLimitState,
  entry: TriadQuotaProviderCatalogEntry
): boolean {
  if (entry.configuredKeys.some((key) => rateLimits[key] === true)) {
    return true
  }
  if (entry.provider === 'antigravity') {
    return (rateLimits.antigravityAccounts?.length ?? 0) > 0
  }
  if (entry.provider === 'claude') {
    return rateLimits.inactiveClaudeAccounts.length > 0
  }
  if (entry.provider === 'codex') {
    return rateLimits.inactiveCodexAccounts.length > 0
  }
  return false
}

export function hasQuotaProviderReading(reading: ProviderRateLimits | null): boolean {
  if (reading === null || reading.status === 'idle') {
    return false
  }
  if (
    hasUsageData(reading) ||
    Boolean(reading.apiSpend) ||
    Boolean(reading.usageMetadata?.chatBilledMethod)
  ) {
    return true
  }
  const summary = mapRateLimitToTriadQuotaSummary({ ...reading })
  if (summary.status === 'not-configured' || summary.status === 'unavailable') {
    return false
  }
  if (summary.status === 'fetching') {
    return false
  }
  if (
    reading.provider === 'mistral-vibe' &&
    reading.usageMetadata?.failureKind === 'keychain-unavailable' &&
    !reading.usageMetadata.credentialSource
  ) {
    return false
  }
  return true
}

function quotaFallbackText(status: TriadQuotaBadgeStatus): string {
  switch (status) {
    case 'fetching':
      return '···'
    case 'error':
      return '!'
    case 'ok':
    case 'unavailable':
    case 'not-configured':
      return '—'
  }
}

export function selectTriadQuotaItems(
  rateLimits: RateLimitState,
  options?: { showAll?: boolean }
): TriadQuotaRibbonItem[] {
  const includeAll = options?.showAll === true
  const items: TriadQuotaRibbonItem[] = []
  for (const entry of TRIAD_ALL_QUOTA_PROVIDERS) {
    const reading = rateLimits[entry.stateKey]
    const configured = isQuotaProviderConfigured(rateLimits, entry)
    const hasReading = hasQuotaProviderReading(reading)
    if (!includeAll && !configured && !hasReading) {
      continue
    }
    const base = {
      provider: entry.provider,
      shortCode: entry.shortCode,
      label: entry.label,
      stateKey: entry.stateKey,
      configured,
      hasReading
    }
    if (reading === null) {
      items.push({
        ...base,
        status: 'not-configured',
        usedPercent: null,
        displayText: '—',
        detail: 'Not configured',
        resetsAt: null
      })
      continue
    }
    const summary = mapRateLimitToTriadQuotaSummary({ ...reading })
    let displayText: string
    let detail = summary.detail
    let balanceSummaryText: string | undefined
    const prepaid = reading.prepaidBalance
    if (prepaid !== undefined && prepaid !== null && prepaid.entries.length > 0) {
      displayText = formatPrepaidBalanceEntry(prepaid.entries[0])
      balanceSummaryText = formatPrepaidBalanceSummary(prepaid)
      if (prepaid.available === false) {
        detail = `${summary.detail} · Balance unavailable`
      }
    } else if (summary.usedPercent !== null) {
      displayText = `${summary.usedPercent}%`
    } else {
      displayText = quotaFallbackText(summary.status)
    }
    items.push({
      ...base,
      status: summary.status,
      usedPercent: summary.usedPercent,
      displayText,
      detail,
      ...(balanceSummaryText !== undefined ? { balanceSummaryText } : {}),
      resetsAt: summary.resetsAt
    })
  }
  return items
}
