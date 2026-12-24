import type { TRIAD_CONFIG_SCHEMA_VERSION } from './triad-channels'

export type TriadRole = 'coordinator' | 'executor' | 'advisor'

export type TriadFlowMode = 'semi-auto' | 'full-auto'

export type TriadRoleAssignment = {
  agent: string
  model?: string
  reasoningEffort?: string
  enabled: boolean
}

export type TriadRoleMap = Record<TriadRole, TriadRoleAssignment>

export type TriadPersistedConfig = {
  version: typeof TRIAD_CONFIG_SCHEMA_VERSION
  confirmedByUser: boolean
  flowMode: TriadFlowMode
  roles: TriadRoleMap
  arenaMaxConcurrency: number
  advisorPromptTemplate: string
  dotWaveEnabled: boolean
}

export type TriadRunMode = 'pipeline' | 'arena'

export type TriadWorkspaceKind = 'git' | 'folder'

export type TriadStageStatus =
  | 'pending'
  | 'running'
  | 'awaiting_gate'
  | 'completed'
  | 'failed'
  | 'cancelled'

export type TriadRunStatus = 'running' | 'awaiting_gate' | 'completed' | 'failed' | 'cancelled'

export type TriadPipelineStageRecord = {
  role: TriadRole
  agent: string
  status: TriadStageStatus
  worktreeId?: string
  sessionId?: string
  summary?: string
  error?: string
  startedAt?: number
  finishedAt?: number
}

export type TriadArenaCompetitorRecord = {
  id: string
  slot: number
  agent: string
  worktreeId: string
  branch?: string
  sessionId?: string
  status: TriadStageStatus
  summary?: string
  error?: string
  cleanupEligible: boolean
  startedAt?: number
  finishedAt?: number
}

export type TriadRunRecord = {
  id: string
  mode: TriadRunMode
  workspaceKind: TriadWorkspaceKind
  projectId: string
  prompt: string
  flowMode: TriadFlowMode
  status: TriadRunStatus
  createdAt: number
  updatedAt: number
  stages?: TriadPipelineStageRecord[]
  competitors?: TriadArenaCompetitorRecord[]
  winnerCompetitorId?: string
}

export type TriadQuotaBadgeStatus = 'ok' | 'fetching' | 'unavailable' | 'not-configured' | 'error'

export type TriadQuotaSummary = {
  provider: string
  status: TriadQuotaBadgeStatus
  usedPercent: number | null
  resetsAt: number | null
  detail: string
  prepaidBalanceText?: string
}

export type TriadConfigDiagnostics = {
  loadFailed: boolean
  warnings: string[]
}

export type TriadSnapshot = {
  seq: number
  config: TriadPersistedConfig
  runs: TriadRunRecord[]
  activeRunId: string | null
  configDiagnostics: TriadConfigDiagnostics
  detectedAgents?: readonly string[]
}

export type TriadEventFrame =
  | {
      kind: 'run-upserted'
      seq: number
      timestamp: number
      run: TriadRunRecord
    }
  | {
      kind: 'stage-updated'
      seq: number
      timestamp: number
      runId: string
      runStatus: TriadRunStatus
      stage: TriadPipelineStageRecord
    }
  | {
      kind: 'competitor-updated'
      seq: number
      timestamp: number
      runId: string
      runStatus: TriadRunStatus
      competitor: TriadArenaCompetitorRecord
    }
  | {
      kind: 'config-updated'
      seq: number
      timestamp: number
      config: TriadPersistedConfig
      configDiagnostics?: TriadConfigDiagnostics
    }

export type TriadCapabilityState =
  | { supported: true }
  | { supported: false; reason: 'desktop-only' }

export type TriadGuardResult<T = void> =
  | (T extends void ? { ok: true } : { ok: true; value: T })
  | { ok: false; code: string; message: string }

export type TriadStartPipelineInput = {
  projectId: string
  workspaceKind: TriadWorkspaceKind
  prompt: string
  flowMode?: TriadFlowMode
  rolesOverride?: Partial<TriadRoleMap>
}

export type TriadApproveGateInput = {
  runId: string
  role: TriadRole
}

export type TriadArenaCompetitorSpec = {
  agent: string
  model?: string
  reasoningEffort?: string
}

export type TriadStartArenaInput = {
  projectId: string
  workspaceKind: TriadWorkspaceKind
  prompt: string
  competitors: TriadArenaCompetitorSpec[]
}

export type TriadSelectArenaWinnerInput = {
  runId: string
  competitorId: string
}

export type TriadCleanupArenaWorktreesInput = {
  runId: string
  worktreeIds: string[]
  confirmedBySecurityDialog: boolean
}

export type TriadCleanupArenaWorktreesResult =
  | { ok: true; removedWorktreeIds: string[] }
  | { ok: false; code: string; message: string; removedWorktreeIds?: string[] }

export type TriadOpenInOrcaInput = { worktreeId: string }

export type TriadPreloadApi = {
  getCapabilities: () => Promise<TriadCapabilityState>
  getSnapshot: () => Promise<TriadSnapshot>
  saveConfig: (config: TriadPersistedConfig) => Promise<TriadGuardResult<TriadPersistedConfig>>
  startPipeline: (input: TriadStartPipelineInput) => Promise<TriadGuardResult<TriadRunRecord>>
  approveGate: (input: TriadApproveGateInput) => Promise<TriadGuardResult<TriadRunRecord>>
  startArena: (input: TriadStartArenaInput) => Promise<TriadGuardResult<TriadRunRecord>>
  selectArenaWinner: (
    input: TriadSelectArenaWinnerInput
  ) => Promise<TriadGuardResult<TriadRunRecord>>
  cleanupArenaWorktrees: (
    input: TriadCleanupArenaWorktreesInput
  ) => Promise<TriadCleanupArenaWorktreesResult>
  cancelRun: (runId: string) => Promise<TriadGuardResult<TriadRunRecord>>
  openInOrca: (input: TriadOpenInOrcaInput) => Promise<TriadGuardResult>
  onEvent: (listener: (frame: TriadEventFrame) => void) => () => void
}
