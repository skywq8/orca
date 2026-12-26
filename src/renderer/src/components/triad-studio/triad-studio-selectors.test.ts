import { describe, expect, it } from 'vitest'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { TriadDagTemplate } from '../../../../shared/triad-studio/triad-dag-contract'
import type { TriadRoleAssignment } from '../../../../shared/triad-studio/triad-types'
import {
  buildNewOrcaComposerModalData,
  buildTriadProjectOptions,
  buildTriadQuotaSummaries,
  formatRoleSummary,
  mergeTriadPlaybookPool,
  normalizeDetectedAgents,
  resolveSelectedTriadProject
} from './triad-studio-selectors'

function limitWindow(
  usedPercent: number,
  resetsAt: number | null = null,
  resetDescription: string | null = null
): RateLimitWindow {
  return { usedPercent, windowMinutes: 300, resetsAt, resetDescription }
}

function reading(
  provider: ProviderRateLimits['provider'],
  overrides: Partial<ProviderRateLimits> = {}
): ProviderRateLimits {
  return {
    provider,
    session: null,
    weekly: null,
    updatedAt: 1,
    error: null,
    status: 'ok',
    ...overrides
  }
}

function dag(id: string, name: string): TriadDagTemplate {
  return { version: 1, id, name, maxConcurrency: 1, nodes: [] }
}

const emptyRateLimits = { antigravity: null, claude: null, codex: null, deepseek: null }

describe('buildTriadProjectOptions', () => {
  it('classifies repo kinds, folder workspaces, and sorts labels stably', () => {
    const options = buildTriadProjectOptions(
      [
        { id: 'r-git', displayName: 'Zeta', path: '/work/zeta' },
        { id: 'r-folder', displayName: 'Alpha', path: '/work/alpha', kind: 'folder' },
        { id: 'r-git2', displayName: 'Alpha', path: '/work/alpha-git', kind: 'git' }
      ],
      [
        {
          id: 'fw-1',
          name: 'Beta',
          folderPath: '/folders/beta',
          projectGroupId: 'grp-beta',
          executionHostId: 'runtime:beta'
        }
      ]
    )

    expect(options).toEqual([
      {
        id: 'r-folder',
        label: 'Alpha',
        workspaceKind: 'folder',
        path: '/work/alpha',
        source: 'repo'
      },
      {
        id: 'r-git2',
        label: 'Alpha',
        workspaceKind: 'git',
        path: '/work/alpha-git',
        source: 'repo'
      },
      {
        id: 'fw-1',
        label: 'Beta',
        workspaceKind: 'folder',
        path: '/folders/beta',
        source: 'folder-workspace',
        projectGroupId: 'grp-beta',
        executionHostId: 'runtime:beta'
      },
      {
        id: 'r-git',
        label: 'Zeta',
        workspaceKind: 'git',
        path: '/work/zeta',
        source: 'repo'
      }
    ])
  })
})

describe('buildNewOrcaComposerModalData', () => {
  it('routes repos and folder workspaces to the matching composer field', () => {
    const options = buildTriadProjectOptions(
      [{ id: 'r-git', displayName: 'Repo', path: '/work/repo', kind: 'git' }],
      [
        { id: 'fw-1', name: 'Grouped', folderPath: '/folders/grouped', projectGroupId: 'grp-1' },
        { id: 'fw-2', name: 'Loose', folderPath: '/folders/loose' }
      ]
    )
    const byId = (id: string) => options.find((item) => item.id === id) ?? null

    expect(buildNewOrcaComposerModalData(byId('r-git'))).toEqual({ initialRepoId: 'r-git' })
    expect(buildNewOrcaComposerModalData(byId('fw-1'))).toEqual({
      initialProjectGroupId: 'grp-1'
    })
    expect(buildNewOrcaComposerModalData(byId('fw-2'))).toEqual({})
    expect(buildNewOrcaComposerModalData(null)).toEqual({})
  })
})

describe('mergeTriadPlaybookPool', () => {
  it('deduplicates by id and lets saved playbooks override built-ins', () => {
    const builtin = [dag('a', 'Builtin A'), dag('b', 'Builtin B')]
    const saved = [dag('b', 'Saved B'), dag('c', 'Saved C')]

    expect(mergeTriadPlaybookPool(builtin, saved).map((item) => `${item.id}:${item.name}`)).toEqual(
      ['a:Builtin A', 'b:Saved B', 'c:Saved C']
    )
  })
})

describe('resolveSelectedTriadProject', () => {
  const options = buildTriadProjectOptions(
    [
      { id: 'r-git', displayName: 'Zeta', path: '/work/zeta', kind: 'git' },
      { id: 'r-folder', displayName: 'Alpha', path: '/work/alpha', kind: 'folder' }
    ],
    []
  )

  it('prefers a valid explicit selection, then the active repo, then the first option', () => {
    expect(resolveSelectedTriadProject(options, 'r-git', 'r-folder')?.id).toBe('r-git')
    expect(resolveSelectedTriadProject(options, 'missing', 'r-folder')?.id).toBe('r-folder')
    expect(resolveSelectedTriadProject(options, 'missing', 'missing')?.id).toBe('r-folder')
    expect(resolveSelectedTriadProject(options, null, undefined)?.id).toBe('r-folder')
    expect(resolveSelectedTriadProject([], 'r-git', 'r-folder')).toBeNull()
  })
})

describe('buildTriadQuotaSummaries', () => {
  it('maps ok, fetching, error, and missing readings through the agent priority', () => {
    const summaries = buildTriadQuotaSummaries({
      antigravity: reading('antigravity', {
        status: 'ok',
        session: limitWindow(37, 111, '2:30 PM'),
        weekly: limitWindow(82.4, 222)
      }),
      claude: reading('claude', { status: 'fetching', session: limitWindow(48, 500) }),
      codex: null,
      deepseek: reading('deepseek', {
        status: 'error',
        error: 'DeepSeek API timeout',
        session: limitWindow(60, 999)
      })
    })

    expect(summaries).toEqual([
      {
        provider: 'antigravity',
        status: 'ok',
        usedPercent: 82,
        resetsAt: 222,
        detail: '82% used'
      },
      {
        provider: 'claude',
        status: 'fetching',
        usedPercent: 48,
        resetsAt: 500,
        detail: 'Refreshing quota reading'
      },
      {
        provider: 'codex',
        status: 'not-configured',
        usedPercent: null,
        resetsAt: null,
        detail: 'Not configured'
      },
      {
        provider: 'deepseek',
        status: 'error',
        usedPercent: 60,
        resetsAt: 999,
        detail: 'DeepSeek API timeout'
      }
    ])
  })

  it('returns not-configured for every agent when no readings exist', () => {
    expect(buildTriadQuotaSummaries(emptyRateLimits, ['dsh', 'claude'])).toEqual([
      {
        provider: 'dsh',
        status: 'not-configured',
        usedPercent: null,
        resetsAt: null,
        detail: 'Not configured'
      },
      {
        provider: 'claude',
        status: 'not-configured',
        usedPercent: null,
        resetsAt: null,
        detail: 'Not configured'
      }
    ])
  })
})

describe('normalizeDetectedAgents', () => {
  it('trims, drops blanks, and keeps the first occurrence order', () => {
    expect(
      normalizeDetectedAgents([' claude ', 'codex', '', '   ', 'claude', 'codex ', 'dsh'])
    ).toEqual(['claude', 'codex', 'dsh'])
    expect(normalizeDetectedAgents(null)).toEqual([])
    expect(normalizeDetectedAgents(undefined)).toEqual([])
  })
})

describe('formatRoleSummary', () => {
  const enabled: TriadRoleAssignment = {
    agent: ' claude ',
    model: ' sonnet ',
    reasoningEffort: ' high ',
    enabled: true
  }

  it('joins trimmed role, agent, model, and reasoning effort', () => {
    expect(formatRoleSummary('coordinator', enabled)).toBe('coordinator · claude · sonnet · high')
    expect(formatRoleSummary('advisor', { agent: 'codex', enabled: false })).toBe(
      'advisor · not assigned'
    )
    expect(formatRoleSummary('executor', { agent: '  ', enabled: true })).toBe(
      'executor · not assigned'
    )
    expect(formatRoleSummary('advisor', { agent: 'codex', enabled: false }, '未分配')).toBe(
      'advisor · 未分配'
    )
    expect(
      formatRoleSummary('coordinator', { agent: '  ', enabled: true }, '未分配', '协调者')
    ).toBe('协调者 · 未分配')
  })
})
