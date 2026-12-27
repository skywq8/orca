import { exitedWithStatus } from '../../shared/git/objects/git-object-quarantine'
import type { GitStatusResult } from '../../shared/git/status/git-status-types'
import type { TriadMergeConflictFile } from '../../shared/triad-studio/triad-merge-contract'
import type { TriadGuardResult } from '../../shared/triad-studio/triad-types'
import { offlineGitEnv } from '../git/command-runner/git-environment/git-process-env'
import { gitExecFileAsync } from '../git/command-runner/git-exec-file'
import {
  gitOptionsForWorktree,
  type GitRuntimeOptions
} from '../git/command-runner/git-runtime-options'
import { literalPathspec } from '../git/source-control/git-pathspec'
import { detectConflictOperation } from '../git/source-control/mutations/git-conflict-operation'
import { findLeftoverConflictMarkers } from '../git/source-control/mutations/leftover-conflict-markers'
import { getStatus } from '../git/source-control/status/status-read'

export type TriadMergeGitOpts = Pick<GitRuntimeOptions, 'wslDistro'>

const fail = (code: string, message: string): { ok: false; code: string; message: string } => ({
  ok: false,
  code,
  message
})

export function parseNullSeparatedPaths(stdout: string): string[] {
  const files = new Set<string>()
  for (const token of stdout.split('\0')) {
    const cleaned = token.replace(/^\r?\n+|\r?\n+$/g, '')
    if (cleaned.length > 0) {
      files.add(cleaned)
    }
  }
  return [...files]
}

export function readErrStdout(error: unknown, requireCode1: boolean): string {
  if (typeof error !== 'object' || error === null || !('stdout' in error)) {
    return ''
  }
  if (requireCode1 && (!exitedWithStatus(error) || !('code' in error) || error.code !== 1)) {
    return ''
  }
  return typeof error.stdout === 'string' ? error.stdout : ''
}

export function readUnmergedFiles(status: GitStatusResult): TriadMergeConflictFile[] {
  const seen = new Set<string>()
  const files: TriadMergeConflictFile[] = []
  for (const entry of status.entries) {
    if ((entry.conflictStatus !== 'unresolved' && !entry.conflictKind) || seen.has(entry.path)) {
      continue
    }
    seen.add(entry.path)
    files.push({
      path: entry.path,
      ...(entry.conflictKind ? { conflictKind: entry.conflictKind } : {})
    })
  }
  return files
}

export async function checkUnmergedConflictMarkers(
  wtPath: string,
  opts: TriadMergeGitOpts
): Promise<string[]> {
  const { stdout } = await gitExecFileAsync(
    ['status', '--porcelain=v2', '-z', '--untracked-files=no'],
    gitOptionsForWorktree(wtPath, opts)
  )
  const marked: string[] = []
  for (const record of stdout.split('\0').filter((line) => line.startsWith('u '))) {
    const filePath = record.split(' ').slice(10).join(' ')
    if (!filePath) {
      continue
    }
    const spec = literalPathspec(filePath, wtPath, opts)
    const lines = await findLeftoverConflictMarkers(wtPath, spec, record, opts)
    if (lines.length > 0) {
      marked.push(`${filePath}:${lines.slice(0, 3).join(',')}`)
    }
  }
  return marked
}

export async function hasStagedConflictMarkers(
  wtPath: string,
  opts: TriadMergeGitOpts
): Promise<string | null> {
  try {
    await gitExecFileAsync(['diff', '--cached', '--check'], gitOptionsForWorktree(wtPath, opts))
    return null
  } catch (error) {
    const out = readErrStdout(error, false)
    return /leftover conflict marker/i.test(out)
      ? (out.split(/\r?\n/).find((line) => /leftover conflict marker/i.test(line)) ?? out.trim())
      : null
  }
}

export async function checkMergeReadyToComplete(
  wtPath: string,
  opts: TriadMergeGitOpts = {}
): Promise<TriadGuardResult> {
  if ((await detectConflictOperation(wtPath, opts)) !== 'merge') {
    return fail('no_merge_in_progress', 'No merge is currently paused.')
  }
  const unmerged = readUnmergedFiles(await getStatus(wtPath, opts))
  if (unmerged.length > 0) {
    const hits = await checkUnmergedConflictMarkers(wtPath, opts)
    const detail = hits.length > 0 ? ` Markers at ${hits.join('; ')}.` : ''
    return fail('unresolved_conflicts', `Resolve ${unmerged.length} conflicted file(s).${detail}`)
  }
  const stagedMarker = await hasStagedConflictMarkers(wtPath, opts)
  if (stagedMarker) {
    return fail('leftover_conflict_markers', `Leftover conflict markers: ${stagedMarker}`)
  }
  return { ok: true }
}

export async function isAncestor(
  wtPath: string,
  ancestorRef: string,
  descendantRef: string,
  opts: TriadMergeGitOpts = {}
): Promise<boolean> {
  try {
    await gitExecFileAsync(
      ['merge-base', '--is-ancestor', ancestorRef, descendantRef],
      gitOptionsForWorktree(wtPath, opts)
    )
    return true
  } catch {
    return false
  }
}

export async function resolveMergeHeadSha(
  wtPath: string,
  opts: TriadMergeGitOpts = {}
): Promise<string | null> {
  try {
    const { stdout } = await gitExecFileAsync(
      ['rev-parse', '--verify', '--quiet', 'MERGE_HEAD'],
      gitOptionsForWorktree(wtPath, opts)
    )
    return stdout.trim() || null
  } catch {
    return null
  }
}

export async function listDiffAddedFiles(
  repoPath: string,
  defaultBaseRef: string,
  baseRef: string,
  opts: TriadMergeGitOpts = {}
): Promise<string[]> {
  if (defaultBaseRef === baseRef) {
    return []
  }
  const args = [
    '-c',
    'core.quotepath=false',
    'diff',
    '--name-only',
    '--diff-filter=A',
    '-z',
    defaultBaseRef,
    baseRef,
    '--'
  ]
  const { stdout } = await gitExecFileAsync(args, {
    ...gitOptionsForWorktree(repoPath, opts),
    env: offlineGitEnv()
  })
  return parseNullSeparatedPaths(stdout)
}
