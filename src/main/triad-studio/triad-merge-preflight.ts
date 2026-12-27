import {
  evaluateTriadGroupScopeAudit,
  type TriadGroupRecord,
  type TriadScopeAuditResult
} from '../../shared/triad-studio/triad-group-contract'
import {
  validateTriadMergeGroupIds,
  validateTriadMergeRef,
  type TriadMergePreviewGroupItem,
  type TriadMergePreviewResult
} from '../../shared/triad-studio/triad-merge-contract'
import type { TriadGuardResult } from '../../shared/triad-studio/triad-types'
import type { TriadGroupStore } from './triad-group-store'
import type { TriadMergeGitOps, TriadMergeGitOpts } from './triad-merge-git-ops'

export type TriadMergePreflightDeps = {
  store: TriadGroupStore
  git: TriadMergeGitOps
  isFolderProject: (projectId: string) => Promise<boolean>
  resolveRepoPath: (projectId: string) => Promise<string | null>
  resolveWorktreePath: (worktreeId: string) => Promise<string | null>
  resolveWslDistro?: (projectId: string) => Promise<string | undefined>
}

export type TriadInspectedGroup = {
  group: TriadGroupRecord
  worktreePath: string | null
  dirtyFiles: string[]
  committedFiles: string[]
  audit: TriadScopeAuditResult
  headSha: string | null
}

export type TriadMergeQueueItem = { group: TriadGroupRecord; sha: string }

const fail = (code: string, message: string): { ok: false; code: string; message: string } => ({
  ok: false,
  code,
  message
})

const uniquePaths = (entries: readonly { path: string }[]): string[] => [
  ...new Set(entries.map((entry) => entry.path).filter((value) => value.length > 0))
]

export async function resolveMergeGitOpts(
  deps: TriadMergePreflightDeps,
  projectId: string
): Promise<TriadMergeGitOpts> {
  const wslDistro = await deps.resolveWslDistro?.(projectId)
  return wslDistro ? { wslDistro } : {}
}

export async function loadSelectedGroups(
  deps: TriadMergePreflightDeps,
  projectId: string,
  rawIds: readonly string[],
  rawBase?: string
): Promise<
  TriadGuardResult<{
    repoPath: string
    defaultBaseRef: string
    baseRef: string
    gitOpts: TriadMergeGitOpts
    groups: TriadGroupRecord[]
  }>
> {
  const pid = projectId.trim()
  if (!pid) {
    return fail('invalid_project', 'Project id is required.')
  }
  const checkedIds = validateTriadMergeGroupIds(rawIds)
  if (!checkedIds.ok) {
    return checkedIds
  }
  if (await deps.isFolderProject(pid)) {
    return fail('folder_workspace_unsupported', 'Big merge requires a Git repository.')
  }
  const [repoPath, loaded, gitOpts] = await Promise.all([
    deps.resolveRepoPath(pid),
    deps.store.loadGroups(pid),
    resolveMergeGitOpts(deps, pid)
  ])
  if (!repoPath) {
    return fail('repo_not_found', `Repository ${pid} was not found.`)
  }
  if (!loaded.ok) {
    return fail('group_store_unreadable', loaded.warnings.join('; '))
  }
  const byId = new Map(loaded.groups.map((group) => [group.id, group]))
  const groups: TriadGroupRecord[] = []
  for (const id of checkedIds.value) {
    const hit = byId.get(id)
    if (!hit) {
      return fail('group_not_found', `Demand group ${id} was not found.`)
    }
    if (hit.status === 'merged') {
      return fail('group_already_merged', `Demand group "${hit.title}" is already merged.`)
    }
    groups.push(hit)
  }
  const defaultBaseRef = await deps.git.resolveDefaultBaseRef(repoPath, gitOpts)
  const candidateRef = rawBase?.trim() || defaultBaseRef
  const validRef = validateTriadMergeRef(candidateRef)
  if (!validRef.ok) {
    return validRef
  }
  return {
    ok: true,
    value: { repoPath, defaultBaseRef, baseRef: validRef.value, gitOpts, groups }
  }
}

export async function inspectGroupChanges(
  deps: TriadMergePreflightDeps,
  repoPath: string,
  defaultBaseRef: string,
  baseRef: string,
  gitOpts: TriadMergeGitOpts,
  group: TriadGroupRecord
): Promise<TriadInspectedGroup> {
  const worktreePath = group.pinnedWorktreeId
    ? await deps.resolveWorktreePath(group.pinnedWorktreeId)
    : null
  const dirtyFiles = worktreePath
    ? uniquePaths((await deps.git.readStatus(worktreePath, gitOpts)).entries)
    : []
  const headSha = worktreePath ? await deps.git.resolveHeadSha(worktreePath, gitOpts) : null
  const baseCommitted = headSha
    ? await deps.git.listCommittedFiles(repoPath, baseRef, headSha, gitOpts)
    : []
  const defaultCommitted =
    headSha && baseRef !== defaultBaseRef
      ? await deps.git.listCommittedFiles(repoPath, defaultBaseRef, headSha, gitOpts)
      : []
  const committedFiles = [...new Set([...baseCommitted, ...defaultCommitted])]
  const audit = evaluateTriadGroupScopeAudit(
    [...new Set([...dirtyFiles, ...committedFiles])],
    group.allowedPaths ?? []
  )
  return { group, worktreePath, dirtyFiles, committedFiles, audit, headSha }
}

export async function validateAndSnapshotQueue(
  deps: TriadMergePreflightDeps,
  repoPath: string,
  defaultBaseRef: string,
  baseRef: string,
  gitOpts: TriadMergeGitOpts,
  groups: readonly TriadGroupRecord[],
  snapshotDirty: boolean,
  commitSnapshots: boolean
): Promise<TriadGuardResult<TriadMergeQueueItem[]>> {
  const inspected = await Promise.all(
    groups.map((group) =>
      inspectGroupChanges(deps, repoPath, defaultBaseRef, baseRef, gitOpts, group)
    )
  )
  for (const row of inspected) {
    if (!row.worktreePath) {
      return fail('worktree_not_found', `Group "${row.group.title}" has no isolated worktree.`)
    }
    if (row.audit.blockedSecrets.length > 0) {
      return fail(
        'secret_files_blocked',
        `Blocked sensitive file(s): ${row.audit.blockedSecrets.join(', ')}`
      )
    }
    if (row.dirtyFiles.length > 0 && !snapshotDirty) {
      return fail(
        'dirty_group_uncommitted',
        `Group "${row.group.title}" has ${row.dirtyFiles.length} uncommitted file(s).`
      )
    }
    if (row.dirtyFiles.length === 0 && !row.headSha) {
      return fail('unborn_group_head', `Group "${row.group.title}" has no commit to merge.`)
    }
  }
  const queue: TriadMergeQueueItem[] = []
  for (const row of inspected) {
    let sha = row.headSha
    if (commitSnapshots && row.worktreePath && row.dirtyFiles.length > 0) {
      const snap = await deps.git.snapshotGroupWorktree(
        row.worktreePath,
        row.dirtyFiles,
        `chore(triad): snapshot ${row.group.title}`,
        gitOpts
      )
      if (!snap.ok) {
        return snap
      }
      sha = await deps.git.resolveHeadSha(row.worktreePath, gitOpts)
    }
    if (!sha && commitSnapshots) {
      return fail('unborn_group_head', `Group "${row.group.title}" has no commit to merge.`)
    }
    queue.push({ group: row.group, sha: sha ?? '' })
  }
  return { ok: true, value: queue }
}

export async function buildMergePreviewResult(
  deps: TriadMergePreflightDeps,
  projectId: string,
  repoPath: string,
  defaultBaseRef: string,
  baseRef: string,
  gitOpts: TriadMergeGitOpts,
  groups: readonly TriadGroupRecord[],
  baseRefSecrets: readonly string[] = []
): Promise<TriadMergePreviewResult> {
  const inspected = await Promise.all(
    groups.map((group) =>
      inspectGroupChanges(deps, repoPath, defaultBaseRef, baseRef, gitOpts, group)
    )
  )
  const items: TriadMergePreviewGroupItem[] = []
  const prevHeads: string[] = []
  for (const row of inspected) {
    let mergeTreeSupported = true
    const conflicts = new Set<string>()
    for (const compareRef of row.headSha ? [baseRef, ...prevHeads] : []) {
      const pre = await deps.git.previewMergeTreeConflicts(
        repoPath,
        compareRef,
        row.headSha ?? '',
        gitOpts
      )
      if (!pre.supported) {
        mergeTreeSupported = false
        break
      }
      pre.conflictFiles.forEach((file) => conflicts.add(file))
    }
    if (row.headSha) {
      prevHeads.push(row.headSha)
    }
    const { blockedSecrets, outOfScope } = row.audit
    const blockingReason = !row.worktreePath
      ? 'Group has no isolated worktree.'
      : blockedSecrets.length > 0
        ? `Blocked secrets: ${blockedSecrets.join(', ')}`
        : !row.headSha
          ? 'Group worktree has no commit.'
          : undefined
    items.push({
      groupId: row.group.id,
      title: row.group.title,
      tier: row.group.tier,
      ...(row.group.branchName ? { branch: row.group.branchName } : {}),
      ...(row.headSha ? { headSha: row.headSha } : {}),
      dirtyFiles: row.dirtyFiles,
      committedFiles: row.committedFiles,
      blockedSecrets,
      outOfScope,
      conflictFiles: [...conflicts],
      mergeTreeSupported,
      ready: !blockingReason,
      ...(blockingReason ? { blockingReason } : {})
    })
  }
  const uniqueSecrets = new Set([
    ...baseRefSecrets,
    ...items.flatMap((item) => item.blockedSecrets)
  ])
  const blockedSecretCount = uniqueSecrets.size
  return {
    projectId,
    baseRef,
    canMerge: blockedSecretCount === 0 && items.every((item) => item.ready),
    blockedSecretCount,
    totalConflictFiles: items.reduce((sum, item) => sum + item.conflictFiles.length, 0),
    groups: items
  }
}
