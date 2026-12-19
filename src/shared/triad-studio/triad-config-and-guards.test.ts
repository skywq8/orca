import { describe, expect, it } from 'vitest'
import {
  buildRecommendedRoleConfig,
  createDefaultTriadConfig,
  parseTriadPersistedConfig,
  serializeTriadPersistedConfig
} from './triad-config-codec'
import {
  assertTriadTrustedSender,
  TriadUnauthorizedSenderError,
  validateTriadCleanupWorktreeInput,
  validateTriadStartArenaInput
} from './triad-ipc-guard'
import { createArenaRun, selectArenaWinner } from './triad-orchestration-state'
import { mapRateLimitToTriadQuotaSummary } from './triad-quota-mapper'
import type { TriadPersistedConfig, TriadRunRecord } from './triad-types'

function buildDecidedArenaRun(): TriadRunRecord {
  const created = createArenaRun({
    id: 'r1',
    projectId: 'p1',
    workspaceKind: 'git',
    prompt: 'compare',
    competitors: [
      { id: 'c1', agent: 'antigravity', worktreeId: 'wt-1' },
      { id: 'c2', agent: 'claude', worktreeId: 'wt-2' },
      { id: 'c3', agent: 'codex', worktreeId: 'wt-3' }
    ],
    now: 100
  })
  if (!created.ok) {
    throw new Error(created.message)
  }
  const decided = selectArenaWinner(created.run, 'c1', 200)
  if (!decided.ok) {
    throw new Error(decided.message)
  }
  return decided.run
}

describe('triad-config-codec', () => {
  it('round-trips valid config while stripping secret-like unknown keys and clamping concurrency', () => {
    const raw = {
      ...createDefaultTriadConfig(),
      confirmedByUser: true,
      flowMode: 'full-auto' as const,
      arenaMaxConcurrency: 9,
      apiKey: 'sk-should-not-persist',
      token: 'secret-token',
      roles: {
        coordinator: { agent: 'antigravity', model: 'gemini', enabled: true, secret: 'drop-me' },
        executor: { agent: 'claude', enabled: true },
        advisor: { agent: 'codex', enabled: false }
      }
    }

    const parsed = parseTriadPersistedConfig(raw)
    expect(parsed.ok).toBe(true)
    expect(parsed.config.arenaMaxConcurrency).toBe(3)
    expect(parsed.config.confirmedByUser).toBe(true)
    expect(parsed.config.flowMode).toBe('full-auto')
    expect(parsed.config.roles.coordinator).toEqual({
      agent: 'antigravity',
      model: 'gemini',
      enabled: true
    })
    expect('apiKey' in parsed.config).toBe(false)
    expect('token' in parsed.config).toBe(false)
    expect(parsed.warnings.length).toBeGreaterThan(0)

    const serialized = serializeTriadPersistedConfig(parsed.config)
    expect(serialized).not.toContain('sk-should-not-persist')
    expect(serialized).not.toContain('secret-token')
    expect(serialized).not.toContain('drop-me')

    const reparsed = parseTriadPersistedConfig(serialized)
    expect(reparsed.ok).toBe(true)
    expect(reparsed.config).toEqual(parsed.config)
    expect(reparsed.warnings).toEqual([])
  })

  it('warns on invalid advisorPromptTemplate/dotWaveEnabled and throws when serializing invalid config', () => {
    const parsed = parseTriadPersistedConfig({
      ...createDefaultTriadConfig(),
      advisorPromptTemplate: '   ',
      dotWaveEnabled: 'yes'
    })
    expect(parsed.ok).toBe(true)
    expect(parsed.warnings).toContain(
      'advisorPromptTemplate invalid; reset to builtin red-team prompt'
    )
    expect(parsed.warnings).toContain('dotWaveEnabled invalid; reset to default')

    const broken = parseTriadPersistedConfig('{not-json')
    expect(broken.ok).toBe(false)
    expect(broken.config).toEqual(createDefaultTriadConfig())
    expect(broken.warnings).toContain('invalid JSON; reset to default config')

    const wrongVersion = parseTriadPersistedConfig({ version: 99 })
    expect(wrongVersion.ok).toBe(false)
    expect(wrongVersion.config.version).toBe(1)
    expect(wrongVersion.warnings[0]).toContain('unsupported config version 99')

    const invalidForSerialize: TriadPersistedConfig = JSON.parse(
      JSON.stringify({
        ...createDefaultTriadConfig(),
        version: 99
      })
    )
    expect(() => serializeTriadPersistedConfig(invalidForSerialize)).toThrow(
      'Invalid Triad persisted config'
    )
  })

  it('avoids same-model self-review when fewer than 3 CLIs are detected', () => {
    const single = buildRecommendedRoleConfig(['claude'])
    expect(single.confirmedByUser).toBe(false)
    expect(single.roles.coordinator).toEqual({ agent: 'claude', enabled: true })
    expect(single.roles.executor).toEqual({ agent: 'claude', enabled: true })
    expect(single.roles.advisor).toEqual({ agent: '', enabled: false })

    const pair = buildRecommendedRoleConfig(['codex', 'claude'])
    expect(pair.confirmedByUser).toBe(false)
    expect(pair.roles.executor.agent).toBe('claude')
    expect(pair.roles.advisor.agent).toBe('codex')
    expect(pair.roles.executor.agent).not.toBe(pair.roles.advisor.agent)

    const recommended = buildRecommendedRoleConfig([
      'gemini',
      'dsh',
      'codex',
      'claude',
      'antigravity',
      'claude'
    ])
    expect(recommended.confirmedByUser).toBe(false)
    expect(recommended.roles.coordinator).toEqual({ agent: 'antigravity', enabled: true })
    expect(recommended.roles.executor).toEqual({ agent: 'claude', enabled: true })
    expect(recommended.roles.advisor).toEqual({ agent: 'codex', enabled: true })

    const empty = buildRecommendedRoleConfig([])
    expect(empty.confirmedByUser).toBe(false)
    expect(empty.roles.coordinator.enabled).toBe(false)
    expect(empty.roles.executor.enabled).toBe(false)
    expect(empty.roles.advisor.enabled).toBe(false)
  })
})

describe('triad-ipc-guard', () => {
  it('rejects untrusted renderer senders with channel-specific error', () => {
    expect(() => assertTriadTrustedSender(true, 'triad:startArena')).not.toThrow()
    expect(() => assertTriadTrustedSender(false, 'triad:startArena')).toThrow(
      TriadUnauthorizedSenderError
    )
    expect(() => assertTriadTrustedSender(false, 'triad:startArena')).toThrow('triad:startArena')
  })

  it('validates arena start inputs for projectId, workspace kind, and concurrency bounds', () => {
    expect(
      validateTriadStartArenaInput({
        projectId: '   ',
        workspaceKind: 'git',
        prompt: 'compare',
        competitors: [{ agent: 'claude' }, { agent: 'codex' }]
      })
    ).toMatchObject({ ok: false, code: 'empty_project_id' })

    expect(
      validateTriadStartArenaInput({
        projectId: 'p1',
        workspaceKind: 'folder',
        prompt: 'compare',
        competitors: [{ agent: 'claude' }, { agent: 'codex' }]
      })
    ).toMatchObject({ ok: false, code: 'folder_workspace_unsupported' })

    expect(
      validateTriadStartArenaInput({
        projectId: 'p1',
        workspaceKind: 'git',
        prompt: 'compare',
        competitors: [
          { agent: 'antigravity' },
          { agent: 'claude' },
          { agent: 'codex' },
          { agent: 'dsh' }
        ]
      })
    ).toMatchObject({ ok: false, code: 'arena_concurrency_out_of_range' })

    expect(
      validateTriadStartArenaInput({
        projectId: 'p1',
        workspaceKind: 'git',
        prompt: 'compare',
        competitors: [{ agent: 'antigravity' }, { agent: 'claude' }, { agent: 'codex' }]
      })
    ).toEqual({ ok: true })
  })

  it('validates arena cleanup exclusively against authoritative run record and trims whitespace', () => {
    const undecided = createArenaRun({
      id: 'r1',
      projectId: 'p1',
      workspaceKind: 'git',
      prompt: 'compare',
      competitors: [
        { id: 'c1', agent: 'claude', worktreeId: 'wt-1' },
        { id: 'c2', agent: 'codex', worktreeId: 'wt-2' }
      ],
      now: 100
    })
    if (!undecided.ok) {
      throw new Error(undecided.message)
    }
    expect(
      validateTriadCleanupWorktreeInput(
        { runId: 'r1', worktreeIds: ['wt-2'], confirmedBySecurityDialog: true },
        undecided.run
      )
    ).toMatchObject({ ok: false, code: 'winner_not_selected' })

    const decided = buildDecidedArenaRun()
    expect(
      validateTriadCleanupWorktreeInput(
        { runId: 'r1', worktreeIds: ['wt-2'], confirmedBySecurityDialog: false },
        decided
      )
    ).toMatchObject({ ok: false, code: 'security_confirmation_required' })

    expect(
      validateTriadCleanupWorktreeInput(
        { runId: 'r1', worktreeIds: ['other-project-wt'], confirmedBySecurityDialog: true },
        decided
      )
    ).toMatchObject({ ok: false, code: 'worktree_not_in_run' })

    expect(
      validateTriadCleanupWorktreeInput(
        { runId: 'r1', worktreeIds: ['wt-2', 'wt-1 '], confirmedBySecurityDialog: true },
        decided
      )
    ).toMatchObject({ ok: false, code: 'cannot_cleanup_winner' })

    const ineligibleRun: TriadRunRecord = {
      ...decided,
      competitors: decided.competitors?.map((c) =>
        c.id === 'c2' ? { ...c, cleanupEligible: false } : c
      )
    }
    expect(
      validateTriadCleanupWorktreeInput(
        { runId: 'r1', worktreeIds: ['wt-2'], confirmedBySecurityDialog: true },
        ineligibleRun
      )
    ).toMatchObject({ ok: false, code: 'worktree_not_cleanup_eligible' })

    expect(
      validateTriadCleanupWorktreeInput(
        { runId: 'r1', worktreeIds: [' wt-2 ', 'wt-3'], confirmedBySecurityDialog: true },
        decided
      )
    ).toEqual({ ok: true, value: { worktreeIds: ['wt-2', 'wt-3'] } })
  })
})

describe('triad-quota-mapper', () => {
  it('maps dsh, stale failureKind on ok, billing states, and standard statuses deterministically', () => {
    const okWindow = mapRateLimitToTriadQuotaSummary({
      provider: 'claude',
      status: 'ok',
      session: { usedPercent: 42, windowMinutes: 300, resetsAt: 1000, resetDescription: '2:00 PM' },
      weekly: { usedPercent: 84.6, windowMinutes: 10080, resetsAt: 2000, resetDescription: 'Thu' }
    })
    expect(okWindow).toEqual({
      provider: 'claude',
      status: 'ok',
      usedPercent: 85,
      resetsAt: 2000,
      detail: 'Thu'
    })

    const okWithStaleFailure = mapRateLimitToTriadQuotaSummary({
      provider: 'claude',
      status: 'ok',
      failureKind: 'deferred-by-live-session',
      session: { usedPercent: 12, windowMinutes: 300, resetsAt: 500, resetDescription: '4:00 PM' }
    })
    expect(okWithStaleFailure).toEqual({
      provider: 'claude',
      status: 'ok',
      usedPercent: 12,
      resetsAt: 500,
      detail: '4:00 PM'
    })

    const apiBilled = mapRateLimitToTriadQuotaSummary({
      provider: 'claude',
      status: 'ok',
      apiKeyBilling: true,
      apiSpend: {
        day: '2026-12-19',
        costUsd: 1.25,
        partlyUnpriced: false,
        tokens: 1200,
        pricesKnown: true
      }
    })
    expect(apiBilled).toMatchObject({ status: 'ok', detail: 'API billing · $1.25 today' })

    const cloudBilled = mapRateLimitToTriadQuotaSummary({
      provider: 'antigravity',
      status: 'ok',
      chatBilledMethod: 'agent-platform'
    })
    expect(cloudBilled).toMatchObject({ status: 'ok', detail: 'Billed via agent-platform' })

    const deepseekPrepaid = mapRateLimitToTriadQuotaSummary({
      provider: 'deepseek',
      status: 'ok',
      prepaidBalance: {
        available: true,
        entries: [{ currencyCode: 'CNY', total: 48.5, granted: 0, toppedUp: 48.5 }]
      }
    })
    expect(deepseekPrepaid).toEqual({
      provider: 'deepseek',
      status: 'ok',
      usedPercent: null,
      resetsAt: null,
      detail: 'Balance CNY 48.50',
      prepaidBalanceText: 'CNY 48.50'
    })

    expect(mapRateLimitToTriadQuotaSummary({ provider: 'codex', status: 'fetching' }).status).toBe(
      'fetching'
    )

    expect(
      mapRateLimitToTriadQuotaSummary({
        provider: 'dsh',
        status: 'error',
        failureKind: 'usage-unavailable'
      }).status
    ).toBe('unavailable')

    expect(
      mapRateLimitToTriadQuotaSummary({
        provider: 'kimi',
        status: 'error',
        failureKind: 'missing-credentials'
      }).status
    ).toBe('not-configured')

    expect(
      mapRateLimitToTriadQuotaSummary({
        provider: 'antigravity',
        status: 'unavailable',
        ownerPlaceholder: {
          kind: 'not-configured',
          ownerLabel: 'Remote Host',
          signInSavedHereOnly: true
        }
      })
    ).toMatchObject({ status: 'not-configured', detail: 'Remote Host not configured' })

    expect(
      mapRateLimitToTriadQuotaSummary({
        provider: 'codex',
        status: 'error',
        failureKind: 'network',
        error: 'timeout'
      })
    ).toMatchObject({ status: 'error', detail: 'timeout' })
  })
})
