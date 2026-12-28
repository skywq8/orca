import {
  TRIAD_DEFAULT_AUTONOMY_POLICY,
  type TriadAutonomyCritiqueSeverity,
  type TriadAutonomyOrchestrationTier,
  type TriadAutonomyPolicy,
  type TriadCritiqueGateDecision
} from './triad-autonomy-policy'

export {
  TRIAD_DEFAULT_AUTONOMY_POLICY,
  decodeTriadAutonomyPolicy,
  type TriadAutonomyCritiqueSeverity,
  type TriadAutonomyLimits,
  type TriadAutonomyOrchestrationTier,
  type TriadAutonomyPolicy,
  type TriadAutonomyRequirementMode,
  type TriadAutonomySafetyGates,
  type TriadCritiqueGateDecision
} from './triad-autonomy-policy'

export type TriadAutonomyCritiqueItem = {
  readonly severity: TriadAutonomyCritiqueSeverity
  readonly summary: string
  readonly evidence: string
}

export type TriadCritiqueGateResult = {
  readonly decision: TriadCritiqueGateDecision
  readonly items: TriadAutonomyCritiqueItem[]
  readonly truncated: boolean
}

export type TriadAutonomyStopReason =
  | 'p0-disagreement'
  | 'quota-exhausted'
  | 'tool-gate-failed'
  | 'user-paused'
  | 'repeated-error-fingerprint'
  | 'budget-limit'
  | 'rate-limit'
  | 'no-progress-limit'
  | 'max-rounds'
  | 'completed'

export type TriadAutonomyLoopState = {
  readonly completedRounds: number
  readonly consecutiveNoProgressRounds: number
  readonly totalAgentCalls: number
  readonly callsInLastHour: number
  readonly spentUsd?: number
  readonly errorFingerprints: readonly string[]
  readonly hasP0Disagreement?: boolean
  readonly quotaExhausted?: boolean
  readonly toolGateFailed?: boolean
  readonly userPaused?: boolean
  readonly goalCompleted?: boolean
}

export function evaluateTriadCritiqueGate(
  items: readonly TriadAutonomyCritiqueItem[],
  maxItems = TRIAD_DEFAULT_AUTONOMY_POLICY.limits.maxCritiqueItems
): TriadCritiqueGateResult {
  const cap = Math.max(1, Math.min(5, Math.floor(maxItems)))
  const decision: TriadCritiqueGateDecision = items.some((item) => item.severity === 'P0')
    ? 'escalate-p0'
    : items.length > 0
      ? 'revise'
      : 'approved'
  return { decision, items: items.slice(0, cap), truncated: items.length > cap }
}

export function recommendTriadOrchestrationTier(input: {
  estimatedFiles: number
  parallelIndependentGroups?: number
}): TriadAutonomyOrchestrationTier {
  if ((input.parallelIndependentGroups ?? 1) >= 2 || input.estimatedFiles >= 6) {
    return 't2-squad'
  }
  return input.estimatedFiles >= 2 ? 't1-duo' : 't0-solo'
}

function hasRepeatedFingerprint(fingerprints: readonly string[], limit: number): boolean {
  const counts = new Map<string, number>()
  for (const raw of fingerprints) {
    const key = raw.trim()
    if (!key) {
      continue
    }
    const next = (counts.get(key) ?? 0) + 1
    if (next >= limit) {
      return true
    }
    counts.set(key, next)
  }
  return false
}

export function evaluateTriadAutonomyLoopStop(
  state: TriadAutonomyLoopState,
  policy: TriadAutonomyPolicy = TRIAD_DEFAULT_AUTONOMY_POLICY
): TriadAutonomyStopReason | null {
  const { limits } = policy
  if (state.hasP0Disagreement) {
    return 'p0-disagreement'
  }
  if (state.quotaExhausted) {
    return 'quota-exhausted'
  }
  if (state.toolGateFailed) {
    return 'tool-gate-failed'
  }
  if (state.userPaused) {
    return 'user-paused'
  }
  if (hasRepeatedFingerprint(state.errorFingerprints, limits.maxRepeatedFingerprint)) {
    return 'repeated-error-fingerprint'
  }
  const spendHit = limits.maxSpendUsd !== undefined && (state.spentUsd ?? 0) >= limits.maxSpendUsd
  if (state.totalAgentCalls >= limits.maxTotalAgentCalls || spendHit) {
    return 'budget-limit'
  }
  if (state.callsInLastHour >= limits.maxCallsPerHour) {
    return 'rate-limit'
  }
  if (state.consecutiveNoProgressRounds >= limits.maxNoProgressRounds) {
    return 'no-progress-limit'
  }
  if (limits.maxTotalRounds !== null && state.completedRounds >= limits.maxTotalRounds) {
    return 'max-rounds'
  }
  return state.goalCompleted ? 'completed' : null
}
