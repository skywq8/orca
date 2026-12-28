import type { IpcMainInvokeEvent } from 'electron'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { IpcHandleListener, IpcHandleRegistrar } from '../ipc/lazy-ipc-handle-group'
import type { TriadGroupRecord } from '../../shared/triad-studio/triad-group-contract'
import { TriadUnauthorizedSenderError } from '../../shared/triad-studio/triad-ipc-guard'
import {
  TRIAD_MERGE_HANDOFF_MAX_LINES,
  TRIAD_MERGE_IPC_CHANNELS,
  type TriadCompleteBigMergeInput,
  type TriadMergeSessionState
} from '../../shared/triad-studio/triad-merge-contract'
import {
  registerTriadMergeIpcHandlers,
  resolveManagedIntegrationWorktree
} from './triad-group-merge-ipc'
import { createTriadGroupMergeOrchestrator } from './triad-group-merge-orchestrator'
import { createTriadGroupStore, type TriadGroupStore } from './triad-group-store'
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

function toCompleteInput(
  session: TriadMergeSessionState,
  snapshotDirtyGroups?: boolean
): TriadCompleteBigMergeInput {
  return {
    projectId: session.projectId,
    integrationWorktreeId: session.integrationWorktreeId,
    integrationBranch: session.integrationBranch,
    baseRef: session.baseRef,
    mergedGroupIds: session.mergedGroupIds,
    remainingGroupIds: session.remainingGroupIds,
    ...(session.conflictedGroupId ? { conflictedGroupId: session.conflictedGroupId } : {}),
    ...(snapshotDirtyGroups !== undefined ? { snapshotDirtyGroups } : {})
  }
}

function createFixtureRepo(
  opts: { isFolder?: boolean; wrapStore?: (s: TriadGroupStore) => TriadGroupStore } = {}
) {
  const root = mkdtempSync(join(tmpdir(), 'triad-merge-test-'))
  tempDirs.push(root)
  const repoDir = join(root, 'main-repo')
  const wtA = join(root, 'wt-a')
  const wtB = join(root, 'wt-b')
  const wtC = join(root, 'wt-c')
  const storePath = join(root, 'triad-groups.json')
  git(root, ['init', '-b', 'main', repoDir])
  git(repoDir, ['config', 'user.email', 'triad@example.com'])
  git(repoDir, ['config', 'user.name', 'Triad Test'])
  writeFileSync(join(repoDir, 'shared.ts'), "export const v = 'base'\n", 'utf8')
  git(repoDir, ['add', '.'])
  git(repoDir, ['commit', '-m', 'init'])
  git(repoDir, ['worktree', 'add', '-b', 'grp-a-branch', wtA, 'main'])
  git(repoDir, ['worktree', 'add', '-b', 'grp-b-branch', wtB, 'main'])
  git(repoDir, ['worktree', 'add', '-b', 'grp-c-branch', wtC, 'main'])

  const worktrees = new Map<string, { projectId: string; path: string; branch: string }>([
    ['wt-a', { projectId: 'repo-1', path: wtA, branch: 'grp-a-branch' }],
    ['wt-b', { projectId: 'repo-1', path: wtB, branch: 'grp-b-branch' }],
    ['wt-c', { projectId: 'repo-1', path: wtC, branch: 'grp-c-branch' }]
  ])
  let createdCount = 0
  const removedIds: string[] = []
  const rawStore = createTriadGroupStore(storePath)
  const store = opts.wrapStore ? opts.wrapStore(rawStore) : rawStore
  const orchestrator = createTriadGroupMergeOrchestrator({
    store,
    git: createTriadMergeGitOps(),
    isFolderProject: async () => Boolean(opts.isFolder),
    resolveRepoPath: async () => repoDir,
    resolveWorktreePath: async (id) => worktrees.get(id)?.path ?? null,
    resolveIntegrationWorktree: async (projectId, id) => {
      const entry = worktrees.get(id)
      if (!entry || entry.projectId !== projectId) {
        return null
      }
      return { worktreeId: id, worktreePath: entry.path, branch: entry.branch }
    },
    createIntegrationWorktree: async ({ projectId, name, baseBranch }) => {
      createdCount += 1
      const intDir = join(root, `int-${createdCount}`)
      const branch = `${name}-${createdCount}`
      git(repoDir, ['worktree', 'add', '-b', branch, intDir, baseBranch])
      const id = `int-wt-${createdCount}`
      worktrees.set(id, { projectId, path: intDir, branch })
      return { ok: true, value: { worktreeId: id, worktreePath: intDir, branch } }
    },
    removeIntegrationWorktree: async (id) => {
      const target = worktrees.get(id)
      if (target) {
        git(repoDir, ['worktree', 'remove', '--force', target.path])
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
    wtC,
    rawStore,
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

    const stillConflicted = await fx.orchestrator.completeBigMerge(toCompleteInput(execRes.value))
    expect(stillConflicted.ok).toBe(false)
    if (!stillConflicted.ok) {
      expect(stillConflicted.code).toBe('unresolved_conflicts')
    }

    // Stage file while conflict markers still remain -> must be hard-blocked.
    git(execRes.value.integrationWorktreePath, ['add', 'shared.ts'])
    const markersBlocked = await fx.orchestrator.completeBigMerge(toCompleteInput(execRes.value))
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
    const completed = await fx.orchestrator.completeBigMerge(toCompleteInput(execRes.value))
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
      projectId: 'repo-1',
      integrationWorktreeId: paused.value.integrationWorktreeId,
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

  it('hard-blocks committed and historically deleted .env secrets before creating integration worktree', async () => {
    const fx = createFixtureRepo()
    writeFileSync(join(fx.wtA, '.env.local'), 'TOKEN=committed\n', 'utf8')
    git(fx.wtA, ['add', '-f', '.env.local'])
    git(fx.wtA, ['commit', '-m', 'chore: accidentally commit secret'])

    writeFileSync(join(fx.wtB, '.env.local'), 'TOKEN=history\n', 'utf8')
    git(fx.wtB, ['add', '-f', '.env.local'])
    git(fx.wtB, ['commit', '-m', 'chore: commit secret'])
    git(fx.wtB, ['rm', '.env.local'])
    git(fx.wtB, ['commit', '-m', 'chore: remove secret from head'])

    await fx.store.saveGroup(makeGroup('grp-a', 'Group A', 'wt-a', 'grp-a-branch'))
    await fx.store.saveGroup(makeGroup('grp-b', 'Group B', 'wt-b', 'grp-b-branch'))

    for (const id of ['grp-a', 'grp-b']) {
      const pre = await fx.orchestrator.previewBigMerge({
        projectId: 'repo-1',
        groupIds: [id],
        baseRef: 'main'
      })
      expect(pre.ok).toBe(true)
      if (pre.ok) {
        expect(pre.value.canMerge).toBe(false)
        expect(pre.value.blockedSecretCount).toBe(1)
        expect(pre.value.groups[0].committedFiles).toContain('.env.local')
      }
      const execRes = await fx.orchestrator.executeBigMerge({
        projectId: 'repo-1',
        groupIds: [id],
        baseRef: 'main',
        snapshotDirtyGroups: true
      })
      expect(execRes.ok).toBe(false)
      if (!execRes.ok) {
        expect(execRes.code).toBe('secret_files_blocked')
      }
    }
    expect(fx.getCreatedCount()).toBe(0)
  })

  it('rejects wrong projectId or non-triad integration branches without removing user worktrees', async () => {
    const fx = createFixtureRepo()
    writeFileSync(join(fx.wtA, 'a.ts'), 'export const a = 1\n', 'utf8')
    git(fx.wtA, ['add', 'a.ts'])
    git(fx.wtA, ['commit', '-m', 'feat: a'])
    writeFileSync(join(fx.wtB, 'shared.ts'), "export const v = 'B'\n", 'utf8')
    git(fx.wtB, ['add', 'shared.ts'])
    git(fx.wtB, ['commit', '-m', 'feat: b'])
    writeFileSync(join(fx.wtA, 'shared.ts'), "export const v = 'A'\n", 'utf8')
    git(fx.wtA, ['add', 'shared.ts'])
    git(fx.wtA, ['commit', '-m', 'feat: a conflict'])
    await fx.store.saveGroup(makeGroup('grp-a', 'Group A', 'wt-a', 'grp-a-branch'))
    await fx.store.saveGroup(makeGroup('grp-b', 'Group B', 'wt-b', 'grp-b-branch'))

    const abortUser = await fx.orchestrator.abortBigMerge({
      projectId: 'repo-1',
      integrationWorktreeId: 'wt-a',
      removeWorktree: true
    })
    expect(abortUser).toMatchObject({ ok: false, code: 'invalid_integration_worktree' })
    expect(fx.removedIds).toEqual([])

    const completeUser = await fx.orchestrator.completeBigMerge({
      projectId: 'repo-1',
      integrationWorktreeId: 'wt-a',
      integrationBranch: 'grp-a-branch',
      baseRef: 'main',
      mergedGroupIds: [],
      remainingGroupIds: []
    })
    expect(completeUser).toMatchObject({ ok: false, code: 'invalid_integration_worktree' })

    const paused = await fx.orchestrator.executeBigMerge({
      projectId: 'repo-1',
      groupIds: ['grp-a', 'grp-b'],
      baseRef: 'main'
    })
    expect(paused.ok && paused.value.status).toBe('conflicted')
    if (!paused.ok) {
      return
    }
    const wrongProjectAbort = await fx.orchestrator.abortBigMerge({
      projectId: 'other-repo',
      integrationWorktreeId: paused.value.integrationWorktreeId,
      removeWorktree: true
    })
    expect(wrongProjectAbort).toMatchObject({ ok: false, code: 'invalid_integration_worktree' })
    expect(fx.removedIds).toEqual([])

    const wrongProjectComplete = await fx.orchestrator.completeBigMerge({
      ...toCompleteInput(paused.value),
      projectId: 'other-repo'
    })
    expect(wrongProjectComplete).toMatchObject({ ok: false, code: 'invalid_integration_worktree' })
  })

  it('rejects already-merged groups, pre-validates remaining groups before committing conflict merge, and surfaces saveGroup warnings', async () => {
    const fx = createFixtureRepo({
      wrapStore: (raw) => ({
        ...raw,
        saveGroup: async (group) =>
          typeof group === 'object' &&
          group !== null &&
          'status' in group &&
          group.status === 'merged'
            ? { ok: false, code: 'io_error', message: 'disk read-only' }
            : raw.saveGroup(group)
      })
    })
    writeFileSync(join(fx.wtA, 'shared.ts'), "export const v = 'A'\n", 'utf8')
    git(fx.wtA, ['add', 'shared.ts'])
    git(fx.wtA, ['commit', '-m', 'feat: A'])
    writeFileSync(join(fx.wtB, 'shared.ts'), "export const v = 'B'\n", 'utf8')
    git(fx.wtB, ['add', 'shared.ts'])
    git(fx.wtB, ['commit', '-m', 'feat: B'])
    writeFileSync(join(fx.wtC, 'feature-c.ts'), 'export const c = 3\n', 'utf8')
    await fx.rawStore.saveGroup(makeGroup('grp-a', 'Group A', 'wt-a', 'grp-a-branch'))
    await fx.rawStore.saveGroup(makeGroup('grp-b', 'Group B', 'wt-b', 'grp-b-branch'))
    await fx.rawStore.saveGroup(makeGroup('grp-c', 'Group C', 'wt-c', 'grp-c-branch'))
    await fx.rawStore.saveGroup({
      ...makeGroup('grp-done', 'Group Done', 'wt-a', 'grp-a-branch'),
      status: 'merged'
    })

    const alreadyMerged = await fx.orchestrator.executeBigMerge({
      projectId: 'repo-1',
      groupIds: ['grp-done'],
      baseRef: 'main'
    })
    expect(alreadyMerged).toMatchObject({ ok: false, code: 'group_already_merged' })

    const paused = await fx.orchestrator.executeBigMerge({
      projectId: 'repo-1',
      groupIds: ['grp-a', 'grp-b', 'grp-c'],
      baseRef: 'main',
      snapshotDirtyGroups: true
    })
    expect(paused.ok && paused.value.status).toBe('conflicted')
    if (!paused.ok) {
      return
    }
    writeFileSync(
      join(paused.value.integrationWorktreePath, 'shared.ts'),
      "export const v = 'AB'\n",
      'utf8'
    )
    git(paused.value.integrationWorktreePath, ['add', 'shared.ts'])
    // Group C acquires new uncommitted changes while resolving Group B's conflict.
    writeFileSync(join(fx.wtC, 'extra-c.ts'), 'export const extra = true\n', 'utf8')

    const rejectedBeforeCommit = await fx.orchestrator.completeBigMerge(
      toCompleteInput(paused.value, false)
    )
    expect(rejectedBeforeCommit).toMatchObject({ ok: false, code: 'dirty_group_uncommitted' })
    expect(
      git(paused.value.integrationWorktreePath, ['rev-parse', '--verify', '-q', 'MERGE_HEAD'])
    ).toMatch(/^[0-9a-f]{40}$/)

    const completed = await fx.orchestrator.completeBigMerge(toCompleteInput(paused.value, true))
    expect(completed.ok).toBe(true)
    if (completed.ok) {
      expect(completed.value.status).toBe('merged')
      expect(completed.value.warnings?.some((w) => w.includes('disk read-only'))).toBe(true)
    }
  })

  it('hard-blocks custom baseRef pointing to secret group branch, HEAD SHA, unrelated branch, or old ancestor', async () => {
    const fx = createFixtureRepo()
    writeFileSync(join(fx.repoDir, '.env.local'), 'TOKEN=old\n', 'utf8')
    git(fx.repoDir, ['add', '-f', '.env.local'])
    git(fx.repoDir, ['commit', '-m', 'chore: old secret on main'])
    const oldAncestorSha = git(fx.repoDir, ['rev-parse', 'HEAD'])
    git(fx.repoDir, ['rm', '.env.local'])
    git(fx.repoDir, ['commit', '-m', 'chore: remove old secret'])
    git(fx.wtB, ['merge', '--ff-only', 'main'])
    writeFileSync(join(fx.wtB, 'clean-b.ts'), 'export const b = 1\n', 'utf8')
    git(fx.wtB, ['add', 'clean-b.ts'])
    git(fx.wtB, ['commit', '-m', 'feat: clean b'])

    git(fx.wtA, ['merge', '--ff-only', 'main'])
    writeFileSync(join(fx.wtA, '.env.local'), 'TOKEN=grpA\n', 'utf8')
    git(fx.wtA, ['add', '-f', '.env.local'])
    git(fx.wtA, ['commit', '-m', 'chore: commit secret on grp-a'])
    const grpAHeadSha = git(fx.wtA, ['rev-parse', 'HEAD'])

    git(fx.repoDir, ['branch', 'other-secret-branch', 'main'])
    git(fx.wtC, ['merge', '--ff-only', 'main'])
    writeFileSync(join(fx.wtC, '.env.local'), 'TOKEN=other\n', 'utf8')
    git(fx.wtC, ['add', '-f', '.env.local'])
    git(fx.wtC, ['commit', '-m', 'chore: secret on other'])
    git(fx.repoDir, ['branch', '-f', 'other-secret-branch', git(fx.wtC, ['rev-parse', 'HEAD'])])

    await fx.store.saveGroup(makeGroup('grp-a', 'Group A', 'wt-a', 'grp-a-branch'))
    await fx.store.saveGroup(makeGroup('grp-b', 'Group B', 'wt-b', 'grp-b-branch'))

    const cases = [
      { baseRef: 'grp-a-branch', groupIds: ['grp-a'] },
      { baseRef: grpAHeadSha, groupIds: ['grp-a'] },
      { baseRef: 'other-secret-branch', groupIds: ['grp-b'] },
      { baseRef: oldAncestorSha, groupIds: ['grp-b'] }
    ]
    for (const c of cases) {
      const pre = await fx.orchestrator.previewBigMerge({
        projectId: 'repo-1',
        groupIds: c.groupIds,
        baseRef: c.baseRef
      })
      expect(pre.ok && !pre.value.canMerge && pre.value.blockedSecretCount >= 1).toBe(true)
      const execRes = await fx.orchestrator.executeBigMerge({
        projectId: 'repo-1',
        groupIds: c.groupIds,
        baseRef: c.baseRef,
        snapshotDirtyGroups: true
      })
      expect(execRes).toMatchObject({ ok: false, code: 'secret_files_blocked' })
    }
    expect(fx.getCreatedCount()).toBe(0)
  })

  it('keeps MERGE_HEAD when remaining group snapshot fails or leaks secrets, and rejects forged merged/conflicted IDs', async () => {
    const fx = createFixtureRepo()
    writeFileSync(join(fx.wtA, 'shared.ts'), "export const v = 'A'\n", 'utf8')
    git(fx.wtA, ['add', 'shared.ts'])
    git(fx.wtA, ['commit', '-m', 'feat: A'])
    writeFileSync(join(fx.wtB, 'shared.ts'), "export const v = 'B'\n", 'utf8')
    git(fx.wtB, ['add', 'shared.ts'])
    git(fx.wtB, ['commit', '-m', 'feat: B'])
    writeFileSync(join(fx.wtC, 'feature-c.ts'), 'export const c = 3\n', 'utf8')
    await fx.store.saveGroup(makeGroup('grp-a', 'Group A', 'wt-a', 'grp-a-branch'))
    await fx.store.saveGroup(makeGroup('grp-b', 'Group B', 'wt-b', 'grp-b-branch'))
    await fx.store.saveGroup(makeGroup('grp-c', 'Group C', 'wt-c', 'grp-c-branch'))

    const paused = await fx.orchestrator.executeBigMerge({
      projectId: 'repo-1',
      groupIds: ['grp-a', 'grp-b', 'grp-c'],
      baseRef: 'main',
      snapshotDirtyGroups: true
    })
    expect(paused.ok && paused.value.status).toBe('conflicted')
    if (!paused.ok) {
      return
    }
    writeFileSync(
      join(paused.value.integrationWorktreePath, 'shared.ts'),
      "export const v = 'AB'\n",
      'utf8'
    )
    git(paused.value.integrationWorktreePath, ['add', 'shared.ts'])

    const forgedMerged = await fx.orchestrator.completeBigMerge({
      ...toCompleteInput(paused.value, true),
      mergedGroupIds: ['grp-a', 'grp-c'],
      remainingGroupIds: []
    })
    expect(forgedMerged).toMatchObject({ ok: false, code: 'invalid_merged_group' })

    const missingConflicted = await fx.orchestrator.completeBigMerge({
      ...toCompleteInput(paused.value, true),
      conflictedGroupId: undefined
    })
    expect(missingConflicted).toMatchObject({ ok: false, code: 'invalid_conflicted_group' })

    const wrongConflicted = await fx.orchestrator.completeBigMerge({
      ...toCompleteInput(paused.value, true),
      conflictedGroupId: 'grp-c'
    })
    expect(wrongConflicted).toMatchObject({ ok: false, code: 'invalid_conflicted_group' })

    const envC = join(fx.wtC, '.env.local')
    writeFileSync(envC, 'SECRET=1\n', 'utf8')
    const leakedC = await fx.orchestrator.completeBigMerge(toCompleteInput(paused.value, true))
    expect(leakedC).toMatchObject({ ok: false, code: 'secret_files_blocked' })
    expect(
      git(paused.value.integrationWorktreePath, ['rev-parse', '--verify', '-q', 'MERGE_HEAD'])
    ).toMatch(/^[0-9a-f]{40}$/)
    rmSync(envC)

    writeFileSync(join(fx.wtC, 'extra-c.ts'), 'export const extra = 1\n', 'utf8')
    const wtCGitLock = resolve(fx.wtC, git(fx.wtC, ['rev-parse', '--git-path', 'index.lock']))
    writeFileSync(wtCGitLock, '', 'utf8')
    try {
      const snapFail = await fx.orchestrator.completeBigMerge(toCompleteInput(paused.value, true))
      expect(snapFail).toMatchObject({ ok: false, code: 'snapshot_commit_failed' })
      expect(
        git(paused.value.integrationWorktreePath, ['rev-parse', '--verify', '-q', 'MERGE_HEAD'])
      ).toMatch(/^[0-9a-f]{40}$/)
    } finally {
      rmSync(wtCGitLock, { force: true })
    }

    const done = await fx.orchestrator.completeBigMerge(toCompleteInput(paused.value, true))
    expect(done.ok && done.value.status).toBe('merged')
  })

  it('enforces resolveManagedIntegrationWorktree ownership/prefix guards and forwards wslDistro to git ops', async () => {
    const worktrees = [
      { id: 'wt-1', repoId: 'repo-1', path: '/tmp/wt-1', branch: 'triad-merge-20261227-041500' },
      { id: 'wt-2', repoId: 'repo-2', path: '/tmp/wt-2', branch: 'triad-merge-20261227-041500' },
      { id: 'wt-3', repoId: 'repo-1', path: '/tmp/wt-3', branch: 'main' }
    ]
    expect(resolveManagedIntegrationWorktree(worktrees, 'repo-1', 'wt-1')).toEqual({
      worktreeId: 'wt-1',
      worktreePath: '/tmp/wt-1',
      branch: 'triad-merge-20261227-041500'
    })
    expect(resolveManagedIntegrationWorktree(worktrees, 'repo-1', 'wt-2')).toBeNull()
    expect(resolveManagedIntegrationWorktree(worktrees, 'repo-1', 'wt-3')).toBeNull()

    const fx = createFixtureRepo()
    writeFileSync(join(fx.wtA, 'wsl.ts'), 'export const w = 1\n', 'utf8')
    git(fx.wtA, ['add', 'wsl.ts'])
    git(fx.wtA, ['commit', '-m', 'feat: wsl'])
    await fx.store.saveGroup(makeGroup('grp-a', 'Group A', 'wt-a', 'grp-a-branch'))

    const seenDistros: (string | undefined)[] = []
    const realGit = createTriadMergeGitOps()
    const spyOrchestrator = createTriadGroupMergeOrchestrator({
      store: fx.store,
      git: {
        ...realGit,
        resolveDefaultBaseRef: async (repoPath, opts) => {
          seenDistros.push(opts?.wslDistro)
          return realGit.resolveDefaultBaseRef(repoPath)
        },
        readStatus: async (wtPath, opts) => {
          seenDistros.push(opts?.wslDistro)
          return realGit.readStatus(wtPath)
        },
        listCommittedFiles: async (repoPath, baseRef, headSha, opts) => {
          seenDistros.push(opts?.wslDistro)
          return realGit.listCommittedFiles(repoPath, baseRef, headSha)
        }
      },
      isFolderProject: async () => false,
      resolveRepoPath: async () => fx.repoDir,
      resolveWorktreePath: async () => fx.wtA,
      resolveIntegrationWorktree: async () => null,
      resolveWslDistro: async () => 'Ubuntu-24.04',
      createIntegrationWorktree: async () => ({
        ok: false,
        code: 'unused',
        message: 'unused'
      }),
      removeIntegrationWorktree: async () => ({ ok: true })
    })
    const res = await spyOrchestrator.previewBigMerge({
      projectId: 'repo-1',
      groupIds: ['grp-a']
    })
    expect(res.ok).toBe(true)
    expect(seenDistros.length).toBeGreaterThanOrEqual(3)
    expect(seenDistros.every((d) => d === 'Ubuntu-24.04')).toBe(true)
  })

  it('cleans up freshly created integration worktree when mergeBranchNoFf returns non-conflict failure', async () => {
    const fx = createFixtureRepo()
    writeFileSync(join(fx.wtA, 'ok.ts'), 'export const ok = 1\n', 'utf8')
    git(fx.wtA, ['add', 'ok.ts'])
    git(fx.wtA, ['commit', '-m', 'feat: ok'])
    await fx.store.saveGroup(makeGroup('grp-a', 'Group A', 'wt-a', 'grp-a-branch'))

    const removed: string[] = []
    const realGit = createTriadMergeGitOps()
    const failingOrchestrator = createTriadGroupMergeOrchestrator({
      store: fx.store,
      git: {
        ...realGit,
        mergeBranchNoFf: async () => ({
          status: 'failed',
          code: 'git_merge_failed',
          message: 'simulated merge error'
        })
      },
      isFolderProject: async () => false,
      resolveRepoPath: async () => fx.repoDir,
      resolveWorktreePath: async () => fx.wtA,
      resolveIntegrationWorktree: async () => null,
      createIntegrationWorktree: async () => ({
        ok: true,
        value: {
          worktreeId: 'orphan-wt-1',
          worktreePath: join(fx.root, 'orphan-1'),
          branch: 'triad-merge-20261228-000100'
        }
      }),
      removeIntegrationWorktree: async (id) => {
        removed.push(id)
        return { ok: true }
      }
    })

    const res = await failingOrchestrator.executeBigMerge({
      projectId: 'repo-1',
      groupIds: ['grp-a'],
      baseRef: 'main'
    })
    expect(res).toMatchObject({ ok: false, code: 'git_merge_failed' })
    expect(removed).toEqual(['orphan-wt-1'])
  })
})
