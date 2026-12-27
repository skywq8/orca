import { errorMessage } from '../../shared/errors/error-message'
import { isUnsupportedMergeTreeWriteTreeError } from '../../shared/git/branches/git-merge-tree-capability'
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
import { commitChanges, completeMerge } from '../git/source-control/mutations/commit-changes'
import {
  abortMerge,
  detectConflictOperation
} from '../git/source-control/mutations/git-conflict-operation'
import { bulkStageFiles } from '../git/source-control/mutations/staging'
import { getStatus } from '../git/source-control/status/status-read'
import {
  checkMergeReadyToComplete,
  isAncestor,
  listDiffAddedFiles,
  parseNullSeparatedPaths,
  readErrStdout,
  readUnmergedFiles,
  resolveMergeHeadSha,
  type TriadMergeGitOpts
} from './triad-merge-git-checks'

export type { TriadMergeGitOpts }
export type TriadMergeTreePreview = { supported: boolean; conflictFiles: string[] }
export type TriadMergeBranchOutcome =
  | { status: 'merged' }
  | { status: 'conflicted'; conflictFiles: TriadMergeConflictFile[] }
  | { status: 'failed'; code: string; message: string }

const MERGE_TREE_PREFIX = ['merge-tree', '--write-tree', '--name-only', '-z', '--no-messages']
const LEGACY_ENTRY_RE = /^  (?:our|their|base)\s+\d+\s+[0-9a-f]+\s+(.+)$/
const fail = (code: string, message: string): { ok: false; code: string; message: string } => ({
  ok: false,
  code,
  message
})

async function previewLegacyMergeTree(
  repoPath: string,
  baseRef: string,
  headRef: string,
  opts: TriadMergeGitOpts
): Promise<TriadMergeTreePreview> {
  const execOpts = { ...gitOptionsForWorktree(repoPath, opts), env: offlineGitEnv() }
  const mb = (await gitExecFileAsync(['merge-base', baseRef, headRef], execOpts)).stdout.trim()
  if (!mb) {
    return { supported: false, conflictFiles: [] }
  }
  const { stdout } = await gitExecFileAsync(['merge-tree', mb, baseRef, headRef], execOpts)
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

export function createTriadMergeGitOps() {
  return {
    readStatus: (wtPath: string, opts: TriadMergeGitOpts = {}) =>
      getStatus(wtPath, opts.wslDistro ? { wslDistro: opts.wslDistro } : {}),
    checkMergeReadyToComplete,
    isAncestor,
    resolveMergeHeadSha,
    listDiffAddedFiles,

    async resolveHeadSha(wtPath: string, opts: TriadMergeGitOpts = {}): Promise<string | null> {
      try {
        const { stdout } = await gitExecFileAsync(
          ['rev-parse', '--verify', '--quiet', 'HEAD'],
          gitOptionsForWorktree(wtPath, opts)
        )
        return stdout.trim() || null
      } catch {
        return null
      }
    },

    async resolveDefaultBaseRef(repoPath: string, opts: TriadMergeGitOpts = {}): Promise<string> {
      const detected = await getDefaultBaseRefAsync(repoPath, opts)
      if (detected) {
        return detected
      }
      try {
        const { stdout } = await gitExecFileAsync(
          ['symbolic-ref', '--short', 'HEAD'],
          gitOptionsForWorktree(repoPath, opts)
        )
        return stdout.trim() || 'HEAD'
      } catch {
        return 'HEAD'
      }
    },

    async listCommittedFiles(
      repoPath: string,
      baseRef: string,
      headSha: string,
      opts: TriadMergeGitOpts = {}
    ): Promise<string[]> {
      const args = [
        '-c',
        'core.quotepath=false',
        'log',
        '--format=',
        '--name-only',
        '-z',
        `${baseRef}..${headSha}`,
        '--'
      ]
      const { stdout } = await gitExecFileAsync(args, {
        ...gitOptionsForWorktree(repoPath, opts),
        env: offlineGitEnv()
      })
      return parseNullSeparatedPaths(stdout)
    },

    async previewMergeTreeConflicts(
      repoPath: string,
      baseRef: string,
      headRef: string,
      opts: TriadMergeGitOpts = {}
    ): Promise<TriadMergeTreePreview> {
      const quarantine = createLocalGitObjectQuarantine(repoPath, opts)
      try {
        const res = await quarantine.run((env, observeChildTermination) =>
          gitExecFileAsync([...MERGE_TREE_PREFIX, baseRef, headRef], {
            ...gitOptionsForWorktree(repoPath, opts),
            env: { ...offlineGitEnv(), ...env },
            observeChildTermination
          })
        )
        return { supported: true, conflictFiles: parseTriadMergeTreeNameOnlyOutput(res.stdout) }
      } catch (error) {
        if (isUnsupportedMergeTreeWriteTreeError(error)) {
          return previewLegacyMergeTree(repoPath, baseRef, headRef, opts)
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
      message: string,
      opts: TriadMergeGitOpts = {}
    ): Promise<TriadGuardResult> {
      if (cleanPaths.length === 0) {
        return { ok: true }
      }
      try {
        await bulkStageFiles(wtPath, cleanPaths, opts)
        const committed = await commitChanges(wtPath, message, opts)
        return committed.success
          ? { ok: true }
          : fail('snapshot_commit_failed', committed.error ?? 'Commit failed.')
      } catch (error) {
        return fail('snapshot_commit_failed', errorMessage(error))
      }
    },

    async mergeBranchNoFf(
      wtPath: string,
      targetRef: string,
      message: string,
      opts: TriadMergeGitOpts = {}
    ): Promise<TriadMergeBranchOutcome> {
      return runWithGitWorktreeOperationLock(wtPath, undefined, async () => {
        invalidateGitReadCaches()
        try {
          await gitExecFileAsync(
            ['merge', '--no-ff', '--no-edit', '-m', message, targetRef],
            gitOptionsForWorktree(wtPath, opts)
          )
          return { status: 'merged' }
        } catch (error) {
          if ((await detectConflictOperation(wtPath, opts)) === 'merge') {
            return {
              status: 'conflicted',
              conflictFiles: readUnmergedFiles(await getStatus(wtPath, opts))
            }
          }
          return { status: 'failed', code: 'git_merge_failed', message: errorMessage(error) }
        } finally {
          invalidateGitReadCaches()
        }
      })
    },

    async verifyCleanAndCompleteMerge(
      wtPath: string,
      opts: TriadMergeGitOpts = {}
    ): Promise<TriadGuardResult> {
      const ready = await checkMergeReadyToComplete(wtPath, opts)
      if (!ready.ok) {
        return ready
      }
      const out = await completeMerge(wtPath, opts)
      return out.success
        ? { ok: true }
        : fail('complete_merge_failed', out.error ?? 'Merge failed.')
    },

    async abortWorktreeMerge(
      wtPath: string,
      opts: TriadMergeGitOpts = {}
    ): Promise<TriadGuardResult<{ aborted: boolean }>> {
      try {
        if ((await detectConflictOperation(wtPath, opts)) !== 'merge') {
          return { ok: true, value: { aborted: false } }
        }
        await abortMerge(wtPath, opts)
        return { ok: true, value: { aborted: true } }
      } catch (error) {
        return fail('abort_merge_failed', errorMessage(error))
      }
    }
  }
}

export type TriadMergeGitOps = ReturnType<typeof createTriadMergeGitOps>
