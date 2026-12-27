import type { IpcMainInvokeEvent } from 'electron'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { IpcHandleListener, IpcHandleRegistrar } from '../ipc/lazy-ipc-handle-group'
import type { TriadGroupRecord } from '../../shared/triad-studio/triad-group-contract'
import { TriadUnauthorizedSenderError } from '../../shared/triad-studio/triad-ipc-guard'
import {
  TRIAD_MERGE_HANDOFF_MAX_LINES,
  TRIAD_MERGE_IPC_CHANNELS
} from '../../shared/triad-studio/triad-merge-contract'
import { registerTriadMergeIpcHandlers } from './triad-group-merge-ipc'
import { createTriadGroupMergeOrchestrator } from './triad-group-merge-orchestrator'
import { createTriadGroupStore } from './triad-group-store'
import { createTriadMergeGitOps } from './triad-merge-git-ops'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only passed to mocked isTrustedSender; no event fields are accessed.
const EVENT = {} as IpcMainInvokeEvent
const tempDirs: string[] = []

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

function makeGroup(
  id: string,
  title: string,
  wtId: string,
  branch: string,
  allowedPaths: string[] = []
): TriadGroupRecord {
  const now = 1_700_000_000_000
  return {
    version: 1,
    id,
    projectId: 'repo-1',
    title,
    goal: `Goal for ${title}`,
    tier: 't1-duo',
    templateId: 't1-duo-flow',
    status: 'completed',
    runId: `run-${id}`,
    pinnedWorktreeId: wtId,
    branchName: branch,
    allowedPaths,
    createdAt: now,
    updatedAt: now
  }
}

function createFixtureRepo(opts: { isFolder?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'triad-merge-test-'))
  tempDirs.push(root)
  const repoDir = join(root, 'main-repo')
  const wtA = join(root, 'wt-a')
  const wtB = join(root, 'wt-b')
  const storePath = join(root, 'triad-groups.json')
  git(root, ['init', '-b', 'main', repoDir])
  git(repoDir, ['config', 'user.email', 'triad@example.com'])
  git(repoDir, ['config', 'user.name', 'Triad Test'])
  writeFileSync(join(repoDir, 'shared.ts'), "export const v = 'base'\n", 'utf8')
  git(repoDir, ['add', '.'])
  git(repoDir, ['commit', '-m', 'init'])
  git(repoDir, ['worktree', 'add', '-b', 'grp-a-branch', wtA, 'main'])
  git(repoDir, ['worktree', 'add', '-b', 'grp-b-branch', wtB, 'main'])

  const worktrees = new Map<string, string>([
    ['wt-a', wtA],
    ['wt-b', wtB]
  ])
  let createdCount = 0
  const removedIds: string[] = []
  const store = createTriadGroupStore(storePath)
  const orchestrator = createTriadGroupMergeOrchestrator({
    store,
    git: createTriadMergeGitOps(),
    isFolderProject: async () => Boolean(opts.isFolder),
    resolveRepoPath: async () => repoDir,
    resolveWorktreePath: async (id) => worktrees.get(id) ?? null,
    createIntegrationWorktree: async ({ name, baseBranch }) => {
      createdCount += 1
      const intDir = join(root, `int-${createdCount}`)
      const branch = `${name}-${createdCount}`
      git(repoDir, ['worktree', 'add', '-b', branch, intDir, baseBranch])
      const id = `int-wt-${createdCount}`
      worktrees.set(id, intDir)
      return { ok: true, value: { worktreeId: id, worktreePath: intDir, branch } }
    },
    removeIntegrationWorktree: async (id) => {
      const target = worktrees.get(id)
      if (target) {
        git(repoDir, ['worktree', 'remove', '--force', target])
        worktrees.delete(id)
      }
      removedIds.push(id)
      return { ok: true }
    },
    now: () => Date.UTC(2026, 11, 27, 4, 15, 0)
  })
  return {
    root,
    repoDir,
    wtA,
    wtB,
    store,
    orchestrator,
    getCreatedCount: () => createdCount,
    removedIds
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('triad-group-merge-orchestrator (real git)', () => {
  it('merges two clean groups with auto-snapshot without touching dirty main checkout', async () => {
    const fx = createFixtureRepo()
    writeFileSync(join(fx.repoDir, 'local-wip.txt'), 'user uncommitted wip\n', 'utf8')
    const mainHeadBefore = git(fx.repoDir, ['rev-parse', 'HEAD'])

    writeFileSync(join(fx.wtA, 'feature-a.ts'), 'export const a = 1\n', 'utf8')
    git(fx.wtA, ['add', 'feature-a.ts'])
    git(fx.wtA, ['commit', '-m', 'feat: add a'])
    writeFileSync(join(fx.wtB, 'feature-b.ts'), 'export const b = 2\n', 'utf8')

    await fx.store.saveGroup(makeGroup('grp-a', 'Group A', 'wt-a', 'grp-a-branch'))
    await fx.store.saveGroup(makeGroup('grp-b', 'Group B', 'wt-b', 'grp-b-branch'))

    const pre = await fx.orchestrator.previewBigMerge({
      projectId: 'repo-1',
      groupIds: ['grp-a', 'grp-b'],
      baseRef: 'main'
    })
    expect(pre.ok).toBe(true)
    if (!pre.ok) {
      return
    }
    expect(pre.value.canMerge).toBe(true)
    expect(pre.value.totalConflictFiles).toBe(0)
    expect(pre.value.groups[1].dirtyFiles).toEqual(['feature-b.ts'])

    const res = await fx.orchestrator.executeBigMerge({
      projectId: 'repo-1',
      groupIds: ['grp-a', 'grp-b'],
      baseRef: 'main',
      snapshotDirtyGroups: true
    })
    expect(res.ok).toBe(true)
    if (!res.ok) {
      return
    }
    expect(res.value.status).toBe('merged')
    expect(res.value.mergedGroupIds).toEqual(['grp-a', 'grp-b'])
    expect(readFileSync(join(res.value.integrationWorktreePath, 'feature-a.ts'), 'utf8')).toContain(
      'a = 1'
    )
    expect(readFileSync(join(res.value.integrationWorktreePath, 'feature-b.ts'), 'utf8')).toContain(
      'b = 2'
    )
    expect(res.value.handoffMarkdown?.split('\n').length).toBeLessThanOrEqual(
      TRIAD_MERGE_HANDOFF_MAX_LINES
    )
    expect(git(fx.repoDir, ['rev-parse', 'HEAD'])).toBe(mainHeadBefore)
    expect(readFileSync(join(fx.repoDir, 'local-wip.txt'), 'utf8')).toBe('user uncommitted wip\n')
    const after = await fx.store.loadGroups('repo-1')
    expect(after.groups.every((g) => g.status === 'merged')).toBe(true)
  })

  it('previews cross-group conflict, blocks leftover markers, and completes once resolved', async () => {
    const fx = createFixtureRepo()
    writeFileSync(join(fx.wtA, 'shared.ts'), "export const v = 'A'\n", 'utf8')
    git(fx.wtA, ['add', 'shared.ts'])
    git(fx.wtA, ['commit', '-m', 'feat: set A'])
    writeFileSync(join(fx.wtB, 'shared.ts'), "export const v = 'B'\n", 'utf8')
    git(fx.wtB, ['add', 'shared.ts'])
    git(fx.wtB, ['commit', '-m', 'feat: set B'])

    await fx.store.saveGroup(makeGroup('grp-a', 'Group A', 'wt-a', 'grp-a-branch'))
    await fx.store.saveGroup(makeGroup('grp-b', 'Group B', 'wt-b', 'grp-b-branch'))

    const pre = await fx.orchestrator.previewBigMerge({
      projectId: 'repo-1',
      groupIds: ['grp-a', 'grp-b'],
      baseRef: 'main'
    })
    expect(pre.ok && pre.value.groups[1].conflictFiles).toEqual(['shared.ts'])

    const execRes = await fx.orchestrator.executeBigMerge({
      projectId: 'repo-1',
      groupIds: ['grp-a', 'grp-b'],
      baseRef: 'main'
    })
    expect(execRes.ok).toBe(true)
    if (!execRes.ok) {
      return
    }
    expect(execRes.value.status).toBe('conflicted')
    expect(execRes.value.conflictedGroupId).toBe('grp-b')
    expect(execRes.value.conflictedFiles.map((f) => f.path)).toEqual(['shared.ts'])

    const stillConflicted = await fx.orchestrator.completeBigMerge(execRes.value)
    expect(stillConflicted.ok).toBe(false)
    if (!stillConflicted.ok) {
      expect(stillConflicted.code).toBe('unresolved_conflicts')
    }

    // Stage file while conflict markers still remain -> must be hard-blocked.
    git(execRes.value.integrationWorktreePath, ['add', 'shared.ts'])
    const markersBlocked = await fx.orchestrator.completeBigMerge(execRes.value)
    expect(markersBlocked.ok).toBe(false)
    if (!markersBlocked.ok) {
      expect(markersBlocked.code).toBe('leftover_conflict_markers')
    }

    writeFileSync(
      join(execRes.value.integrationWorktreePath, 'shared.ts'),
      "export const v = 'AB'\n",
      'utf8'
    )
    git(execRes.value.integrationWorktreePath, ['add', 'shared.ts'])
    const completed = await fx.orchestrator.completeBigMerge(execRes.value)
    expect(completed.ok).toBe(true)
    if (completed.ok) {
      expect(completed.value.status).toBe('merged')
      expect(completed.value.mergedGroupIds).toEqual(['grp-a', 'grp-b'])
    }
  })

  it('hard-blocks .env secrets and safely aborts conflicted merges without touching groups', async () => {
    const fx = createFixtureRepo()
    writeFileSync(join(fx.wtA, '.env.local'), 'TOKEN=secret\n', 'utf8')
    await fx.store.saveGroup(makeGroup('grp-a', 'Group A', 'wt-a', 'grp-a-branch'))

    const pre = await fx.orchestrator.previewBigMerge({
      projectId: 'repo-1',
      groupIds: ['grp-a'],
      baseRef: 'main'
    })
    expect(pre.ok && pre.value.canMerge).toBe(false)
    expect(pre.ok && pre.value.blockedSecretCount).toBe(1)

    const blocked = await fx.orchestrator.executeBigMerge({
      projectId: 'repo-1',
      groupIds: ['grp-a'],
      baseRef: 'main',
      snapshotDirtyGroups: true
    })
    expect(blocked.ok).toBe(false)
    if (!blocked.ok) {
      expect(blocked.code).toBe('secret_files_blocked')
    }
    expect(fx.getCreatedCount()).toBe(0)

    rmSync(join(fx.wtA, '.env.local'))
    writeFileSync(join(fx.wtA, 'shared.ts'), "export const v = 'X'\n", 'utf8')
    git(fx.wtA, ['add', 'shared.ts'])
    git(fx.wtA, ['commit', '-m', 'x'])
    writeFileSync(join(fx.wtB, 'shared.ts'), "export const v = 'Y'\n", 'utf8')
    git(fx.wtB, ['add', 'shared.ts'])
    git(fx.wtB, ['commit', '-m', 'y'])
    await fx.store.saveGroup(makeGroup('grp-b', 'Group B', 'wt-b', 'grp-b-branch'))

    const paused = await fx.orchestrator.executeBigMerge({
      projectId: 'repo-1',
      groupIds: ['grp-a', 'grp-b'],
      baseRef: 'main'
    })
    expect(paused.ok && paused.value.status).toBe('conflicted')
    if (!paused.ok) {
      return
    }
    const aborted = await fx.orchestrator.abortBigMerge({
      integrationWorktreeId: paused.value.integrationWorktreeId,
      integrationWorktreePath: paused.value.integrationWorktreePath,
      removeWorktree: true
    })
    expect(aborted).toEqual({ ok: true, value: { aborted: true, removedWorktree: true } })
    expect(fx.removedIds).toEqual([paused.value.integrationWorktreeId])
    expect(readFileSync(join(fx.wtA, 'shared.ts'), 'utf8')).toContain("'X'")
  })

  it('rejects folder workspaces and untrusted IPC senders', async () => {
    const fx = createFixtureRepo({ isFolder: true })
    await fx.store.saveGroup(makeGroup('grp-a', 'Group A', 'wt-a', 'grp-a-branch'))
    const folderRes = await fx.orchestrator.previewBigMerge({
      projectId: 'repo-1',
      groupIds: ['grp-a']
    })
    expect(folderRes.ok).toBe(false)
    if (!folderRes.ok) {
      expect(folderRes.code).toBe('folder_workspace_unsupported')
    }

    const handlers = new Map<string, IpcHandleListener>()
    const ipc: IpcHandleRegistrar = {
      handle: (channel, listener) => {
        handlers.set(channel, listener)
      }
    }
    let trusted = false
    registerTriadMergeIpcHandlers(ipc, {
      orchestrator: fx.orchestrator,
      isTrustedSender: () => trusted
    })
    const previewHandler = handlers.get(TRIAD_MERGE_IPC_CHANNELS.previewBigMerge)
    expect(previewHandler).toBeDefined()
    await expect(
      previewHandler?.(EVENT, { projectId: 'repo-1', groupIds: ['grp-a'] })
    ).rejects.toThrow(TriadUnauthorizedSenderError)
    trusted = true
    const bad = await previewHandler?.(EVENT, { projectId: '' })
    expect(bad).toMatchObject({ ok: false, code: 'invalid_payload' })
  })
})
