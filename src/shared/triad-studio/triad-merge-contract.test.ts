import { describe, expect, it } from 'vitest'
import {
  buildTriadMergeBranchName,
  buildTriadMergeHandoffMarkdown,
  isTriadIntegrationBranch,
  isTriadMergeIpcChannel,
  parseTriadMergeTreeNameOnlyOutput,
  TRIAD_MERGE_HANDOFF_MAX_LINES,
  TRIAD_MERGE_IPC_CHANNELS,
  TRIAD_MERGE_IPC_HANDLE_CHANNELS,
  validateTriadMergeGroupIds,
  validateTriadMergeRef
} from './triad-merge-contract'

describe('triad-merge-contract', () => {
  it('whitelists only the 4 frozen merge IPC channels', () => {
    expect(TRIAD_MERGE_IPC_HANDLE_CHANNELS).toEqual([
      TRIAD_MERGE_IPC_CHANNELS.previewBigMerge,
      TRIAD_MERGE_IPC_CHANNELS.executeBigMerge,
      TRIAD_MERGE_IPC_CHANNELS.completeBigMerge,
      TRIAD_MERGE_IPC_CHANNELS.abortBigMerge
    ])
    for (const channel of TRIAD_MERGE_IPC_HANDLE_CHANNELS) {
      expect(isTriadMergeIpcChannel(channel)).toBe(true)
    }
    expect(isTriadMergeIpcChannel('triad:unknownMerge')).toBe(false)
  })

  it('validates and deduplicates selected demand group ids', () => {
    expect(validateTriadMergeGroupIds([]).ok).toBe(false)
    expect(validateTriadMergeGroupIds(null).ok).toBe(false)
    expect(validateTriadMergeGroupIds(['g1', '  ']).ok).toBe(false)
    const ok = validateTriadMergeGroupIds([' g1 ', 'g2', 'g1'])
    expect(ok).toEqual({ ok: true, value: ['g1', 'g2'] })
  })

  it('formats a safe UTC integration branch name', () => {
    const fixed = Date.UTC(2026, 11, 27, 4, 5, 6)
    expect(buildTriadMergeBranchName(fixed)).toBe('triad-merge-20261227-040506')
  })

  it('validates Git refs against flag injection and invalid syntax', () => {
    expect(validateTriadMergeRef('main')).toEqual({ ok: true, value: 'main' })
    expect(validateTriadMergeRef('origin/release/v1.0')).toEqual({
      ok: true,
      value: 'origin/release/v1.0'
    })
    for (const bad of [
      '',
      '  ',
      '--upload-pack=evil',
      '-c',
      'main..dev',
      'main@{0}',
      'feature branch',
      'refs/heads/foo.lock',
      'bad\nref',
      null
    ]) {
      expect(validateTriadMergeRef(bad).ok).toBe(false)
    }
  })

  it('accepts only Triad integration branch names', () => {
    expect(isTriadIntegrationBranch('triad-merge-20261227-040506')).toBe(true)
    expect(isTriadIntegrationBranch('refs/heads/triad-merge-20261227-040506-2')).toBe(true)
    expect(isTriadIntegrationBranch('main')).toBe(false)
    expect(isTriadIntegrationBranch('refs/heads/main')).toBe(false)
    expect(isTriadIntegrationBranch('feature/triad-merge-20261227-040506')).toBe(false)
    expect(isTriadIntegrationBranch(undefined)).toBe(false)
  })

  it('parses git merge-tree --write-tree --name-only -z stdout cleanly', () => {
    expect(parseTriadMergeTreeNameOnlyOutput('')).toEqual([])
    expect(parseTriadMergeTreeNameOnlyOutput('abc123treeoid\0')).toEqual([])
    expect(
      parseTriadMergeTreeNameOnlyOutput('abc123treeoid\0src/app.ts\0src/auth.ts\0src/app.ts\0')
    ).toEqual(['src/app.ts', 'src/auth.ts'])
  })

  it('clamps handoff markdown strictly to <= 20 lines even for 15 merged groups', () => {
    const tiers = ['t0-solo', 't1-duo', 't2-squad'] as const
    const groups = Array.from({ length: 15 }, (_, index) => ({
      title: `Demand group ${index + 1}\nwith newline`,
      tier: tiers[index % 3],
      branch: `triad-grp-${index + 1}`
    }))
    const markdown = buildTriadMergeHandoffMarkdown({
      baseRef: 'main',
      integrationBranch: 'triad-merge-20261227-040506',
      groups,
      timestampIso: '2026-12-27T04:05:06.000Z'
    })
    const lines = markdown.split('\n')
    expect(lines.length).toBeLessThanOrEqual(TRIAD_MERGE_HANDOFF_MAX_LINES)
    expect(markdown).toContain('triad-merge-20261227-040506')
    expect(markdown).toContain('Merged groups (15)')
    expect(markdown).toContain('more group(s)')
  })
})
