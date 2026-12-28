import { errorMessage } from '../../shared/errors/error-message'
import { triadFail } from '../../shared/triad-studio/triad-guards'
import * as mc from '../../shared/triad-studio/triad-merge-contract'
import type { TriadGuardResult } from '../../shared/triad-studio/triad-types'
import type { TriadGroupStore } from './triad-group-store'
import type { TriadMergeGitOps, TriadMergeGitOpts } from './triad-merge-git-ops'
import {
  buildMergePreviewResult,
  loadSelectedGroups,
  resolveMergeGitOpts,
  validateAndSnapshotQueue,
  type TriadMergeQueueItem
} from './triad-merge-preflight'
import {
  auditBaseRefSecrets,
  markMergedAndBuildHandoff,
  verifyCompleteMergeGroups
} from './triad-merge-session-verify'

export type TriadIntegrationWorktreeInfo = {
  worktreeId: string
  worktreePath: string
  branch: string
}

export type TriadGroupMergeOrchestratorDeps = {
  store: TriadGroupStore
  git: TriadMergeGitOps
  isFolderProject: (projectId: string) => Promise<boolean>
  resolveRepoPath: (projectId: string) => Promise<string | null>
  resolveWorktreePath: (worktreeId: string) => Promise<string | null>
  resolveIntegrationWorktree: (
    projectId: string,
    worktreeId: string
  ) => Promise<TriadIntegrationWorktreeInfo | null>
  resolveWslDistro?: (projectId: string) => Promise<string | undefined>
  createIntegrationWorktree: (input: {
    projectId: string
    name: string
    baseBranch: string
  }) => Promise<TriadGuardResult<TriadIntegrationWorktreeInfo>>
  removeIntegrationWorktree: (worktreeId: string) => Promise<TriadGuardResult>
  now?: () => number
}

type IntegrationCtx = {
  projectId: string
  baseRef: string
  integrationWorktreeId: string
  integrationWorktreePath: string
  integrationBranch: string
}

const ok = <T>(value: T): { ok: true; value: T } => ({ ok: true, value })
const fail = triadFail

export function createTriadGroupMergeOrchestrator(deps: TriadGroupMergeOrchestratorDeps) {
  const { store, git } = deps
  const now = (): number => deps.now?.() ?? Date.now()

  const verifyIntegrationTarget = async (
    projectId: string,
    worktreeId: string
  ): Promise<TriadGuardResult<TriadIntegrationWorktreeInfo>> => {
    const pid = projectId.trim()
    const wid = worktreeId.trim()
    if (!pid || !wid) {
      return fail('invalid_integration_worktree', 'Project id and worktree id are required.')
    }
    const target = await deps.resolveIntegrationWorktree(pid, wid)
    if (!target || !mc.isTriadIntegrationBranch(target.branch)) {
      return fail(
        'invalid_integration_worktree',
        `Worktree ${wid} is not a Triad integration branch owned by project ${pid}.`
      )
    }
    return ok(target)
  }

  const mergeLoop = async (
    ctx: IntegrationCtx,
    initialMerged: readonly string[],
    queue: readonly TriadMergeQueueItem[],
    gitOpts: TriadMergeGitOpts
  ): Promise<TriadGuardResult<mc.TriadMergeSessionState>> => {
    const merged = [...initialMerged]
    for (let i = 0; i < queue.length; i++) {
      const { group, sha } = queue[i]
      const res = await git.mergeBranchNoFf(
        ctx.integrationWorktreePath,
        sha,
        `merge(triad): ${group.title}`,
        gitOpts
      )
      if (res.status === 'failed') {
        return fail(res.code, res.message)
      }
      if (res.status === 'conflicted') {
        return ok({
          ...ctx,
          status: 'conflicted',
          mergedGroupIds: merged,
          remainingGroupIds: queue.slice(i + 1).map((item) => item.group.id),
          conflictedGroupId: group.id,
          conflictedFiles: res.conflictFiles,
          summary: `Paused on conflict while merging "${group.title}".`
        })
      }
      merged.push(group.id)
    }
    const { handoffMarkdown, warnings } = await markMergedAndBuildHandoff(
      store,
      ctx.projectId,
      ctx.baseRef,
      ctx.integrationBranch,
      merged,
      now()
    )
    return ok({
      ...ctx,
      status: 'merged',
      mergedGroupIds: merged,
      remainingGroupIds: [],
      conflictedFiles: [],
      handoffMarkdown,
      summary: `Merged ${merged.length} group(s) into ${ctx.integrationBranch}.`,
      ...(warnings.length > 0 ? { warnings } : {})
    })
  }

  const previewBigMerge = async (
    input: mc.TriadPreviewBigMergeInput
  ): Promise<TriadGuardResult<mc.TriadMergePreviewResult>> => {
    const loaded = await loadSelectedGroups(deps, input.projectId, input.groupIds, input.baseRef)
    if (!loaded.ok) {
      return loaded
    }
    const { repoPath, defaultBaseRef, baseRef, gitOpts, groups } = loaded.value
    const baseAudit = await auditBaseRefSecrets(git, repoPath, defaultBaseRef, baseRef, gitOpts)
    if (!baseAudit.ok) {
      return baseAudit
    }
    const value = await buildMergePreviewResult(
      deps,
      input.projectId,
      repoPath,
      defaultBaseRef,
      baseRef,
      gitOpts,
      groups,
      baseAudit.value
    )
    return ok(value)
  }

  const loadAndLockQueue = async (
    projectId: string,
    groupIds: readonly string[],
    rawBase: string | undefined,
    snapOn: boolean
  ): Promise<
    TriadGuardResult<{
      baseRef: string
      gitOpts: TriadMergeGitOpts
      queue: TriadMergeQueueItem[]
    }>
  > => {
    const loaded = await loadSelectedGroups(deps, projectId, groupIds, rawBase)
    if (!loaded.ok) {
      return loaded
    }
    const { repoPath, defaultBaseRef, baseRef, gitOpts, groups } = loaded.value
    const baseAudit = await auditBaseRefSecrets(git, repoPath, defaultBaseRef, baseRef, gitOpts)
    if (!baseAudit.ok) {
      return baseAudit
    }
    if (baseAudit.value.length > 0) {
      return fail(
        'secret_files_blocked',
        `Blocked sensitive file(s) on base ref "${baseRef}": ${baseAudit.value.join(', ')}`
      )
    }
    const queue = await validateAndSnapshotQueue(
      deps,
      repoPath,
      defaultBaseRef,
      baseRef,
      gitOpts,
      groups,
      snapOn,
      true
    )
    return queue.ok ? ok({ baseRef, gitOpts, queue: queue.value }) : queue
  }

  const executeBigMerge = async (
    input: mc.TriadExecuteBigMergeInput
  ): Promise<TriadGuardResult<mc.TriadMergeSessionState>> => {
    const locked = await loadAndLockQueue(
      input.projectId,
      input.groupIds,
      input.baseRef,
      input.snapshotDirtyGroups !== false
    )
    if (!locked.ok) {
      return locked
    }
    const created = await deps.createIntegrationWorktree({
      projectId: input.projectId,
      name: mc.buildTriadMergeBranchName(now()),
      baseBranch: locked.value.baseRef
    })
    if (!created.ok) {
      return created
    }
    const ctx: IntegrationCtx = {
      projectId: input.projectId,
      baseRef: locked.value.baseRef,
      integrationWorktreeId: created.value.worktreeId,
      integrationWorktreePath: created.value.worktreePath,
      integrationBranch: created.value.branch
    }
    const outcome = await mergeLoop(ctx, [], locked.value.queue, locked.value.gitOpts)
    if (!outcome.ok) {
      const cleanup = await deps
        .removeIntegrationWorktree(created.value.worktreeId)
        .catch((err) => fail('cleanup_failed', errorMessage(err)))
      return cleanup.ok
        ? outcome
        : fail(outcome.code, `${outcome.message} (cleanup failed: ${cleanup.message})`)
    }
    return outcome
  }

  const completeBigMerge = async (
    input: mc.TriadCompleteBigMergeInput
  ): Promise<TriadGuardResult<mc.TriadMergeSessionState>> => {
    const target = await verifyIntegrationTarget(input.projectId, input.integrationWorktreeId)
    if (!target.ok) {
      return target
    }
    const baseValid = mc.validateTriadMergeRef(input.baseRef)
    if (!baseValid.ok) {
      return baseValid
    }
    const gitOpts = await resolveMergeGitOpts(deps, input.projectId)
    const verifiedMerged = await verifyCompleteMergeGroups(
      deps,
      input,
      target.value.worktreePath,
      gitOpts
    )
    if (!verifiedMerged.ok) {
      return verifiedMerged
    }
    const ready = await git.checkMergeReadyToComplete(target.value.worktreePath, gitOpts)
    if (!ready.ok) {
      return ready
    }
    // Lock remaining group snapshots to immutable SHAs before consuming MERGE_HEAD.
    let lockedQueue: TriadMergeQueueItem[] = []
    if (input.remainingGroupIds.length > 0) {
      const rem = await loadAndLockQueue(
        input.projectId,
        input.remainingGroupIds,
        baseValid.value,
        input.snapshotDirtyGroups !== false
      )
      if (!rem.ok) {
        return rem
      }
      lockedQueue = rem.value.queue
    }
    const completed = await git.verifyCleanAndCompleteMerge(target.value.worktreePath, gitOpts)
    if (!completed.ok) {
      return completed
    }
    const ctx: IntegrationCtx = {
      projectId: input.projectId,
      baseRef: baseValid.value,
      integrationWorktreeId: target.value.worktreeId,
      integrationWorktreePath: target.value.worktreePath,
      integrationBranch: target.value.branch
    }
    return mergeLoop(ctx, verifiedMerged.value, lockedQueue, gitOpts)
  }

  const abortBigMerge = async (
    input: mc.TriadAbortBigMergeInput
  ): Promise<TriadGuardResult<{ aborted: boolean; removedWorktree: boolean }>> => {
    const target = await verifyIntegrationTarget(input.projectId, input.integrationWorktreeId)
    if (!target.ok) {
      return target
    }
    try {
      const gitOpts = await resolveMergeGitOpts(deps, input.projectId)
      const aborted = await git.abortWorktreeMerge(target.value.worktreePath, gitOpts)
      if (!aborted.ok) {
        return aborted
      }
      const removed = input.removeWorktree
        ? await deps.removeIntegrationWorktree(target.value.worktreeId)
        : ok(undefined)
      return removed.ok
        ? ok({ aborted: aborted.value.aborted, removedWorktree: Boolean(input.removeWorktree) })
        : removed
    } catch (error) {
      return fail('abort_big_merge_failed', errorMessage(error))
    }
  }

  return { previewBigMerge, executeBigMerge, completeBigMerge, abortBigMerge }
}

export type TriadGroupMergeOrchestrator = ReturnType<typeof createTriadGroupMergeOrchestrator>
