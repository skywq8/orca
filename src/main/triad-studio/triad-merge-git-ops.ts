import { errorMessage } from '../../shared/errors/error-message'
import { isUnsupportedMergeTreeWriteTreeError } from '../../shared/git/branches/git-merge-tree-capability'
import { exitedWithStatus } from '../../shared/git/objects/git-object-quarantine'
import type { GitStatusResult } from '../../shared/git/status/git-status-types'
import { runWithGitWorktreeOperationLock } from '../../shared/git/worktrees/git-worktree-operation-lock'
import {
  parseTriadMergeTreeNameOnlyOutput,
  type TriadMergeConflictFile
} from '../../shared/triad-studio/triad-merge-contract'
import type { TriadGuardResult } from '../../shared/triad-studio/triad-types'
import { offlineGitEnv } from '../git/command-runner/git-environment/git-process-env'
import { gitExecFileAsync } from '../git/command-runner/git-exec-file'
import { gitOptionsForWorktree } from '../git/command-runner/git-runtime-options'
import { createLocalGitObjectQuarantine } from '../git/objects/local-git-object-quarantine'
import { getDefaultBaseRefAsync } from '../git/refs/resolution/repo-default-base-ref'
import { invalidateGitReadCaches } from '../git/source-control/git-read-cache-invalidation'
import { literalPathspec } from '../git/source-control/git-pathspec'
import { commitChanges, completeMerge } from '../git/source-control/mutations/commit-changes'
import {
  abortMerge,
  detectConflictOperation
} from '../git/source-control/mutations/git-conflict-operation'
import { findLeftoverConflictMarkers } from '../git/source-control/mutations/leftover-conflict-markers'
import { bulkStageFiles } from '../git/source-control/mutations/staging'
import { getStatus } from '../git/source-control/status/status-read'

export type TriadMergeTreePreview = { supported: boolean; conflictFiles: string[] }

export type TriadMergeBranchOutcome =
  | { status: 'merged' }
  | { status: 'conflicted'; conflictFiles: TriadMergeConflictFile[] }
  | { status: 'failed'; code: string; message: string }

const MERGE_TREE_PREFIX = ['merge-tree', '--write-tree', '--name-only', '-z', '--no-messages']
const LEGACY_ENTRY_RE = /^  (?:our|their|base)\s+\d+\s+[0-9a-f]+\s+(.+)$/

async function previewLegacyMergeTree(repoPath: string, baseRef: string, headRef: string) {
  const opts = { ...gitOptionsForWorktree(repoPath), env: offlineGitEnv() }
  const mb = (await gitExecFileAsync(['merge-base', baseRef, headRef], opts)).stdout.trim()
  if (!mb) {
    return { supported: false, conflictFiles: [] }
  }
  const { stdout } = await gitExecFileAsync(['merge-tree', mb, baseRef, headRef], opts)
  const files = new Set<string>()
  let cur: string | null = null
  for (const line of stdout.split(/\r?\n/)) {
    if (/^[a-z]/.test(line)) {
      cur = null
    }
    const hit = LEGACY_ENTRY_RE.exec(line)
    if (hit) {
      cur = hit[1].trim()
    } else if (/^\+<{7} /.test(line) && cur) {
      files.add(cur)
    }
  }
  return { supported: true, conflictFiles: [...files] }
}

type FailRes = { ok: false; code: string; message: string }
const fail = (code: string, message: string): FailRes => ({ ok: false, code, message })

function readErrStdout(error: unknown, requireCode1: boolean): string {
  if (typeof error !== 'object' || error === null || !('stdout' in error)) {
    return ''
  }
  if (requireCode1 && (!exitedWithStatus(error) || !('code' in error) || error.code !== 1)) {
    return ''
  }
  return typeof error.stdout === 'string' ? error.stdout : ''
}

function readUnmergedFiles(status: GitStatusResult): TriadMergeConflictFile[] {
  const seen = new Set<string>()
  const files: TriadMergeConflictFile[] = []
  for (const e of status.entries) {
    if ((e.conflictStatus !== 'unresolved' && !e.conflictKind) || seen.has(e.path)) {
      continue
    }
    seen.add(e.path)
    files.push({ path: e.path, ...(e.conflictKind ? { conflictKind: e.conflictKind } : {}) })
  }
  return files
}

async function checkUnmergedConflictMarkers(worktreePath: string): Promise<string[]> {
  const { stdout } = await gitExecFileAsync(
    ['status', '--porcelain=v2', '-z', '--untracked-files=no'],
    gitOptionsForWorktree(worktreePath)
  )
  const marked: string[] = []
  for (const record of stdout.split('\0').filter((line) => line.startsWith('u '))) {
    const filePath = record.split(' ').slice(10).join(' ')
    if (!filePath) {
      continue
    }
    const lines = await findLeftoverConflictMarkers(
      worktreePath,
      literalPathspec(filePath, worktreePath, {}),
      record,
      {}
    )
    if (lines.length > 0) {
      marked.push(`${filePath}:${lines.slice(0, 3).join(',')}`)
    }
  }
  return marked
}

async function hasStagedConflictMarkers(worktreePath: string): Promise<string | null> {
  try {
    await gitExecFileAsync(['diff', '--cached', '--check'], gitOptionsForWorktree(worktreePath))
    return null
  } catch (error) {
    const out = readErrStdout(error, false)
    return /leftover conflict marker/i.test(out)
      ? (out.split(/\r?\n/).find((line) => /leftover conflict marker/i.test(line)) ?? out.trim())
      : null
  }
}

export function createTriadMergeGitOps() {
  return {
    readStatus: (worktreePath) => getStatus(worktreePath),

    async resolveHeadSha(worktreePath: string): Promise<string | null> {
      try {
        const { stdout } = await gitExecFileAsync(
          ['rev-parse', '--verify', '--quiet', 'HEAD'],
          gitOptionsForWorktree(worktreePath)
        )
        return stdout.trim() || null
      } catch {
        return null
      }
    },

    async resolveDefaultBaseRef(repoPath: string): Promise<string> {
      const detected = await getDefaultBaseRefAsync(repoPath)
      if (detected) {
        return detected
      }
      try {
        const { stdout } = await gitExecFileAsync(
          ['symbolic-ref', '--short', 'HEAD'],
          gitOptionsForWorktree(repoPath)
        )
        return stdout.trim() || 'HEAD'
      } catch {
        return 'HEAD'
      }
    },

    async previewMergeTreeConflicts(
      repo: string,
      base: string,
      head: string
    ): Promise<TriadMergeTreePreview> {
      const quarantine = createLocalGitObjectQuarantine(repo, {})
      try {
        const res = await quarantine.run((env, observeChildTermination) =>
          gitExecFileAsync([...MERGE_TREE_PREFIX, base, head], {
            ...gitOptionsForWorktree(repo),
            env: { ...offlineGitEnv(), ...env },
            observeChildTermination
          })
        )
        return { supported: true, conflictFiles: parseTriadMergeTreeNameOnlyOutput(res.stdout) }
      } catch (error) {
        if (isUnsupportedMergeTreeWriteTreeError(error)) {
          return previewLegacyMergeTree(repo, base, head)
        }
        const out = readErrStdout(error, true)
        if (out) {
          return { supported: true, conflictFiles: parseTriadMergeTreeNameOnlyOutput(out) }
        }
        throw error
      }
    },

    async snapshotGroupWorktree(
      wtPath: string,
      cleanPaths: string[],
      message: string
    ): Promise<TriadGuardResult> {
      if (cleanPaths.length === 0) {
        return { ok: true }
      }
      try {
        await bulkStageFiles(wtPath, cleanPaths)
        const committed = await commitChanges(wtPath, message)
        return committed.success
          ? { ok: true }
          : fail('snapshot_commit_failed', committed.error ?? 'Commit failed.')
      } catch (error) {
        return fail('snapshot_commit_failed', errorMessage(error))
      }
    },

    async mergeBranchNoFf(
      worktreePath: string,
      targetRef: string,
      message: string
    ): Promise<TriadMergeBranchOutcome> {
      return runWithGitWorktreeOperationLock(worktreePath, undefined, async () => {
        invalidateGitReadCaches()
        try {
          await gitExecFileAsync(
            ['merge', '--no-ff', '--no-edit', '-m', message, targetRef],
            gitOptionsForWorktree(worktreePath)
          )
          return { status: 'merged' }
        } catch (error) {
          if ((await detectConflictOperation(worktreePath)) === 'merge') {
            return {
              status: 'conflicted',
              conflictFiles: readUnmergedFiles(await getStatus(worktreePath))
            }
          }
          return { status: 'failed', code: 'git_merge_failed', message: errorMessage(error) }
        } finally {
          invalidateGitReadCaches()
        }
      })
    },

    async verifyCleanAndCompleteMerge(wtPath: string): Promise<TriadGuardResult> {
      if ((await detectConflictOperation(wtPath)) !== 'merge') {
        return fail('no_merge_in_progress', 'No merge is currently paused.')
      }
      const unmerged = readUnmergedFiles(await getStatus(wtPath))
      const hits = unmerged.length > 0 ? await checkUnmergedConflictMarkers(wtPath) : []
      if (unmerged.length > 0) {
        const detail = hits.length > 0 ? ` Markers at ${hits.join('; ')}.` : ''
        return fail(
          'unresolved_conflicts',
          `Resolve ${unmerged.length} conflicted file(s).${detail}`
        )
      }
      const stagedMarker = await hasStagedConflictMarkers(wtPath)
      if (stagedMarker) {
        return fail('leftover_conflict_markers', `Leftover conflict markers: ${stagedMarker}`)
      }
      const out = await completeMerge(wtPath)
      return out.success
        ? { ok: true }
        : fail('complete_merge_failed', out.error ?? 'Merge failed.')
    },

    async abortWorktreeMerge(wtPath: string): Promise<TriadGuardResult<{ aborted: boolean }>> {
      try {
        if ((await detectConflictOperation(wtPath)) !== 'merge') {
          return { ok: true, value: { aborted: false } }
        }
        await abortMerge(wtPath)
        return { ok: true, value: { aborted: true } }
      } catch (error) {
        return fail('abort_merge_failed', errorMessage(error))
      }
    }
  }
}

export type TriadMergeGitOps = ReturnType<typeof createTriadMergeGitOps>
