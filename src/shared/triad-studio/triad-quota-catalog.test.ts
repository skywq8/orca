import { describe, expect, it } from 'vitest'
import { formatPrepaidBalanceEntry } from '../agent-usage/display/prepaid-balance-format'
import { createEmptyRateLimitState } from '../agent-usage/rate-limits/rate-limit-state-factory'
import type {
  ProviderRateLimits,
  RateLimitState,
  RateLimitWindow
} from '../agent-usage/rate-limits/rate-limit-types'
import {
  TRIAD_ALL_QUOTA_PROVIDERS,
  hasQuotaProviderReading,
  isQuotaProviderConfigured,
  selectTriadQuotaItems
} from './triad-quota-catalog'
import type { TriadQuotaProviderCatalogEntry } from './triad-quota-catalog'

function reading(
  provider: ProviderRateLimits['provider'],
  overrides: Partial<ProviderRateLimits> = {}
): ProviderRateLimits {
  return {
    provider,
    session: null,
    weekly: null,
    updatedAt: 1_700_000_000_000,
    error: null,
    status: 'ok',
    ...overrides
  }
}

function quotaWindow(
  usedPercent: number,
  overrides: Partial<RateLimitWindow> = {}
): RateLimitWindow {
  return {
    usedPercent,
    windowMinutes: 300,
    resetsAt: null,
    resetDescription: null,
    ...overrides
  }
}

function catalogEntry(provider: ProviderRateLimits['provider']): TriadQuotaProviderCatalogEntry {
  const entry = TRIAD_ALL_QUOTA_PROVIDERS.find((item) => item.provider === provider)
  if (entry === undefined) {
    throw new Error(`Missing catalog entry for ${provider}`)
  }
  return entry
}

function selectOne(state: RateLimitState, provider: ProviderRateLimits['provider']) {
  const item = selectTriadQuotaItems(state).find((candidate) => candidate.provider === provider)
  if (item === undefined) {
    throw new Error(`Missing selected quota item for ${provider}`)
  }
  return item
}

describe('TRIAD_ALL_QUOTA_PROVIDERS', () => {
  it('covers all 14 native providers with unique ids, short codes, state keys, and configured flags', () => {
    const expectedProviders: ProviderRateLimits['provider'][] = [
      'antigravity',
      'claude',
      'codex',
      'deepseek',
      'zcode',
      'kimi',
      'gemini',
      'minimax',
      'copilot',
      'cursor',
      'grok',
      'opencode-go',
      'muse',
      'mistral-vibe'
    ]
    expect(TRIAD_ALL_QUOTA_PROVIDERS).toHaveLength(14)
    expect(TRIAD_ALL_QUOTA_PROVIDERS.map((entry) => entry.provider)).toEqual(expectedProviders)
    expect(TRIAD_ALL_QUOTA_PROVIDERS.map((entry) => entry.shortCode)).toEqual([
      'AG',
      'CL',
      'CX',
      'DS',
      'ZC',
      'KM',
      'GM',
      'MM',
      'CP',
      'CR',
      'GK',
      'OG',
      'MS',
      'MV'
    ])
    expect(new Set(TRIAD_ALL_QUOTA_PROVIDERS.map((entry) => entry.shortCode)).size).toBe(14)
    expect(TRIAD_ALL_QUOTA_PROVIDERS.map((entry) => entry.stateKey)).toEqual([
      'antigravity',
      'claude',
      'codex',
      'deepseek',
      'zcode',
      'kimi',
      'gemini',
      'minimax',
      'copilot',
      'cursor',
      'grok',
      'opencodeGo',
      'muse',
      'mistralVibe'
    ])
    expect(new Set(TRIAD_ALL_QUOTA_PROVIDERS.map((entry) => entry.stateKey)).size).toBe(14)
    expect(new Set(TRIAD_ALL_QUOTA_PROVIDERS.map((entry) => entry.label)).size).toBe(14)
    expect(new Set(TRIAD_ALL_QUOTA_PROVIDERS.flatMap((entry) => entry.configuredKeys))).toEqual(
      new Set([
        'minimaxCookieConfigured',
        'minimaxApiKeyConfigured',
        'opencodeGoApiKeyConfigured',
        'grokAuthConfigured',
        'cursorAuthConfigured',
        'copilotAuthConfigured',
        'zcodePlanApiKeyConfigured',
        'deepseekApiKeyConfigured'
      ])
    )
  })
})

describe('quota visibility', () => {
  it('hides unconfigured, unavailable, and no-data placeholders by default', () => {
    expect(selectTriadQuotaItems(createEmptyRateLimitState())).toEqual([])
    const hiddenCases: [string, RateLimitState][] = [
      [
        'providerDisabledUsageSnapshot',
        createEmptyRateLimitState({
          gemini: reading('gemini', { status: 'unavailable', updatedAt: 0, error: null })
        })
      ],
      [
        'missing-credentials',
        createEmptyRateLimitState({
          claude: reading('claude', {
            status: 'error',
            error: 'No credentials',
            usageMetadata: { failureKind: 'missing-credentials' }
          })
        })
      ],
      [
        'cli-unavailable',
        createEmptyRateLimitState({
          copilot: reading('copilot', {
            status: 'error',
            error: 'gh missing',
            usageMetadata: { failureKind: 'cli-unavailable' }
          })
        })
      ],
      [
        'no-data-fetching',
        createEmptyRateLimitState({
          codex: reading('codex', { status: 'fetching' })
        })
      ],
      [
        'idle',
        createEmptyRateLimitState({
          kimi: reading('kimi', { status: 'idle' })
        })
      ],
      [
        'mistral-keychain-unavailable-without-source',
        createEmptyRateLimitState({
          mistralVibe: reading('mistral-vibe', {
            status: 'error',
            error: 'Keychain locked',
            usageMetadata: { failureKind: 'keychain-unavailable' }
          })
        })
      ]
    ]
    for (const [name, state] of hiddenCases) {
      expect(selectTriadQuotaItems(state), name).toEqual([])
    }
  })

  it('returns all 14 entries with showAll and marks missing readings as not configured', () => {
    const items = selectTriadQuotaItems(createEmptyRateLimitState(), { showAll: true })
    expect(items).toHaveLength(14)
    expect(items.map((item) => item.provider)).toEqual(
      TRIAD_ALL_QUOTA_PROVIDERS.map((entry) => entry.provider)
    )
    for (const item of items) {
      expect(item.status).toBe('not-configured')
      expect(item.displayText).toBe('—')
      expect(item.detail).toBe('Not configured')
      expect(item.usedPercent).toBeNull()
      expect(item.resetsAt).toBeNull()
      expect(item.configured).toBe(false)
      expect(item.hasReading).toBe(false)
      expect(item.balanceSummaryText).toBeUndefined()
    }
  })

  it('treats non-empty account arrays as configured providers', () => {
    const antigravity = createEmptyRateLimitState({
      antigravityAccounts: [{ accountId: 'ag-1', email: null, active: true, rateLimits: null }]
    })
    const claude = createEmptyRateLimitState({
      inactiveClaudeAccounts: [
        { accountId: 'cl-1', rateLimits: null, updatedAt: 0, isFetching: false }
      ]
    })
    const codex = createEmptyRateLimitState({
      inactiveCodexAccounts: [
        { accountId: 'cx-1', rateLimits: null, updatedAt: 0, isFetching: false }
      ]
    })
    expect(isQuotaProviderConfigured(antigravity, catalogEntry('antigravity'))).toBe(true)
    expect(isQuotaProviderConfigured(claude, catalogEntry('claude'))).toBe(true)
    expect(isQuotaProviderConfigured(codex, catalogEntry('codex'))).toBe(true)
    expect(
      isQuotaProviderConfigured(createEmptyRateLimitState(), catalogEntry('antigravity'))
    ).toBe(false)
    expect(isQuotaProviderConfigured(createEmptyRateLimitState(), catalogEntry('claude'))).toBe(
      false
    )
    expect(isQuotaProviderConfigured(createEmptyRateLimitState(), catalogEntry('codex'))).toBe(
      false
    )
    const antigravityItem = selectOne(antigravity, 'antigravity')
    expect(antigravityItem.configured).toBe(true)
    expect(antigravityItem.hasReading).toBe(false)
    expect(antigravityItem.status).toBe('not-configured')
    expect(antigravityItem.displayText).toBe('—')
    expect(selectOne(claude, 'claude').configured).toBe(true)
    expect(selectOne(codex, 'codex').configured).toBe(true)
    expect(selectTriadQuotaItems(antigravity).map((item) => item.provider)).toEqual(['antigravity'])
  })

  it('honors all eight configured flags through catalog entries', () => {
    type FlagKey =
      | 'minimaxCookieConfigured'
      | 'minimaxApiKeyConfigured'
      | 'opencodeGoApiKeyConfigured'
      | 'grokAuthConfigured'
      | 'cursorAuthConfigured'
      | 'copilotAuthConfigured'
      | 'zcodePlanApiKeyConfigured'
      | 'deepseekApiKeyConfigured'
    const cases: readonly [FlagKey, ProviderRateLimits['provider']][] = [
      ['minimaxCookieConfigured', 'minimax'],
      ['minimaxApiKeyConfigured', 'minimax'],
      ['opencodeGoApiKeyConfigured', 'opencode-go'],
      ['grokAuthConfigured', 'grok'],
      ['cursorAuthConfigured', 'cursor'],
      ['copilotAuthConfigured', 'copilot'],
      ['zcodePlanApiKeyConfigured', 'zcode'],
      ['deepseekApiKeyConfigured', 'deepseek']
    ]
    for (const [flag, provider] of cases) {
      const state = createEmptyRateLimitState()
      state[flag] = true
      expect(isQuotaProviderConfigured(state, catalogEntry(provider)), flag).toBe(true)
      const item = selectOne(state, provider)
      expect(item.configured).toBe(true)
      expect(item.hasReading).toBe(false)
      expect(item.status).toBe('not-configured')
      expect(selectTriadQuotaItems(state).map((selected) => selected.provider)).toEqual([provider])
    }
  })

  it('keeps readings visible through Orca usage, spend, and billing signals', () => {
    const fable = reading('claude', {
      status: 'fetching',
      fableWeekly: quotaWindow(33, { windowMinutes: 10_080, resetsAt: 123 })
    })
    expect(hasQuotaProviderReading(fable)).toBe(true)
    const fableItem = selectOne(createEmptyRateLimitState({ claude: fable }), 'claude')
    expect(fableItem.configured).toBe(false)
    expect(fableItem.hasReading).toBe(true)
    expect(fableItem.status).toBe('fetching')
    expect(fableItem.usedPercent).toBe(33)
    expect(fableItem.displayText).toBe('33%')
    expect(fableItem.resetsAt).toBe(123)

    const spendOnly = reading('codex', {
      status: 'fetching',
      extraUsage: {
        unit: 'currency',
        enabled: true,
        disabledReason: null,
        resetsAt: null,
        balance: null,
        currencyCode: 'USD',
        spent: 12.5,
        spendLimit: null,
        spentPercent: null
      }
    })
    expect(hasQuotaProviderReading(spendOnly)).toBe(true)
    const spendItem = selectOne(createEmptyRateLimitState({ codex: spendOnly }), 'codex')
    expect(spendItem.configured).toBe(false)
    expect(spendItem.hasReading).toBe(true)
    expect(spendItem.status).toBe('fetching')
    expect(spendItem.usedPercent).toBeNull()
    expect(spendItem.displayText).toBe('···')
    expect(spendItem.detail).toBe('Refreshing quota reading')

    const apiSpend = reading('muse', {
      status: 'unavailable',
      apiSpend: {
        day: '2026-12-24',
        costUsd: 1.5,
        partlyUnpriced: false,
        tokens: 1200,
        pricesKnown: true
      }
    })
    expect(hasQuotaProviderReading(apiSpend)).toBe(true)
    const apiSpendItem = selectOne(createEmptyRateLimitState({ muse: apiSpend }), 'muse')
    expect(apiSpendItem.configured).toBe(false)
    expect(apiSpendItem.hasReading).toBe(true)
    expect(apiSpendItem.status).toBe('unavailable')
    expect(apiSpendItem.displayText).toBe('—')

    const chatBilled = reading('antigravity', {
      status: 'unavailable',
      usageMetadata: { chatBilledMethod: 'gemini-api-key' }
    })
    expect(hasQuotaProviderReading(chatBilled)).toBe(true)
    const chatBilledItem = selectOne(
      createEmptyRateLimitState({ antigravity: chatBilled }),
      'antigravity'
    )
    expect(chatBilledItem.configured).toBe(false)
    expect(chatBilledItem.hasReading).toBe(true)
    expect(chatBilledItem.status).toBe('unavailable')
    expect(chatBilledItem.displayText).toBe('—')
  })

  it('keeps configured providers visible through no-data fetching and transient errors', () => {
    const configuredFetching = createEmptyRateLimitState({
      minimaxCookieConfigured: true,
      minimax: reading('minimax', { status: 'fetching' })
    })
    expect(hasQuotaProviderReading(configuredFetching.minimax)).toBe(false)
    const configuredItem = selectOne(configuredFetching, 'minimax')
    expect(configuredItem.configured).toBe(true)
    expect(configuredItem.hasReading).toBe(false)
    expect(configuredItem.status).toBe('fetching')
    expect(configuredItem.displayText).toBe('···')
    expect(configuredItem.detail).toBe('Refreshing quota reading')

    const transient = createEmptyRateLimitState({
      gemini: reading('gemini', {
        status: 'error',
        error: 'Temporary network failure',
        usageMetadata: { failureKind: 'network' }
      })
    })
    expect(hasQuotaProviderReading(transient.gemini)).toBe(true)
    const transientItem = selectOne(transient, 'gemini')
    expect(transientItem.configured).toBe(false)
    expect(transientItem.hasReading).toBe(true)
    expect(transientItem.status).toBe('error')
    expect(transientItem.displayText).toBe('!')
    expect(transientItem.detail).toBe('Temporary network failure')

    const sourcedMistral = createEmptyRateLimitState({
      mistralVibe: reading('mistral-vibe', {
        status: 'error',
        error: 'Keychain locked',
        usageMetadata: { failureKind: 'keychain-unavailable', credentialSource: 'keychain' }
      })
    })
    expect(hasQuotaProviderReading(sourcedMistral.mistralVibe)).toBe(true)
    expect(selectOne(sourcedMistral, 'mistral-vibe').status).toBe('error')
    expect(hasQuotaProviderReading(null)).toBe(false)
  })
})

describe('quota display text', () => {
  it('shows DeepSeek prepaid balances directly including zeroed unavailable balances', () => {
    const entries = [
      { currencyCode: 'USD', total: 4.2, granted: 0.2, toppedUp: 4 },
      { currencyCode: 'CNY', total: 12.5, granted: 0, toppedUp: 12.5 }
    ]
    const funded = reading('deepseek', { prepaidBalance: { available: true, entries } })
    expect(hasQuotaProviderReading(funded)).toBe(true)
    const fundedItem = selectOne(createEmptyRateLimitState({ deepseek: funded }), 'deepseek')
    expect(fundedItem.status).toBe('ok')
    expect(fundedItem.configured).toBe(false)
    expect(fundedItem.hasReading).toBe(true)
    expect(fundedItem.usedPercent).toBeNull()
    expect(fundedItem.displayText).toBe(formatPrepaidBalanceEntry(entries[0]))
    expect(fundedItem.balanceSummaryText).toBe(
      `${formatPrepaidBalanceEntry(entries[0])} · ${formatPrepaidBalanceEntry(entries[1])}`
    )
    expect(fundedItem.detail).not.toContain('unavailable')

    const zeroEntries = [{ currencyCode: 'USD', total: 0, granted: 0, toppedUp: 0 }]
    const zeroed = reading('deepseek', {
      prepaidBalance: { available: false, entries: zeroEntries }
    })
    expect(hasQuotaProviderReading(zeroed)).toBe(true)
    const zeroItem = selectOne(createEmptyRateLimitState({ deepseek: zeroed }), 'deepseek')
    expect(zeroItem.status).toBe('ok')
    expect(zeroItem.configured).toBe(false)
    expect(zeroItem.hasReading).toBe(true)
    expect(zeroItem.usedPercent).toBeNull()
    expect(zeroItem.displayText).toBe(formatPrepaidBalanceEntry(zeroEntries[0]))
    expect(zeroItem.balanceSummaryText).toBe(formatPrepaidBalanceEntry(zeroEntries[0]))
    expect(zeroItem.detail).toContain('Balance unavailable')
  })

  it('renders subscription percentages and error markers', () => {
    const claude = reading('claude', {
      session: quotaWindow(42, { resetsAt: 777, resetDescription: '2:30 PM' })
    })
    const claudeItem = selectOne(createEmptyRateLimitState({ claude }), 'claude')
    expect(claudeItem.status).toBe('ok')
    expect(claudeItem.usedPercent).toBe(42)
    expect(claudeItem.displayText).toBe('42%')
    expect(claudeItem.detail).toBe('2:30 PM')
    expect(claudeItem.resetsAt).toBe(777)
    expect(claudeItem.balanceSummaryText).toBeUndefined()

    const failing = reading('gemini', {
      status: 'error',
      error: 'Network down',
      usageMetadata: { failureKind: 'network' }
    })
    const failingItem = selectOne(createEmptyRateLimitState({ gemini: failing }), 'gemini')
    expect(failingItem.status).toBe('error')
    expect(failingItem.usedPercent).toBeNull()
    expect(failingItem.displayText).toBe('!')
    expect(failingItem.detail).toBe('Network down')
    expect(failingItem.hasReading).toBe(true)
  })
})
