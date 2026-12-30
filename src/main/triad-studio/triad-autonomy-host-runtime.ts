import type { RateLimitState } from '../../shared/agent-usage/rate-limits/rate-limit-types'
import { errorMessage } from '../../shared/errors/error-message'
import { wslDistroForCommand } from '../../shared/file-access/wsl-paths'
import type { TriadDecodedStartAutonomyInput } from '../../shared/triad-studio/triad-autonomy-channels'
import { evaluateTriadGroupScopeAudit } from '../../shared/triad-studio/triad-group-contract'
import { isRecord, triadFail } from '../../shared/triad-studio/triad-guards'
import type * as live from '../../shared/triad-studio/triad-live-events'
import { isTriadIntegrationBranch } from '../../shared/triad-studio/triad-merge-contract'
import type { TriadGuardResult } from '../../shared/triad-studio/triad-types'
import { createTriadAutonomyEngine } from './triad-autonomy-engine'
import type {
  TriadAutonomyAgentContext,
  TriadAutonomyAgentHooks
} from './triad-autonomy-agent-runner'
import type * as rp from './triad-autonomy-role-policy'
import type { TriadGroupMergeOrchestrator } from './triad-group-merge-orchestrator'
import * as sp from './triad-write-scope-preflight'

type GitOpts = { wslDistro?: string }
type GitStatus = {
  entries: readonly { path: string; area?: string; conflictKind?: unknown }[]
  readError?: string
}
type GitOps = {
  readStatus: (p: string, o?: GitOpts) => Promise<GitStatus>
  detectConflictOperation: (p: string, o?: GitOpts) => Promise<string | null>
  listCommittedFiles: (p: string, base: string, head: string, o?: GitOpts) => Promise<string[]>
  resolveDefaultBaseRef: (p: string, o?: GitOpts) => Promise<string>
}
type Proposals = readonly rp.TriadAutonomyProposal[]
type Delta = { sessionId: string; text: string }
type Hooks = TriadAutonomyAgentHooks
type GateRes = { ok: boolean; detail?: string }
type VerifyFn = (p: string, b: string | null, g: Proposals) => Promise<GateRes> | GateRes

export type TriadAutonomyHostRuntimeDeps = {
  getRateLimits: (() => Promise<RateLimitState>) | null
  readInstalledAgents: () => Promise<unknown>
  provisionWorktree: (
    pid: string,
    gid: string,
    proposal?: rp.TriadAutonomyProposal
  ) => Promise<TriadGuardResult<{ worktreeId: string }>>
  teardownWorktree: (worktreeId: string, groupId?: string) => Promise<TriadGuardResult>
  cleanupStaleEphemeralGroups?: (projectId: string) => Promise<TriadGuardResult>
  mergeOrchestrator: Pick<TriadGroupMergeOrchestrator, 'executeBigMerge'>
  resolveTargetPath: (pid: string, branch: string | null) => Promise<string | null>
  git: GitOps
  verifyPostMerge?: VerifyFn
  runAgent?: (
    req: rp.TriadAgentRequest,
    hooks: Hooks,
    ctx: TriadAutonomyAgentContext
  ) => Promise<rp.TriadAgentReply>
  getExistingLiveBus?: () => Promise<{ emitDelta: (d: Delta) => boolean | void }> | null
  broadcastDelta?: (frame: live.TriadLiveAgentOutputFrame) => void
  semaphore?: sp.TriadHostBuildSemaphore
  now?: () => number
}

const failGate = (detail: string): GateRes => ({ ok: false, detail })
const NO_LIMITS = 'RateLimitService is unavailable.'
const NO_AGENT = 'autonomy_agent_runner_unconfigured'

export function normalizeInstalledAgentList(raw: unknown): string[] {
  const src = Array.isArray(raw)
    ? raw
    : isRecord(raw) && Array.isArray(raw.agents)
      ? raw.agents
      : []
  const out = new Set<string>()
  for (const x of src) {
    if (typeof x === 'string' && x.trim()) {
      out.add(x.trim())
    }
  }
  return [...out]
}

export function createTriadAutonomyHostRuntime(deps: TriadAutonomyHostRuntimeDeps) {
  const semaphore = deps.semaphore ?? sp.createHostBuildSemaphore(1)
  const mergedInfo = new Map<string, { path: string; baseRef: string }>()
  const now = (): number => deps.now?.() ?? Date.now()
  let seq = 0

  const broadcast = (d: Delta): void => {
    seq += 1
    deps.broadcastDelta?.({
      kind: 'agent-output-delta',
      seq,
      timestamp: now(),
      runId: d.sessionId,
      ...d
    })
  }
  const emitDelta = (d: Delta): void => {
    const bus = deps.getExistingLiveBus?.() ?? null
    if (!bus) {
      broadcast(d)
      return
    }
    void bus.then(
      (b) => b.emitDelta(d),
      () => broadcast(d)
    )
  }
  const preflightStart = (
    input?: Pick<TriadDecodedStartAutonomyInput, 'projectId'>
  ): TriadGuardResult | Promise<TriadGuardResult> =>
    !deps.getRateLimits
      ? triadFail('rate_limits_unavailable', NO_LIMITS)
      : input?.projectId && deps.cleanupStaleEphemeralGroups
        ? deps.cleanupStaleEphemeralGroups(input.projectId)
        : { ok: true }

  const bigMerge = async (projectId: string, groupIds: readonly string[]) => {
    const req = { projectId, groupIds: [...groupIds], snapshotDirtyGroups: true }
    const res = await deps.mergeOrchestrator.executeBigMerge(req)
    if (!res.ok) {
      return res
    }
    const { status, conflictedGroupId, integrationBranch, integrationWorktreePath, baseRef } =
      res.value
    if (status !== 'merged') {
      const conf = status === 'conflicted'
      const msg = conf
        ? `Merge conflicted: ${conflictedGroupId ?? 'unknown'}.`
        : `Merge not merged: ${status}.`
      return triadFail(conf ? 'autonomy_merge_conflicted' : 'autonomy_merge_not_merged', msg)
    }
    mergedInfo.set(`${projectId}:${integrationBranch}`, { path: integrationWorktreePath, baseRef })
    return { ok: true as const, value: { integrationBranch } }
  }

  const runRefineryGate = async (projectId: string, branch: string | null, chosen: Proposals) => {
    if (branch !== null && !isTriadIntegrationBranch(branch)) {
      return failGate(`Refinery rejected non-integration branch: ${branch}.`)
    }
    const cached = branch !== null ? mergedInfo.get(`${projectId}:${branch}`) : undefined
    const target = cached?.path ?? (await deps.resolveTargetPath(projectId, branch))
    if (!target) {
      return failGate(branch !== null ? 'Integration worktree not found.' : 'Repository not found.')
    }
    const distro = wslDistroForCommand(target)
    const opts = distro ? { wslDistro: distro } : {}
    const op = await deps.git.detectConflictOperation(target, opts)
    if (op !== null && op !== 'unknown') {
      return failGate(`Refinery detected active git operation: ${op}.`)
    }
    const status = await deps.git.readStatus(target, opts)
    if (status.readError) {
      return failGate(status.readError)
    }
    if (status.entries.some((e) => e.area === 'conflicted' || e.conflictKind !== undefined)) {
      return failGate('Refinery detected unmerged conflict entries.')
    }
    let committed: string[] = []
    if (branch !== null) {
      try {
        const base = cached?.baseRef || (await deps.git.resolveDefaultBaseRef(target, opts))
        committed = await deps.git.listCommittedFiles(target, base, 'HEAD', opts)
      } catch (e) {
        return failGate(`Refinery failed to inspect merged commits: ${errorMessage(e)}`)
      }
    }
    const changed = [...new Set([...committed, ...status.entries.map((e) => e.path)])]
    const audit = evaluateTriadGroupScopeAudit(
      changed,
      chosen.flatMap((g) => g.allowedPaths)
    )
    if (!audit.ok) {
      const sec = audit.blockedSecrets.length > 0
      const bad = (sec ? audit.blockedSecrets : audit.outOfScope).join(', ')
      return failGate(`Refinery blocked ${sec ? 'secrets' : 'out-of-scope'}: ${bad}.`)
    }
    return deps.verifyPostMerge
      ? deps.verifyPostMerge(target, branch, chosen)
      : failGate('post_merge_verifier_unconfigured')
  }

  const runEngine = (input: TriadDecodedStartAutonomyInput, hooks: Hooks, runId?: string) =>
    createTriadAutonomyEngine({
      brainstormAgents: input.brainstormAgents,
      refinerySemaphore: semaphore,
      detectAgents: async () => normalizeInstalledAgentList(await deps.readInstalledAgents()),
      getRateLimits: () => deps.getRateLimits?.() ?? Promise.reject(new Error(NO_LIMITS)),
      trySameProviderSwitch: () => ({ switched: false }),
      provisionWorktree: (g) => deps.provisionWorktree(input.projectId, g.id, g),
      teardownWorktree: (groupId, id) => deps.teardownWorktree(id, groupId),
      isPauseRequested: hooks.isPauseRequested,
      bigMerge,
      runRefineryGate,
      runAgent: async (req) =>
        deps.runAgent
          ? deps.runAgent(req, hooks, {
              projectId: input.projectId,
              ...(runId ? { runId } : {})
            })
          : { error: hooks.isPauseRequested() ? 'user-paused' : NO_AGENT }
    }).run({ projectId: input.projectId, goal: input.goal, policy: input.policy })

  return { preflightStart, emitDelta, runEngine, bigMerge, runRefineryGate }
}
