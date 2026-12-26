import { describe, expect, it, vi } from 'vitest'
import type { TriadGuardResult } from '../../shared/triad-studio/triad-types'
import {
  collectTriadThreadProjectIds,
  createTriadWorktreeEnsurer,
  parseOptionalTriadProjectId,
  resolveTriadFolderWorkspacePath,
  resolveTriadProjectWorktreeTarget
} from './triad-project-worktree-target'
import type { TriadOrchestrationAdapter } from './triad-runtime-adapter'

const ZERO_COMMIT =
  'Cannot create a Git worktree before the repository has its initial commit. Create an initial commit first or use a folder workspace.'

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

const worktrees = [{ id: 'wt-a', repoId: 'repo-a' }]
const repos = [{ id: 'repo-a' }, { id: 'repo-b' }]
const folderWorkspaces = [{ id: 'folder-c', folderPath: '/tmp/folder-c' }]

describe('resolveTriadProjectWorktreeTarget', () => {
  it('matches each repo or folder precisely without cross-project fallback', () => {
    expect(
      resolveTriadProjectWorktreeTarget({
        hintProjectId: 'repo-a',
        worktrees,
        repos,
        folderWorkspaces
      })
    ).toEqual({ projectId: 'repo-a', worktreeId: 'wt-a' })
    expect(
      resolveTriadProjectWorktreeTarget({
        hintProjectId: 'repo-b',
        worktrees,
        repos,
        folderWorkspaces
      })
    ).toEqual({ projectId: 'repo-b', worktreeId: null })
    expect(
      resolveTriadProjectWorktreeTarget({
        hintProjectId: 'folder-c',
        worktrees,
        repos,
        folderWorkspaces
      })
    ).toEqual({ projectId: 'folder-c', worktreeId: 'folder:folder-c', isFolderWorkspace: true })
    expect(
      resolveTriadProjectWorktreeTarget({
        hintProjectId: 'missing',
        worktrees,
        repos,
        folderWorkspaces
      })
    ).toBeNull()
  })

  it('keeps legacy fallback only when no project hint is provided', () => {
    expect(resolveTriadProjectWorktreeTarget({ worktrees, repos, folderWorkspaces })).toEqual({
      projectId: 'repo-a',
      worktreeId: 'wt-a'
    })
    expect(
      resolveTriadProjectWorktreeTarget({
        hintProjectId: '  ',
        worktrees: [],
        repos,
        folderWorkspaces
      })
    ).toEqual({ projectId: 'folder-c', worktreeId: 'folder:folder-c', isFolderWorkspace: true })
    expect(
      resolveTriadProjectWorktreeTarget({ worktrees: [], repos, folderWorkspaces: [] })
    ).toBeNull()
  })
})

describe('createTriadWorktreeEnsurer', () => {
  it('reuses a folder workspace even for isolated policy without provisioning', async () => {
    const provisionWorktree = vi.fn()
    const ensurer = createTriadWorktreeEnsurer({ provisionWorktree })
    const result = await ensurer.ensureWorktree({
      target: { projectId: 'folder-c', worktreeId: 'folder:folder-c', isFolderWorkspace: true },
      policy: 'isolated',
      scopeKey: 'run:r1:folder-c',
      name: 'triad-r1-node',
      competitorId: 'node-1',
      agent: 'codex'
    })
    expect(result).toEqual({ ok: true, worktreeId: 'folder:folder-c' })
    expect(provisionWorktree).not.toHaveBeenCalled()
    const empty = await ensurer.ensureWorktree({
      target: { projectId: 'folder-empty', worktreeId: null, isFolderWorkspace: true },
      policy: 'shared',
      scopeKey: 'run:r1:folder-empty',
      name: 'triad-r1-node',
      competitorId: 'node-1',
      agent: 'codex'
    })
    expect(empty.ok).toBe(false)
    expect(provisionWorktree).not.toHaveBeenCalled()
  })

  it('shares one provision across concurrent shared nodes in the same scope', async () => {
    const gate = deferred<TriadGuardResult<{ competitorId: string; worktreeId: string }>>()
    const provisionWorktree = vi.fn(() => gate.promise)
    const adapter: Pick<TriadOrchestrationAdapter, 'provisionWorktree'> = { provisionWorktree }
    const ensurer = createTriadWorktreeEnsurer(adapter)
    const request = {
      target: { projectId: 'repo-b', worktreeId: null },
      policy: 'shared' as const,
      scopeKey: 'run:r-new:repo-b',
      name: 'triad-r-new-node-1',
      competitorId: 'node-1',
      agent: 'codex'
    }
    const first = ensurer.ensureWorktree(request)
    const second = ensurer.ensureWorktree({ ...request, competitorId: 'node-2' })
    expect(provisionWorktree).toHaveBeenCalledTimes(1)
    gate.resolve({ ok: true, value: { competitorId: 'node-1', worktreeId: 'wt-new' } })
    expect(await first).toEqual({ ok: true, worktreeId: 'wt-new' })
    expect(await second).toEqual({ ok: true, worktreeId: 'wt-new' })
  })

  it('clears a failed provision so retries can provision and normalizes zero-commit errors', async () => {
    const failed: TriadGuardResult<{ competitorId: string; worktreeId: string }> = {
      ok: false,
      code: 'git_error',
      message: 'Could not resolve a default base ref for the worktree.'
    }
    const succeeded: TriadGuardResult<{ competitorId: string; worktreeId: string }> = {
      ok: true,
      value: { competitorId: 'node-1', worktreeId: 'wt-retry' }
    }
    const provisionWorktree = vi.fn().mockResolvedValueOnce(failed).mockResolvedValueOnce(succeeded)
    const ensurer = createTriadWorktreeEnsurer({ provisionWorktree })
    const request = {
      target: { projectId: 'repo-b', worktreeId: null },
      policy: 'shared' as const,
      scopeKey: 'run:r-retry:repo-b',
      name: 'triad-r-retry-node-1',
      competitorId: 'node-1',
      agent: 'codex'
    }
    expect(await ensurer.ensureWorktree(request)).toEqual({ ok: false, message: ZERO_COMMIT })
    expect(await ensurer.ensureWorktree(request)).toEqual({ ok: true, worktreeId: 'wt-retry' })
    expect(provisionWorktree).toHaveBeenCalledTimes(2)
  })

  it('preserves unrelated git errors that merely mention HEAD', async () => {
    const lockError = 'fatal: could not lock .git/HEAD'
    const provisionWorktree = vi.fn().mockResolvedValueOnce({
      ok: false,
      code: 'git_error',
      message: lockError
    })
    const ensurer = createTriadWorktreeEnsurer({ provisionWorktree })
    expect(
      await ensurer.ensureWorktree({
        target: { projectId: 'repo-b', worktreeId: null },
        policy: 'shared',
        scopeKey: 'run:r-head:repo-b',
        name: 'triad-r-head-node-1',
        competitorId: 'node-1',
        agent: 'codex'
      })
    ).toEqual({ ok: false, message: lockError })
  })
})

describe('project helper edges', () => {
  it('parses optional project ids strictly', () => {
    expect(parseOptionalTriadProjectId(undefined)).toEqual({ ok: true, projectId: undefined })
    expect(parseOptionalTriadProjectId('  repo-1  ')).toEqual({ ok: true, projectId: 'repo-1' })
    expect(parseOptionalTriadProjectId('')).toEqual({ ok: false })
    expect(parseOptionalTriadProjectId('   ')).toEqual({ ok: false })
    expect(parseOptionalTriadProjectId(12)).toEqual({ ok: false })
    expect(parseOptionalTriadProjectId(null)).toEqual({ ok: false })
  })

  it('collects deduped thread project ids from repos and folder workspaces', () => {
    expect(
      collectTriadThreadProjectIds(
        [{ id: 'repo-a' }, { id: 'repo-b' }, { id: '' }],
        [{ id: 'repo-b' }, { id: 'folder-c' }]
      )
    ).toEqual(['repo-a', 'repo-b', 'folder-c'])
  })

  it('resolves folder workspace paths only for folder keys', () => {
    expect(resolveTriadFolderWorkspacePath('folder:folder-c', folderWorkspaces)).toBe(
      '/tmp/folder-c'
    )
    expect(resolveTriadFolderWorkspacePath('folder:missing', folderWorkspaces)).toBeNull()
    expect(resolveTriadFolderWorkspacePath('worktree:folder-c', folderWorkspaces)).toBeNull()
    expect(resolveTriadFolderWorkspacePath('folder-c', folderWorkspaces)).toBeNull()
  })
})
