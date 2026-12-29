import {
  decodeTriadAutonomyPolicy,
  TRIAD_DEFAULT_AUTONOMY_POLICY,
  type TriadAutonomyOrchestrationTier,
  type TriadAutonomyPolicy,
  type TriadAutonomyStopReason
} from './triad-autonomy-contract'
import { isRecord, triadFail } from './triad-guards'
import type { TriadGuardResult } from './triad-types'

export const TRIAD_AUTONOMY_IPC_CHANNELS = {
  startAutonomy: 'triad:startAutonomy',
  pauseAutonomy: 'triad:pauseAutonomy',
  getAutonomyStatus: 'triad:getAutonomyStatus'
} as const

export type TriadAutonomyIpcHandleChannel =
  (typeof TRIAD_AUTONOMY_IPC_CHANNELS)[keyof typeof TRIAD_AUTONOMY_IPC_CHANNELS]

export const TRIAD_AUTONOMY_IPC_HANDLE_CHANNELS: readonly TriadAutonomyIpcHandleChannel[] =
  Object.values(TRIAD_AUTONOMY_IPC_CHANNELS)

const CHANNEL_SET: ReadonlySet<string> = new Set(TRIAD_AUTONOMY_IPC_HANDLE_CHANNELS)

export function isTriadAutonomyIpcChannel(
  channel: string
): channel is TriadAutonomyIpcHandleChannel {
  return CHANNEL_SET.has(channel)
}

export type TriadAutonomyPitfallCard = {
  readonly fingerprint: string
  readonly summary: string
  readonly evidence: string
}

export type TriadAutonomyStatusKind = 'idle' | 'running' | 'completed' | 'stopped' | 'failed'

export type TriadAutonomyStatusStopReason =
  | TriadAutonomyStopReason
  | 'value-gate-empty'
  | 'invalid-input'
  | null

export type TriadAutonomyStatusSnapshot = {
  readonly projectId: string
  readonly runId: string | null
  readonly status: TriadAutonomyStatusKind
  readonly goal: string
  readonly mode: TriadAutonomyPolicy['mode']
  readonly stopReason: TriadAutonomyStatusStopReason
  readonly tier: TriadAutonomyOrchestrationTier | null
  readonly integrationBranch: string | null
  readonly refineryPassed: boolean
  readonly completedRounds: number
  readonly totalAgentCalls: number
  readonly pitfallCandidates: readonly TriadAutonomyPitfallCard[]
  readonly errorFingerprints: readonly string[]
  readonly pauseRequested: boolean
  readonly updatedAt: number
  readonly detail?: string
}

export type TriadStartAutonomyInput = {
  readonly projectId: string
  readonly goal: string
  readonly policy?: unknown
  readonly brainstormAgents?: readonly string[]
}

export type TriadDecodedStartAutonomyInput = {
  readonly projectId: string
  readonly goal: string
  readonly policy: TriadAutonomyPolicy
  readonly brainstormAgents?: readonly string[]
}

export type TriadPauseAutonomyInput = {
  readonly projectId: string
}

export type TriadGetAutonomyStatusInput = {
  readonly projectId: string
}

export type TriadAutonomyPreloadApi = {
  startAutonomy: (
    input: TriadStartAutonomyInput
  ) => Promise<TriadGuardResult<TriadAutonomyStatusSnapshot>>
  pauseAutonomy: (
    input: TriadPauseAutonomyInput
  ) => Promise<TriadGuardResult<TriadAutonomyStatusSnapshot>>
  getAutonomyStatus: (
    input: TriadGetAutonomyStatusInput
  ) => Promise<TriadGuardResult<TriadAutonomyStatusSnapshot>>
}

export function createIdleTriadAutonomySnapshot(
  projectId: string,
  nowMs = Date.now()
): TriadAutonomyStatusSnapshot {
  return {
    projectId,
    runId: null,
    status: 'idle',
    goal: '',
    mode: TRIAD_DEFAULT_AUTONOMY_POLICY.mode,
    stopReason: null,
    tier: null,
    integrationBranch: null,
    refineryPassed: false,
    completedRounds: 0,
    totalAgentCalls: 0,
    pitfallCandidates: [],
    errorFingerprints: [],
    pauseRequested: false,
    updatedAt: nowMs
  }
}

export function decodeTriadProjectIdInput(
  raw: unknown,
  label: string
): TriadGuardResult<{ readonly projectId: string }> {
  if (!isRecord(raw) || typeof raw.projectId !== 'string') {
    return triadFail('invalid_payload', `Invalid ${label} payload.`)
  }
  const projectId = raw.projectId.trim()
  if (projectId.length === 0) {
    return triadFail('invalid_payload', `Invalid ${label} projectId.`)
  }
  return { ok: true, value: { projectId } }
}

export function decodeTriadStartAutonomyInput(
  raw: unknown
): TriadGuardResult<TriadDecodedStartAutonomyInput> {
  if (!isRecord(raw) || typeof raw.projectId !== 'string' || typeof raw.goal !== 'string') {
    return triadFail('invalid_payload', 'Invalid startAutonomy payload.')
  }
  const projectId = raw.projectId.trim()
  const goal = raw.goal.trim()
  if (projectId.length === 0 || goal.length === 0) {
    return triadFail('invalid_payload', 'startAutonomy requires non-empty projectId and goal.')
  }
  const policy = decodeTriadAutonomyPolicy(raw.policy ?? {})
  if (!policy.ok) {
    return policy
  }
  let brainstormAgents: string[] | undefined
  if (raw.brainstormAgents !== undefined) {
    if (
      !Array.isArray(raw.brainstormAgents) ||
      !raw.brainstormAgents.every((item): item is string => typeof item === 'string')
    ) {
      return triadFail('invalid_payload', 'brainstormAgents must be an array of strings.')
    }
    brainstormAgents = raw.brainstormAgents.map((item) => item.trim()).filter(Boolean)
  }
  return {
    ok: true,
    value: {
      projectId,
      goal,
      policy: policy.value,
      ...(brainstormAgents !== undefined ? { brainstormAgents } : {})
    }
  }
}
