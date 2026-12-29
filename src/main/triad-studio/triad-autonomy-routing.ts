import type { RateLimitState } from '../../shared/agent-usage/rate-limits/rate-limit-types'
import type {
  TriadAutonomyCritiqueItem,
  TriadAutonomyLoopState,
  TriadAutonomyOrchestrationTier,
  TriadAutonomyStopReason
} from '../../shared/triad-studio/triad-autonomy-contract'
import {
  resolveTriadQuotaProvider,
  selectTriadRoleCandidate,
  type TriadQuotaRoleTier
} from '../../shared/triad-studio/triad-quota-router'
import type { TriadGuardResult } from '../../shared/triad-studio/triad-types'
import type { TriadNodeLaunchEnvelope } from './triad-launch-options'
import {
  buildPitfallCandidateProposal,
  type TriadPitfallCandidate
} from './triad-autonomy-role-policy'
import type { TriadHostBuildSemaphore } from './triad-write-scope-preflight'

type RolePool = 'planner' | 'executor'
type RouteOpts = { key: RolePool; cur: string; ex: string; h: boolean }

export type TriadAutonomyProposal = {
  id: string
  goal: string
  allowedPaths: readonly string[]
  estimatedFiles: number
  valueScore: number
}
export type TriadAgentRequest = {
  agent: string
  prompt: string
  launchEnvelope: TriadNodeLaunchEnvelope
  worktreeId?: string
}
export type TriadAgentReply = {
  evidence?: string[]
  proposals?: TriadAutonomyProposal[]
  critiques?: TriadAutonomyCritiqueItem[]
  ok?: boolean
  diffStat?: string
  generatorThought?: string
  error?: string
}
export type TriadQuotaSwitchOutcome = { switched: boolean; agent?: string }
export type TriadQuotaSwitchFn = (
  tier: TriadQuotaRoleTier,
  agent: string
) => Promise<TriadQuotaSwitchOutcome> | TriadQuotaSwitchOutcome

type GateResult = Promise<{ ok: boolean; detail?: string }>
type MergeResult = Promise<TriadGuardResult<{ integrationBranch: string }>>
type TreeResult = Promise<TriadGuardResult<{ worktreeId: string }>>
type ProposalList = readonly TriadAutonomyProposal[]

export type TriadAutonomyEngineDeps = {
  runAgent: (request: TriadAgentRequest) => Promise<TriadAgentReply>
  runRefineryGate: (p: string, b: string | null, g: ProposalList) => GateResult
  bigMerge?: (p: string, g: readonly string[]) => MergeResult
  provisionWorktree?: (g: TriadAutonomyProposal) => TreeResult
  teardownWorktree?: (groupId: string, worktreeId: string) => Promise<TriadGuardResult>
  detectAgents: () => Promise<readonly string[]> | readonly string[]
  getRateLimits: () => Promise<RateLimitState> | RateLimitState
  brainstormAgents?: readonly string[]
  trySameProviderSwitch?: TriadQuotaSwitchFn
  switchAccountAfterLimit?: TriadQuotaSwitchFn
  switchAntigravityAfterLimit?: TriadQuotaSwitchFn
  refinerySemaphore?: TriadHostBuildSemaphore
}
export type TriadAutonomyRunInput = { projectId: string; goal: string; policy?: unknown }
export type TriadAutonomyEngineStopReason =
  | TriadAutonomyStopReason
  | 'value-gate-empty'
  | 'invalid-input'
export type TriadAutonomyRunStatus = 'completed' | 'stopped' | 'failed'
export type TriadAutonomyRunResult = {
  ok: boolean
  status: TriadAutonomyRunStatus
  stopReason: TriadAutonomyEngineStopReason
  tier: TriadAutonomyOrchestrationTier | null
  integrationBranch: string | null
  refineryPassed: boolean
  pitfallCandidates: TriadPitfallCandidate[]
  pushed: boolean
  stoppedAtIntegrationBranch: boolean
  completedRounds: number
  totalAgentCalls: number
  errorFingerprints: string[]
}

export const isValuableProposal = (p: TriadAutonomyProposal): boolean =>
  p.goal.trim() !== '' && p.allowedPaths.length > 0 && p.valueScore >= 50 && p.estimatedFiles > 0

export class LoopStop extends Error {
  readonly reason: TriadAutonomyEngineStopReason
  constructor(reason: TriadAutonomyEngineStopReason, message = '') {
    super(message)
    this.reason = reason
  }
}

export function buildRunResult(
  state: TriadAutonomyLoopState,
  seeds: readonly TriadPitfallCandidate[],
  tier: TriadAutonomyOrchestrationTier | null,
  branch: string | null,
  refineryPassed: boolean,
  reason: TriadAutonomyEngineStopReason
): TriadAutonomyRunResult {
  const bad = reason === 'invalid-input' || reason === 'tool-gate-failed'
  return {
    ok: reason === 'completed' || reason === 'value-gate-empty',
    status: reason === 'completed' ? 'completed' : bad ? 'failed' : 'stopped',
    stopReason: reason,
    tier,
    integrationBranch: branch,
    refineryPassed,
    pitfallCandidates: buildPitfallCandidateProposal(seeds).candidates,
    pushed: false,
    stoppedAtIntegrationBranch: true,
    completedRounds: state.completedRounds,
    totalAgentCalls: state.totalAgentCalls,
    errorFingerprints: [...state.errorFingerprints]
  }
}

export const switchRole = async (deps: TriadAutonomyEngineDeps, key: RolePool, cur: string) => {
  const anti = resolveTriadQuotaProvider(cur) === 'antigravity'
  const fallback = anti ? deps.switchAntigravityAfterLimit : deps.switchAccountAfterLimit
  const fn = deps.trySameProviderSwitch ?? fallback
  return fn ? fn(key, cur) : { switched: false }
}

const readDetected = async (deps: TriadAutonomyEngineDeps): Promise<string[]> => {
  const items = (await deps.detectAgents()).map((agent) => agent.trim()).filter(Boolean)
  return Array.from(new Set(items))
}

const hasAgent = (agents: readonly string[], candidate: string): boolean =>
  agents.some((agent) => agent.toLowerCase() === candidate.toLowerCase())

const validNext = (next: string, exclude: string, detected: readonly string[]): boolean =>
  next.length > 0 && next.toLowerCase() !== exclude.trim().toLowerCase() && hasAgent(detected, next)

export const routeRoleAgent = async (deps: TriadAutonomyEngineDeps, o: RouteOpts) => {
  const detected = await readDetected(deps)
  const seed = o.key === 'planner' ? deps.brainstormAgents?.[0]?.trim() : undefined
  const current = o.cur.trim() || seed || detected[0] || ''
  const base = {
    tier: o.key,
    detectedAgents: detected,
    rateLimits: await deps.getRateLimits(),
    excludeAgent: o.ex,
    preferHeterogeneousVerifier: o.h,
    currentAgent: current || undefined,
    nowMs: Date.now()
  }
  const probe = selectTriadRoleCandidate({ ...base, sameProviderBackupCount: 1 })
  if (probe.action !== 'switch-same-provider-account') {
    return probe.action === 'halt-quota-exhausted'
      ? { agent: '', exhausted: true }
      : { agent: probe.agent, exhausted: false }
  }
  const switched = await switchRole(deps, o.key, current)
  const next = switched.agent?.trim() ?? ''
  if (switched.switched && validNext(next, o.ex, detected)) {
    return { agent: next, exhausted: false }
  }
  const fallback = selectTriadRoleCandidate({
    ...base,
    sameProviderBackupCount: 0,
    forceSwitchCurrent: true
  })
  return fallback.action === 'halt-quota-exhausted'
    ? { agent: '', exhausted: true }
    : { agent: fallback.agent, exhausted: false }
}

export async function resolveBrainstormAgents(deps: TriadAutonomyEngineDeps) {
  const detected = await readDetected(deps)
  const byKey = new Map(detected.map((agent) => [agent.toLowerCase(), agent]))
  const configured = Array.from(
    new Set((deps.brainstormAgents ?? []).map((item) => item.trim().toLowerCase()).filter(Boolean))
  )
  const agents = new Set<string>()
  const rateLimits = await deps.getRateLimits()
  for (const key of configured) {
    const agent = byKey.get(key)
    if (!agent) {
      continue
    }
    const probe = selectTriadRoleCandidate({
      tier: 'planner',
      detectedAgents: detected,
      rateLimits,
      currentAgent: agent,
      sameProviderBackupCount: 1,
      nowMs: Date.now()
    })
    if (probe.action !== 'switch-same-provider-account') {
      agents.add(agent)
      continue
    }
    const switched = await switchRole(deps, 'planner', agent)
    const next = switched.agent?.trim() ?? ''
    const nextAgent = byKey.get(next.toLowerCase())
    if (switched.switched && next && nextAgent) {
      agents.add(nextAgent)
    }
  }
  return { agents: [...agents], exhausted: agents.size === 0 }
}
