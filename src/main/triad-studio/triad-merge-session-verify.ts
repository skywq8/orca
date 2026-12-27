import { errorMessage } from '../../shared/errors/error-message'
import { evaluateTriadGroupScopeAudit } from '../../shared/triad-studio/triad-group-contract'
import {
  buildTriadMergeHandoffMarkdown,
  type TriadMergeHandoffInput
} from '../../shared/triad-studio/triad-merge-contract'
import type { TriadGuardResult } from '../../shared/triad-studio/triad-types'
import type { TriadMergeGitOps, TriadMergeGitOpts } from './triad-merge-git-ops'
import type { TriadGroupStore } from './triad-group-store'

export type TriadSessionVerifyDeps = {
  store: TriadGroupStore
  git: TriadMergeGitOps
  resolveWorktreePath: (worktreeId: string) => Promise<string | null>
}

export type TriadCompleteVerifyInput = {
  projectId: string
  mergedGroupIds: readonly string[]
  conflictedGroupId?: string
  remainingGroupIds: readonly string[]
}

const fail = (code: string, message: string): { ok: false; code: string; message: string } => ({
  ok: false,
  code,
  message
})

export async function auditBaseRefSecrets(
  git: TriadMergeGitOps,
  repoPath: string,
  defaultBaseRef: string,
  baseRef: string,
  gitOpts: TriadMergeGitOpts
): Promise<TriadGuardResult<string[]>> {
  if (baseRef === defaultBaseRef) {
    return { ok: true, value: [] }
  }
  try {
    const [historyFiles, addedDiffFiles] = await Promise.all([
      git.listCommittedFiles(repoPath, defaultBaseRef, baseRef, gitOpts),
      git.listDiffAddedFiles(repoPath, defaultBaseRef, baseRef, gitOpts)
    ])
    const combined = [...new Set([...historyFiles, ...addedDiffFiles])]
    const audit = evaluateTriadGroupScopeAudit(combined, [])
    return { ok: true, value: audit.blockedSecrets }
  } catch (error) {
    return fail(
      'invalid_base_ref',
      `Failed to inspect target base ref "${baseRef}": ${errorMessage(error)}`
    )
  }
}

export async function verifyCompleteMergeGroups(
  deps: TriadSessionVerifyDeps,
  input: TriadCompleteVerifyInput,
  integrationWorktreePath: string,
  gitOpts: TriadMergeGitOpts
): Promise<TriadGuardResult<string[]>> {
  const loaded = await deps.store.loadGroups(input.projectId)
  if (!loaded.ok) {
    return fail('group_store_unreadable', loaded.warnings.join('; '))
  }
  const byId = new Map(loaded.groups.map((group) => [group.id, group]))
  const remainingSet = new Set(input.remainingGroupIds)
  const mergedUnique = [...new Set(input.mergedGroupIds)]
  for (const id of mergedUnique) {
    const group = byId.get(id)
    if (!group || remainingSet.has(id)) {
      return fail(
        'invalid_merged_group',
        `Merged group ${id} does not match an eligible group in ${input.projectId}.`
      )
    }
    if (group.status === 'merged') {
      return fail('group_already_merged', `Demand group "${group.title}" is already merged.`)
    }
    const wtPath = group.pinnedWorktreeId
      ? await deps.resolveWorktreePath(group.pinnedWorktreeId)
      : null
    const headSha = wtPath ? await deps.git.resolveHeadSha(wtPath, gitOpts) : null
    if (
      !headSha ||
      !(await deps.git.isAncestor(integrationWorktreePath, headSha, 'HEAD', gitOpts))
    ) {
      return fail(
        'invalid_merged_group',
        `Group "${group.title}" is not merged into integration HEAD.`
      )
    }
  }
  const mergeHeadSha = await deps.git.resolveMergeHeadSha(integrationWorktreePath, gitOpts)
  if (!mergeHeadSha) {
    return { ok: true, value: mergedUnique }
  }
  const cid = input.conflictedGroupId?.trim() ?? ''
  if (!cid || remainingSet.has(cid)) {
    return fail(
      'invalid_conflicted_group',
      'A valid conflictedGroupId matching active MERGE_HEAD is required.'
    )
  }
  const conflicted = byId.get(cid)
  if (!conflicted) {
    return fail('invalid_conflicted_group', `Conflicted group ${cid} does not belong to project.`)
  }
  if (conflicted.status === 'merged') {
    return fail('group_already_merged', `Demand group "${conflicted.title}" is already merged.`)
  }
  const cWt = conflicted.pinnedWorktreeId
    ? await deps.resolveWorktreePath(conflicted.pinnedWorktreeId)
    : null
  const cSha = cWt ? await deps.git.resolveHeadSha(cWt, gitOpts) : null
  if (!cSha || cSha !== mergeHeadSha) {
    return fail(
      'invalid_conflicted_group',
      `Group "${conflicted.title}" does not match active MERGE_HEAD.`
    )
  }
  return { ok: true, value: [...new Set([...mergedUnique, cid])] }
}

export async function markMergedAndBuildHandoff(
  store: TriadGroupStore,
  projectId: string,
  baseRef: string,
  integrationBranch: string,
  mergedIds: readonly string[],
  nowMs: number
): Promise<{ handoffMarkdown: string; warnings: string[] }> {
  const warnings: string[] = []
  const loaded = await store.loadGroups(projectId)
  if (!loaded.ok) {
    warnings.push(`Failed to reload groups after merge: ${loaded.warnings.join('; ')}`)
  }
  const byId = new Map((loaded.ok ? loaded.groups : []).map((group) => [group.id, group]))
  const mdGroups: TriadMergeHandoffInput['groups'][number][] = []
  for (const id of mergedIds) {
    const group = byId.get(id)
    if (!group) {
      warnings.push(`Merged group ${id} was not found when persisting status.`)
      continue
    }
    try {
      const saved = await store.saveGroup({ ...group, status: 'merged', updatedAt: nowMs })
      if (!saved.ok) {
        warnings.push(`Failed to mark "${group.title}" merged: ${saved.code}: ${saved.message}`)
      }
    } catch (error) {
      warnings.push(`Failed to mark "${group.title}" merged: ${errorMessage(error)}`)
    }
    mdGroups.push({
      title: group.title,
      tier: group.tier,
      ...(group.branchName ? { branch: group.branchName } : {})
    })
  }
  const handoffMarkdown = buildTriadMergeHandoffMarkdown({
    baseRef,
    integrationBranch,
    groups: mdGroups,
    timestampIso: new Date(nowMs).toISOString()
  })
  return { handoffMarkdown, warnings }
}
