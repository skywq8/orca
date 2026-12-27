import { errorMessage } from '../../shared/errors/error-message'
import {
  evaluateTriadGroupScopeAudit,
  type TriadGroupRecord
} from '../../shared/triad-studio/triad-group-contract'
import * as mc from '../../shared/triad-studio/triad-merge-contract'
import type { TriadGuardResult } from '../../shared/triad-studio/triad-types'
import type { TriadGroupStore } from './triad-group-store'
import type { TriadMergeGitOps } from './triad-merge-git-ops'

type WtInfo = { worktreeId: string; worktreePath: string; branch: string }
type CreateIntInput = { projectId: string; name: string; baseBranch: string }
export type TriadGroupMergeOrchestratorDeps = {
  store: TriadGroupStore
  git: TriadMergeGitOps
  isFolderProject: (projectId: string) => Promise<boolean>
  resolveRepoPath: (projectId: string) => Promise<string | null>
  resolveWorktreePath: (worktreeId: string) => Promise<string | null>
  createIntegrationWorktree: (input: CreateIntInput) => Promise<TriadGuardResult<WtInfo>>
  removeIntegrationWorktree: (worktreeId: string) => Promise<TriadGuardResult>
  now?: () => number
}
type MergeItem = { group: TriadGroupRecord; sha: string }
type BaseCtx = Omit<
  mc.TriadCompleteBigMergeInput,
  'mergedGroupIds' | 'conflictedGroupId' | 'remainingGroupIds'
>
type FailRes = { ok: false; code: string; message: string }
type SessionRes = Promise<TriadGuardResult<mc.TriadMergeSessionState>>
type PreviewRes = Promise<TriadGuardResult<mc.TriadMergePreviewResult>>
type AbortRes = Promise<TriadGuardResult<{ aborted: boolean; removedWorktree: boolean }>>

const ok = <T>(value: T): { ok: true; value: T } => ({ ok: true, value })
const fail = (code: string, message: string): FailRes => ({ ok: false, code, message })
const uniquePaths = (entries: readonly { path: string }[]): string[] => [
  ...new Set(entries.map((e) => e.path).filter(Boolean))
]

export function createTriadGroupMergeOrchestrator(deps: TriadGroupMergeOrchestratorDeps) {
  const { store, git } = deps
  const now = (): number => deps.now?.() ?? Date.now()
  const inspect = async (g: TriadGroupRecord) => {
    const wt = g.pinnedWorktreeId ? await deps.resolveWorktreePath(g.pinnedWorktreeId) : null
    const dirty = wt ? uniquePaths((await git.readStatus(wt)).entries) : []
    const audit = evaluateTriadGroupScopeAudit(dirty, g.allowedPaths ?? [])
    const headSha = wt ? await git.resolveHeadSha(wt) : null
    return { g, wt, dirty, audit, headSha }
  }

  const loadSelected = async (projectId: string, rawIds: readonly string[], rawBase?: string) => {
    const pid = projectId.trim()
    const ids = pid
      ? mc.validateTriadMergeGroupIds(rawIds)
      : fail('invalid_project', 'Project id is required.')
    if (!ids.ok) {
      return ids
    }
    if (await deps.isFolderProject(pid)) {
      return fail('folder_workspace_unsupported', 'Big merge requires a Git repository.')
    }
    const [repoPath, loaded] = await Promise.all([deps.resolveRepoPath(pid), store.loadGroups(pid)])
    if (!repoPath || !loaded.ok) {
      return fail(
        repoPath ? 'group_store_unreadable' : 'repo_not_found',
        repoPath ? loaded.warnings.join('; ') : `Repository ${pid} was not found.`
      )
    }
    const byId = new Map(loaded.groups.map((g) => [g.id, g]))
    const missing = ids.value.find((id) => !byId.has(id))
    return missing
      ? fail('group_not_found', `Demand group ${missing} was not found.`)
      : ok({
          repoPath,
          baseRef: rawBase?.trim() || (await git.resolveDefaultBaseRef(repoPath)),
          groups: ids.value.map((id) => byId.get(id)).filter((g): g is TriadGroupRecord => !!g)
        })
  }

  const prepareQueue = async (groups: readonly TriadGroupRecord[], snapOn: boolean) => {
    const rows = await Promise.all(groups.map(inspect))
    const queue: MergeItem[] = []
    for (const { g, wt, dirty, audit } of rows) {
      if (!wt) {
        return fail('worktree_not_found', `Group "${g.title}" has no worktree.`)
      }
      if (audit.blockedSecrets.length > 0) {
        return fail('secret_files_blocked', `Blocked secrets: ${audit.blockedSecrets.join(', ')}`)
      }
      if (dirty.length > 0 && !snapOn) {
        return fail('dirty_group_uncommitted', `Group "${g.title}" has uncommitted files.`)
      }
    }
    for (const { g, wt, dirty, headSha } of rows) {
      if (wt && dirty.length > 0) {
        const snap = await git.snapshotGroupWorktree(wt, dirty, `chore(triad): snapshot ${g.title}`)
        if (!snap.ok) {
          return snap
        }
      }
      const sha = wt && dirty.length > 0 ? await git.resolveHeadSha(wt) : headSha
      if (!sha) {
        return fail('unborn_group_head', `Group "${g.title}" has no commit.`)
      }
      queue.push({ group: g, sha })
    }
    return ok(queue)
  }

  const mergeLoop = async (
    ctx: BaseCtx,
    init: readonly string[],
    queue: readonly MergeItem[]
  ): SessionRes => {
    const merged = [...init]
    for (let i = 0; i < queue.length; i++) {
      const { group, sha } = queue[i]
      const res = await git.mergeBranchNoFf(
        ctx.integrationWorktreePath,
        sha,
        `merge(triad): ${group.title}`
      )
      if (res.status === 'failed') {
        return fail(res.code, res.message)
      }
      if (res.status === 'conflicted') {
        return ok({
          ...ctx,
          status: 'conflicted',
          mergedGroupIds: merged,
          remainingGroupIds: queue.slice(i + 1).map((r) => r.group.id),
          conflictedGroupId: group.id,
          conflictedFiles: res.conflictFiles,
          summary: `Paused on conflict while merging "${group.title}".`
        })
      }
      merged.push(group.id)
    }
    const loaded = await store.loadGroups(ctx.projectId)
    const byId = new Map((loaded.ok ? loaded.groups : []).map((g) => [g.id, g]))
    const mdGroups: mc.TriadMergeHandoffInput['groups'][number][] = []
    for (const id of merged) {
      const g = byId.get(id)
      if (g) {
        await store.saveGroup({ ...g, status: 'merged', updatedAt: now() })
        mdGroups.push({
          title: g.title,
          tier: g.tier,
          ...(g.branchName && { branch: g.branchName })
        })
      }
    }
    return ok({
      ...ctx,
      status: 'merged',
      mergedGroupIds: merged,
      remainingGroupIds: [],
      conflictedFiles: [],
      handoffMarkdown: mc.buildTriadMergeHandoffMarkdown({
        baseRef: ctx.baseRef,
        integrationBranch: ctx.integrationBranch,
        groups: mdGroups,
        timestampIso: new Date(now()).toISOString()
      }),
      summary: `Merged ${merged.length} group(s) into ${ctx.integrationBranch}.`
    })
  }

  const previewBigMerge = async (input: mc.TriadPreviewBigMergeInput): PreviewRes => {
    const loaded = await loadSelected(input.projectId, input.groupIds, input.baseRef)
    if (!loaded.ok) {
      return loaded
    }
    const { repoPath, baseRef, groups } = loaded.value
    const items: mc.TriadMergePreviewGroupItem[] = []
    const prevHeads: string[] = []
    for (const { g, wt, dirty, audit, headSha } of await Promise.all(groups.map(inspect))) {
      let mergeTreeSupported = true
      const conflicts = new Set<string>()
      for (const ref of headSha ? [baseRef, ...prevHeads] : []) {
        const pre = await git.previewMergeTreeConflicts(repoPath, ref, headSha ?? '')
        if (!pre.supported) {
          mergeTreeSupported = false
          break
        }
        pre.conflictFiles.forEach((f) => conflicts.add(f))
      }
      if (headSha) {
        prevHeads.push(headSha)
      }
      const { blockedSecrets, outOfScope } = audit
      const blockingReason = !wt
        ? 'Group has no isolated worktree.'
        : blockedSecrets.length > 0
          ? `Blocked secrets: ${blockedSecrets.join(', ')}`
          : !headSha
            ? 'Group worktree has no commit.'
            : undefined
      items.push({
        groupId: g.id,
        title: g.title,
        tier: g.tier,
        ...(g.branchName && { branch: g.branchName }),
        ...(headSha && { headSha }),
        dirtyFiles: dirty,
        blockedSecrets,
        outOfScope,
        conflictFiles: [...conflicts],
        mergeTreeSupported,
        ready: !blockingReason,
        ...(blockingReason && { blockingReason })
      })
    }
    const blockedSecretCount = items.reduce((s, i) => s + i.blockedSecrets.length, 0)
    const totalConflictFiles = items.reduce((s, i) => s + i.conflictFiles.length, 0)
    return ok({
      projectId: input.projectId,
      baseRef,
      canMerge: blockedSecretCount === 0 && items.every((i) => i.ready),
      blockedSecretCount,
      totalConflictFiles,
      groups: items
    })
  }

  const executeBigMerge = async (input: mc.TriadExecuteBigMergeInput): SessionRes => {
    const loaded = await loadSelected(input.projectId, input.groupIds, input.baseRef)
    if (!loaded.ok) {
      return loaded
    }
    const queue = await prepareQueue(loaded.value.groups, input.snapshotDirtyGroups !== false)
    if (!queue.ok) {
      return queue
    }
    const { baseRef } = loaded.value
    const c = await deps.createIntegrationWorktree({
      projectId: input.projectId,
      name: mc.buildTriadMergeBranchName(now()),
      baseBranch: baseRef
    })
    return c.ok
      ? mergeLoop(
          {
            projectId: input.projectId,
            baseRef,
            integrationWorktreeId: c.value.worktreeId,
            integrationWorktreePath: c.value.worktreePath,
            integrationBranch: c.value.branch
          },
          [],
          queue.value
        )
      : c
  }

  const completeBigMerge = async (input: mc.TriadCompleteBigMergeInput): SessionRes => {
    const done = await git.verifyCleanAndCompleteMerge(input.integrationWorktreePath)
    if (!done.ok) {
      return done
    }
    const merged = [
      ...new Set([
        ...input.mergedGroupIds,
        ...(input.conflictedGroupId ? [input.conflictedGroupId] : [])
      ])
    ]
    if (input.remainingGroupIds.length === 0) {
      return mergeLoop(input, merged, [])
    }
    const loaded = await loadSelected(input.projectId, input.remainingGroupIds, input.baseRef)
    const queue = loaded.ok ? await prepareQueue(loaded.value.groups, true) : loaded
    return queue.ok ? mergeLoop(input, merged, queue.value) : queue
  }

  const abortBigMerge = async (input: mc.TriadAbortBigMergeInput): AbortRes => {
    try {
      const ab = await git.abortWorktreeMerge(input.integrationWorktreePath)
      if (!ab.ok) {
        return ab
      }
      const rm = input.removeWorktree
        ? await deps.removeIntegrationWorktree(input.integrationWorktreeId)
        : ok(undefined)
      return rm.ok
        ? ok({ aborted: ab.value.aborted, removedWorktree: Boolean(input.removeWorktree) })
        : rm
    } catch (error) {
      return fail('abort_big_merge_failed', errorMessage(error))
    }
  }

  return { previewBigMerge, executeBigMerge, completeBigMerge, abortBigMerge }
}

export type TriadGroupMergeOrchestrator = ReturnType<typeof createTriadGroupMergeOrchestrator>
