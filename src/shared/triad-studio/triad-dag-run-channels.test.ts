import { describe, expect, it } from 'vitest'
import type { GitStagingArea, GitStatusEntry } from '../git/status/git-status-types'
import {
  isTriadDagRunIpcChannel,
  summarizeGitStatusForTriadNode,
  TRIAD_DAG_RUN_IPC_CHANNELS,
  TRIAD_DAG_RUN_IPC_HANDLE_CHANNELS
} from './triad-dag-run-channels'

const entry = (
  path: string,
  area: GitStagingArea,
  added?: number,
  removed?: number
): GitStatusEntry => ({
  path,
  status: 'modified',
  area,
  ...(added !== undefined ? { added } : {}),
  ...(removed !== undefined ? { removed } : {})
})

describe('TRIAD_DAG_RUN_IPC_CHANNELS', () => {
  it('declares four unique channels and guards every trusted channel name', () => {
    expect(TRIAD_DAG_RUN_IPC_CHANNELS).toEqual({
      listDagRuns: 'triad:listDagRuns',
      saveDagRun: 'triad:saveDagRun',
      deleteDagRun: 'triad:deleteDagRun',
      getWorktreeDiffSummary: 'triad:getWorktreeDiffSummary'
    })
    const channels = Object.values(TRIAD_DAG_RUN_IPC_CHANNELS)
    expect(channels).toHaveLength(4)
    expect(new Set(channels).size).toBe(4)
    expect(TRIAD_DAG_RUN_IPC_HANDLE_CHANNELS).toEqual(channels)
    for (const channel of channels) {
      expect(isTriadDagRunIpcChannel(channel)).toBe(true)
    }
    expect(isTriadDagRunIpcChannel('triad:listDagTemplates')).toBe(false)
    expect(isTriadDagRunIpcChannel('triad:listDagRuns:extra')).toBe(false)
  })
})

describe('summarizeGitStatusForTriadNode', () => {
  it('dedupes paths, floors line counts, ignores invalid counts and blank read errors', () => {
    const summary = summarizeGitStatusForTriadNode(' wt-1 ', {
      entries: [
        entry('src/a.ts', 'staged', 3, 1),
        entry(' src/a.ts ', 'unstaged', 2.9, 4.2),
        entry('src/b.ts', 'untracked', 5),
        entry('src/b.ts', 'staged', -1, Number.POSITIVE_INFINITY)
      ],
      readError: '   '
    })
    expect(summary).toEqual({
      worktreeId: 'wt-1',
      available: true,
      fileCount: 2,
      added: 10,
      removed: 5
    })
    expect('truncated' in summary).toBe(false)
  })

  it('marks truncated summaries with didHitLimit and uses statusLength as the floor', () => {
    expect(
      summarizeGitStatusForTriadNode('wt-2', {
        entries: [entry('src/a.ts', 'staged', 1, 0), entry('src/b.ts', 'unstaged')],
        didHitLimit: true,
        statusLength: 120
      })
    ).toEqual({
      worktreeId: 'wt-2',
      available: true,
      fileCount: 120,
      added: 1,
      removed: 0,
      truncated: true
    })
    expect(
      summarizeGitStatusForTriadNode('wt-2', {
        entries: [entry('src/a.ts', 'staged'), entry('src/b.ts', 'unstaged')],
        didHitLimit: true,
        statusLength: 1
      })
    ).toMatchObject({ fileCount: 2, truncated: true })
    expect(
      summarizeGitStatusForTriadNode('wt-2', {
        entries: [entry('src/a.ts', 'staged'), entry('src/b.ts', 'unstaged')],
        didHitLimit: true
      })
    ).toMatchObject({ fileCount: 2, truncated: true })
  })

  it('returns unavailable summaries for non-blank read errors', () => {
    expect(
      summarizeGitStatusForTriadNode('  ', {
        entries: [entry('src/a.ts', 'staged', 4, 2)],
        readError: '  permission denied  '
      })
    ).toEqual({
      worktreeId: '',
      available: false,
      fileCount: 0,
      added: 0,
      removed: 0,
      error: 'permission denied'
    })
    expect(
      summarizeGitStatusForTriadNode('wt-3', {
        entries: [entry('src/a.ts', 'staged', 4, 2)]
      })
    ).toEqual({
      worktreeId: 'wt-3',
      available: true,
      fileCount: 1,
      added: 4,
      removed: 2
    })
  })
})
