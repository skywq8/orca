import type { TriadWorktreeDiffSummary } from './triad-dag-run-channels'
import type { TriadGroupRecord, TriadScopeAuditResult } from './triad-group-contract'
import type { TriadDagNodeRuntimePayload } from './triad-phase2-channels'
import type { TriadGuardResult } from './triad-types'

export type TriadGroupsListResult = {
  ok: boolean
  groups: TriadGroupRecord[]
  warnings: string[]
}

export type TriadStartGroupInput = {
  groupId: string
  concurrencyCap?: number
}

export type TriadStartGroupPayload = {
  group: TriadGroupRecord
  states: TriadDagNodeRuntimePayload[]
  paused: boolean
  stalled: boolean
}

export type TriadStartGroupResult = TriadGuardResult<TriadStartGroupPayload>

export type TriadGroupDiffMapResult = {
  ok: boolean
  diffs: Record<string, TriadWorktreeDiffSummary>
  error?: string
}

export type TriadGroupsPreloadApi = {
  listGroups: (input?: { projectId?: string }) => Promise<TriadGroupsListResult>
  saveGroup: (input: { group: TriadGroupRecord }) => Promise<TriadGuardResult<TriadGroupRecord>>
  deleteGroup: (input: { groupId: string }) => Promise<TriadGuardResult<TriadGroupRecord[]>>
  startGroup: (input: TriadStartGroupInput) => Promise<TriadStartGroupResult>
  cancelGroup: (input: { groupId: string }) => Promise<TriadGuardResult<TriadGroupRecord>>
  auditGroupScope: (input: { groupId: string }) => Promise<TriadGuardResult<TriadScopeAuditResult>>
  listGroupDiffs: (input: { projectId: string }) => Promise<TriadGroupDiffMapResult>
}
