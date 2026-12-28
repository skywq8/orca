import { errorMessage } from '../../shared/errors/error-message'
import type { GitStatusResult } from '../../shared/git/status/git-status-types'
import type { TriadDagTemplate } from '../../shared/triad-studio/triad-dag-contract'
import {
  summarizeGitStatusForTriadNode,
  type TriadWorktreeDiffSummary
} from '../../shared/triad-studio/triad-dag-run-channels'
import {
  evaluateTriadCircuitBreaker,
  evaluateTriadGroupScopeAudit,
  resolveTriadGroupConcurrency,
  type TriadGroupRecord,
  type TriadScopeAuditResult
} from '../../shared/triad-studio/triad-group-contract'
import type {
  TriadGroupDiffMapResult,
  TriadStartGroupInput,
  TriadStartGroupResult
} from '../../shared/triad-studio/triad-group-preload-types'
import { triadFail } from '../../shared/triad-studio/triad-guards'
import type { TriadLiveDagNodeFrame } from '../../shared/triad-studio/triad-live-events'
import type { TriadGuardResult, TriadRoleMap } from '../../shared/triad-studio/triad-types'
import { createTriadTierWorkflowTemplate } from '../../shared/triad-studio/triad-workflow-templates'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { executeTriadDagStep, type TriadDagNodeRunner } from './triad-dag-engine'
import type { TriadGroupStore } from './triad-group-store'

type GitStatusSource = Pick<
  GitStatusResult,
  'entries' | 'readError' | 'didHitLimit' | 'statusLength'
>

export type TriadGroupOrchestratorDeps = {
  store: TriadGroupStore
  isFolderProject: (projectId: string) => Promise<boolean>
  provisionWorktree: (input: {
    projectId: string
    groupId: string
    name: string
    agent: string
  }) => Promise<TriadGuardResult<{ worktreeId: string; branch?: string }>>
  resolveWorktreePath: (worktreeId: string) => Promise<string | null>
  listWorktreePaths?: (projectId: string) => Promise<ReadonlyMap<string, string>>
  readGitStatus: (worktreePath: string) => Promise<GitStatusSource>
  getRoles: () => Promise<TriadRoleMap>
  runDagNode: TriadDagNodeRunner
  abortRunSessions?: (runId: string) => Promise<TriadGuardResult>
  registerRunTemplate?: (runId: string, template: TriadDagTemplate) => void
  now?: () => number
}

export type TriadGroupOrchestrator = {
  startGroup: (input: TriadStartGroupInput) => Promise<TriadStartGroupResult>
  cancelGroup: (groupId: string) => Promise<TriadGuardResult<TriadGroupRecord>>
  auditGroupScope: (groupId: string) => Promise<TriadGuardResult<TriadScopeAuditResult>>
  listGroupDiffs: (projectId: string) => Promise<TriadGroupDiffMapResult>
  syncGroupFromNodeEvent: (
    frame: Pick<TriadLiveDagNodeFrame, 'runId' | 'nodeId' | 'status' | 'reason'>
  ) => Promise<void>
}

const ACTIVE = new Set(['running', 'awaiting_gate'])
const fail = triadFail

function buildGroupTemplate(group: TriadGroupRecord): TriadDagTemplate {
  const base = createTriadTierWorkflowTemplate(group.tier)
  const scope = group.allowedPaths?.length
    ? `\nAllowed paths: ${group.allowedPaths.join(', ')}`
    : ''
  const block = `Demand group: ${group.title}\nGoal: ${group.goal}${scope}`
  const addGoal = (p?: string): string => (p ? `${p}\n\n${block}` : block)
  return {
    ...base,
    nodes: base.nodes.map((n) =>
      n.dependsOn.length ? n : { ...n, promptTemplate: addGoal(n.promptTemplate) }
    )
  }
}

function groupSlug(groupId: string): string {
  const safe = groupId.replace(/[^a-zA-Z0-9_-]/g, '').slice(-10)
  return safe ? `triad-grp-${safe}` : 'triad-grp'
}

export function createTriadGroupOrchestrator(
  deps: TriadGroupOrchestratorDeps
): TriadGroupOrchestrator {
  const now = (): number => deps.now?.() ?? Date.now()
  const runProgress = new Map<string, { total: number; done: Set<string> }>()

  const failGroup = async (
    group: TriadGroupRecord,
    code: string,
    message: string
  ): Promise<TriadStartGroupResult> => {
    const cb = evaluateTriadCircuitBreaker(
      { repeatCount: group.repeatFailureCount ?? 0, lastSignature: group.lastFailureSignature },
      message
    )
    await deps.store.saveGroup({
      ...group,
      status: cb.tripped ? 'circuit_broken' : 'failed',
      error: message,
      repeatFailureCount: cb.repeatCount,
      ...(cb.signature ? { lastFailureSignature: cb.signature } : {}),
      updatedAt: now()
    })
    return fail(cb.tripped ? 'circuit_broken' : code, message)
  }

  const startGroup = async (input: TriadStartGroupInput): Promise<TriadStartGroupResult> => {
    const group = await deps.store.getGroup(input.groupId)
    if (!group) {
      return fail('group_not_found', `Group ${input.groupId} was not found.`)
    }
    const list = await deps.store.loadGroups(group.projectId)
    if (!list.ok) {
      return fail('group_store_unreadable', list.warnings.join('; '))
    }
    const isFolder = await deps.isFolderProject(group.projectId)
    const limit = resolveTriadGroupConcurrency(input.concurrencyCap, isFolder)
    const busyCount = list.groups.filter((g) => g.id !== group.id && ACTIVE.has(g.status)).length
    if (busyCount >= limit) {
      return fail(
        'concurrency_limit_reached',
        isFolder
          ? 'Folder workspaces support 1 active demand group at a time.'
          : `Concurrency limit (${limit}) reached for this project.`
      )
    }
    const roles = await deps.getRoles()
    let pinnedWorktreeId = group.pinnedWorktreeId
    let branchName = group.branchName
    if (!pinnedWorktreeId) {
      if (isFolder) {
        pinnedWorktreeId = folderWorkspaceKey(group.projectId)
      } else {
        const agent = roles.executor.agent.trim() || roles.coordinator.agent.trim() || 'codex'
        const res = await deps.provisionWorktree({
          projectId: group.projectId,
          groupId: group.id,
          name: groupSlug(group.id),
          agent
        })
        if (!res.ok) {
          return failGroup(group, res.code, res.message)
        }
        pinnedWorktreeId = res.value.worktreeId
        branchName = res.value.branch ?? branchName
      }
    }
    const running: TriadGroupRecord = {
      ...group,
      status: 'running',
      pinnedWorktreeId,
      ...(branchName ? { branchName } : {}),
      updatedAt: now()
    }
    Reflect.deleteProperty(running, 'error')
    const saved = await deps.store.saveGroup(running)
    if (!saved.ok) {
      return saved
    }
    const template = buildGroupTemplate(running)
    deps.registerRunTemplate?.(running.runId, template)
    const step = await executeTriadDagStep({
      template,
      runId: running.runId,
      projectId: running.projectId,
      pinnedWorktreeId,
      roles,
      states: [],
      approvedGateIds: [],
      runner: deps.runDagNode
    })
    if (!step.ok) {
      return failGroup(
        running,
        step.code ?? 'group_step_failed',
        step.message ?? 'Group step failed.'
      )
    }
    const confirmedDone = step.states.filter(
      (s) => s.status === 'completed' && s.deliveryStatus !== 'journaled'
    )
    runProgress.set(running.runId, {
      total: template.nodes.length,
      done: new Set(confirmedDone.map((s) => s.nodeId))
    })
    const status = step.states.some((s) => s.status === 'awaiting_gate')
      ? 'awaiting_gate'
      : step.states.length > 0 && confirmedDone.length === step.states.length
        ? 'completed'
        : 'running'
    if (status === 'completed') {
      runProgress.delete(running.runId)
    }
    const done = await deps.store.saveGroup({ ...running, status, updatedAt: now() })
    if (!done.ok) {
      return done
    }
    return {
      ok: true,
      value: { group: done.value, states: step.states, paused: step.paused, stalled: step.stalled }
    }
  }

  const resetGroupDraft = async (group: TriadGroupRecord) => {
    runProgress.delete(group.runId)
    const next: TriadGroupRecord = { ...group, status: 'draft', updatedAt: now() }
    Reflect.deleteProperty(next, 'error')
    return deps.store.saveGroup(next)
  }

  const cancelGroup = async (groupId: string): Promise<TriadGuardResult<TriadGroupRecord>> => {
    const group = await deps.store.getGroup(groupId)
    if (!group) {
      return fail('group_not_found', `Group ${groupId} was not found.`)
    }
    const aborted = await deps.abortRunSessions?.(group.runId)
    return aborted && !aborted.ok ? aborted : resetGroupDraft(group)
  }

  const syncGroupFromNodeEvent = async (
    frame: Pick<TriadLiveDagNodeFrame, 'runId' | 'nodeId' | 'status' | 'reason'>
  ): Promise<void> => {
    const loaded = await deps.store.loadGroups()
    const group = loaded.ok
      ? loaded.groups.find((g) => g.runId === frame.runId && ACTIVE.has(g.status))
      : undefined
    if (!group) {
      return
    }
    if (frame.status === 'failed') {
      runProgress.delete(group.runId)
      await failGroup(group, 'group_node_failed', frame.reason ?? 'Node execution failed.')
    } else if (frame.status === 'cancelled') {
      await resetGroupDraft(group)
    } else if (frame.status === 'completed') {
      const tracker = runProgress.get(group.runId)
      if (!tracker) {
        return
      }
      tracker.done.add(frame.nodeId)
      if (tracker.done.size >= tracker.total) {
        runProgress.delete(group.runId)
        await deps.store.saveGroup({ ...group, status: 'completed', updatedAt: now() })
      }
    }
  }

  const auditGroupScope = async (
    groupId: string
  ): Promise<TriadGuardResult<TriadScopeAuditResult>> => {
    const group = await deps.store.getGroup(groupId)
    if (!group) {
      return fail('group_not_found', `Group ${groupId} was not found.`)
    }
    const allowed = group.allowedPaths ?? []
    if (!group.pinnedWorktreeId) {
      return { ok: true, value: evaluateTriadGroupScopeAudit([], allowed) }
    }
    const wtPath = await deps.resolveWorktreePath(group.pinnedWorktreeId)
    if (!wtPath) {
      return fail('worktree_not_found', 'Group worktree was not found.')
    }
    const entries = (await deps.readGitStatus(wtPath)).entries
    return {
      ok: true,
      value: evaluateTriadGroupScopeAudit(
        entries.map((e) => e.path),
        allowed
      )
    }
  }

  const listGroupDiffs = async (projectId: string): Promise<TriadGroupDiffMapResult> => {
    const loaded = await deps.store.loadGroups(projectId)
    if (!loaded.ok) {
      return { ok: false, diffs: {}, error: loaded.warnings.join('; ') }
    }
    const pathMap = deps.listWorktreePaths ? await deps.listWorktreePaths(projectId) : null
    const diffs: Record<string, TriadWorktreeDiffSummary> = {}
    for (const group of loaded.groups) {
      const worktreeId = group.pinnedWorktreeId
      if (!worktreeId) {
        continue
      }
      try {
        const wtPath = pathMap
          ? (pathMap.get(worktreeId) ?? null)
          : await deps.resolveWorktreePath(worktreeId)
        if (wtPath) {
          diffs[group.id] = summarizeGitStatusForTriadNode(
            worktreeId,
            await deps.readGitStatus(wtPath)
          )
        }
      } catch (caught) {
        diffs[group.id] = {
          worktreeId,
          available: false,
          fileCount: 0,
          added: 0,
          removed: 0,
          error: errorMessage(caught)
        }
      }
    }
    return { ok: true, diffs }
  }

  return { startGroup, cancelGroup, auditGroupScope, listGroupDiffs, syncGroupFromNodeEvent }
}
