import { isRecord, triadFail } from './triad-guards'
import type { TriadGuardResult } from './triad-types'

export type TriadAutonomyRequirementMode = 'evidence' | 'brainstorm'
export type TriadAutonomyOrchestrationTier = 't0-solo' | 't1-duo' | 't2-squad'
export type TriadAutonomyCritiqueSeverity = 'P0' | 'P1' | 'P2'
export type TriadCritiqueGateDecision = 'approved' | 'revise' | 'escalate-p0'

export type TriadAutonomySafetyGates = {
  readonly allowAutoPush: false
  readonly allowMainOrUpstreamTouch: false
  readonly allowSecretFileAccess: false
  readonly allowDataDeletion: false
  readonly allowAgentsMdEdit: false
  readonly allowSharedGuardConcurrency: false
  readonly stopAtIntegrationBranch: true
  readonly requirePostMergeVerification: true
}

export type TriadAutonomyLimits = {
  readonly maxParallelGroups: number
  readonly maxNoProgressRounds: number
  readonly maxTotalRounds: number | null
  readonly maxCritiqueItems: number
  readonly maxRepeatedFingerprint: number
  readonly maxTotalAgentCalls: number
  readonly maxCallsPerHour: number
  readonly maxSpendUsd?: number
}

export type TriadAutonomyPolicy = {
  readonly mode: TriadAutonomyRequirementMode
  readonly preferHeterogeneousVerifier: boolean
  readonly limits: TriadAutonomyLimits
  readonly safetyGates: TriadAutonomySafetyGates
}

const IMMUTABLE_SAFETY_GATES: TriadAutonomySafetyGates = {
  allowAutoPush: false,
  allowMainOrUpstreamTouch: false,
  allowSecretFileAccess: false,
  allowDataDeletion: false,
  allowAgentsMdEdit: false,
  allowSharedGuardConcurrency: false,
  stopAtIntegrationBranch: true,
  requirePostMergeVerification: true
}

export const TRIAD_DEFAULT_AUTONOMY_POLICY: TriadAutonomyPolicy = {
  mode: 'evidence',
  preferHeterogeneousVerifier: true,
  limits: {
    maxParallelGroups: 3,
    maxNoProgressRounds: 2,
    maxTotalRounds: 5,
    maxCritiqueItems: 5,
    maxRepeatedFingerprint: 2,
    maxTotalAgentCalls: 40,
    maxCallsPerHour: 60
  },
  safetyGates: IMMUTABLE_SAFETY_GATES
}

const LIMIT_BOUNDS: readonly (readonly [keyof TriadAutonomyLimits, number, number])[] = [
  ['maxParallelGroups', 1, 5],
  ['maxNoProgressRounds', 1, 5],
  ['maxCritiqueItems', 1, 5],
  ['maxRepeatedFingerprint', 1, 3],
  ['maxTotalAgentCalls', 1, 200],
  ['maxCallsPerHour', 1, 300]
]

function decodeLimits(raw: unknown): TriadGuardResult<TriadAutonomyLimits> {
  if (raw === undefined) {
    return { ok: true, value: TRIAD_DEFAULT_AUTONOMY_POLICY.limits }
  }
  if (!isRecord(raw)) {
    return triadFail('invalid_autonomy_policy', 'limits must be an object.')
  }
  const next = { ...TRIAD_DEFAULT_AUTONOMY_POLICY.limits }
  for (const [key, min, max] of LIMIT_BOUNDS) {
    const value = raw[key]
    if (value === undefined) {
      continue
    }
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
      return triadFail('invalid_autonomy_limit', `${key} must be an integer ${min}..${max}.`)
    }
    if (key !== 'maxSpendUsd') {
      next[key] = value
    }
  }
  const rounds = raw.maxTotalRounds
  if (rounds !== undefined) {
    if (
      rounds !== null &&
      (typeof rounds !== 'number' || !Number.isInteger(rounds) || rounds < 1 || rounds > 10)
    ) {
      return triadFail('invalid_autonomy_limit', 'maxTotalRounds must be null or integer 1..10.')
    }
    next.maxTotalRounds = rounds
  }
  const spend = raw.maxSpendUsd
  if (spend !== undefined) {
    if (typeof spend !== 'number' || !Number.isFinite(spend) || spend <= 0 || spend > 500) {
      return triadFail('invalid_autonomy_limit', 'maxSpendUsd must be in (0, 500].')
    }
    next.maxSpendUsd = spend
  }
  return { ok: true, value: next }
}

export function decodeTriadAutonomyPolicy(raw: unknown): TriadGuardResult<TriadAutonomyPolicy> {
  if (!isRecord(raw)) {
    return triadFail('invalid_autonomy_policy', 'Autonomy policy must be an object.')
  }
  const mode = raw.mode === undefined ? TRIAD_DEFAULT_AUTONOMY_POLICY.mode : raw.mode
  if (mode !== 'evidence' && mode !== 'brainstorm') {
    return triadFail('invalid_autonomy_mode', "mode must be 'evidence' or 'brainstorm'.")
  }
  const preferHetero =
    raw.preferHeterogeneousVerifier === undefined ? true : raw.preferHeterogeneousVerifier
  if (typeof preferHetero !== 'boolean') {
    return triadFail('invalid_autonomy_policy', 'preferHeterogeneousVerifier must be a boolean.')
  }
  if (raw.safetyGates !== undefined) {
    if (!isRecord(raw.safetyGates)) {
      return triadFail('unsafe_autonomy_gate', 'safetyGates must be an object.')
    }
    for (const [key, required] of Object.entries(IMMUTABLE_SAFETY_GATES)) {
      if (raw.safetyGates[key] !== undefined && raw.safetyGates[key] !== required) {
        return triadFail('unsafe_autonomy_gate', `Safety gate ${key} cannot be relaxed.`)
      }
    }
  }
  const limits = decodeLimits(raw.limits)
  if (!limits.ok) {
    return limits
  }
  return {
    ok: true,
    value: {
      mode,
      preferHeterogeneousVerifier: preferHetero,
      limits: limits.value,
      safetyGates: IMMUTABLE_SAFETY_GATES
    }
  }
}
