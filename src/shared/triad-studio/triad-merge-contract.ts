import type { GitConflictKind } from '../git/status/git-status-types'
import type { TriadGroupTier } from './triad-group-contract'
import type { TriadGuardResult } from './triad-types'

export const TRIAD_MERGE_HANDOFF_MAX_LINES = 20 as const

export const TRIAD_MERGE_IPC_CHANNELS = {
  previewBigMerge: 'triad:previewBigMerge',
  executeBigMerge: 'triad:executeBigMerge',
  completeBigMerge: 'triad:completeBigMerge',
  abortBigMerge: 'triad:abortBigMerge'
} as const

export type TriadMergeIpcHandleChannel =
  (typeof TRIAD_MERGE_IPC_CHANNELS)[keyof typeof TRIAD_MERGE_IPC_CHANNELS]

export const TRIAD_MERGE_IPC_HANDLE_CHANNELS: readonly TriadMergeIpcHandleChannel[] =
  Object.values(TRIAD_MERGE_IPC_CHANNELS)

const MERGE_CHANNEL_SET: ReadonlySet<string> = new Set(TRIAD_MERGE_IPC_HANDLE_CHANNELS)

export function isTriadMergeIpcChannel(channel: string): channel is TriadMergeIpcHandleChannel {
  return MERGE_CHANNEL_SET.has(channel)
}

export type TriadMergeConflictFile = {
  path: string
  conflictKind?: GitConflictKind
}

export type TriadMergePreviewGroupItem = {
  groupId: string
  title: string
  tier: TriadGroupTier
  branch?: string
  headSha?: string
  dirtyFiles: string[]
  committedFiles?: string[]
  blockedSecrets: string[]
  outOfScope: string[]
  conflictFiles: string[]
  mergeTreeSupported: boolean
  ready: boolean
  blockingReason?: string
}

export type TriadMergePreviewResult = {
  projectId: string
  baseRef: string
  canMerge: boolean
  blockedSecretCount: number
  totalConflictFiles: number
  groups: TriadMergePreviewGroupItem[]
}

export type TriadMergeSessionStatus = 'merged' | 'conflicted' | 'aborted'

export type TriadMergeSessionState = {
  status: TriadMergeSessionStatus
  projectId: string
  baseRef: string
  integrationWorktreeId: string
  integrationWorktreePath: string
  integrationBranch: string
  mergedGroupIds: string[]
  remainingGroupIds: string[]
  conflictedGroupId?: string
  conflictedFiles: TriadMergeConflictFile[]
  handoffMarkdown?: string
  summary?: string
  warnings?: string[]
}

export type TriadPreviewBigMergeInput = {
  projectId: string
  groupIds: string[]
  baseRef?: string
}

export type TriadExecuteBigMergeInput = {
  projectId: string
  groupIds: string[]
  baseRef?: string
  snapshotDirtyGroups?: boolean
}

export type TriadCompleteBigMergeInput = {
  projectId: string
  integrationWorktreeId: string
  integrationBranch: string
  baseRef: string
  mergedGroupIds: string[]
  conflictedGroupId?: string
  remainingGroupIds: string[]
  snapshotDirtyGroups?: boolean
}

export type TriadAbortBigMergeInput = {
  projectId: string
  integrationWorktreeId: string
  removeWorktree?: boolean
}

export type TriadMergePreloadApi = {
  previewBigMerge: (
    input: TriadPreviewBigMergeInput
  ) => Promise<TriadGuardResult<TriadMergePreviewResult>>
  executeBigMerge: (
    input: TriadExecuteBigMergeInput
  ) => Promise<TriadGuardResult<TriadMergeSessionState>>
  completeBigMerge: (
    input: TriadCompleteBigMergeInput
  ) => Promise<TriadGuardResult<TriadMergeSessionState>>
  abortBigMerge: (
    input: TriadAbortBigMergeInput
  ) => Promise<TriadGuardResult<{ aborted: boolean; removedWorktree: boolean }>>
}

export function validateTriadMergeGroupIds(raw: unknown): TriadGuardResult<string[]> {
  if (!Array.isArray(raw) || raw.length === 0) {
    return {
      ok: false,
      code: 'merge_groups_empty',
      message: 'Select at least one demand group to merge.'
    }
  }
  const seen = new Set<string>()
  const ids: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string' || item.trim().length === 0) {
      return {
        ok: false,
        code: 'merge_invalid_group_id',
        message: 'Every selected demand group id must be a non-empty string.'
      }
    }
    const id = item.trim()
    if (!seen.has(id)) {
      seen.add(id)
      ids.push(id)
    }
  }
  return { ok: true, value: ids }
}

const INTEGRATION_BRANCH_RE = /^(?:refs\/heads\/)?triad-merge-\d{8}-\d{6}(?:-\d+)?$/
const UNSAFE_REF_RE = /[\s~^:?*[\\]|\.\.|@\{|\/\.|\/\/|\.lock$/

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) {
      return true
    }
  }
  return false
}

export function isTriadIntegrationBranch(branch: string | undefined): boolean {
  return typeof branch === 'string' && INTEGRATION_BRANCH_RE.test(branch.trim())
}

export function validateTriadMergeRef(raw: unknown): TriadGuardResult<string> {
  if (typeof raw !== 'string') {
    return { ok: false, code: 'merge_invalid_ref', message: 'Base ref must be a string.' }
  }
  const ref = raw.trim()
  if (
    ref.length === 0 ||
    ref.startsWith('-') ||
    ref.endsWith('/') ||
    hasControlChar(ref) ||
    UNSAFE_REF_RE.test(ref)
  ) {
    return { ok: false, code: 'merge_invalid_ref', message: `Unsafe or empty Git ref: ${ref}` }
  }
  return { ok: true, value: ref }
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

export function buildTriadMergeBranchName(nowMs = Date.now()): string {
  const date = new Date(Number.isFinite(nowMs) ? nowMs : Date.now())
  const stamp = [
    date.getUTCFullYear(),
    pad2(date.getUTCMonth() + 1),
    pad2(date.getUTCDate()),
    '-',
    pad2(date.getUTCHours()),
    pad2(date.getUTCMinutes()),
    pad2(date.getUTCSeconds())
  ].join('')
  return `triad-merge-${stamp}`
}

export function parseTriadMergeTreeNameOnlyOutput(stdout: string): string[] {
  const tokens = stdout.split('\0').filter((part) => part.length > 0)
  if (tokens.length <= 1) {
    return []
  }
  const seen = new Set<string>()
  const files: string[] = []
  for (const file of tokens.slice(1)) {
    if (!seen.has(file)) {
      seen.add(file)
      files.push(file)
    }
  }
  return files
}

export type TriadMergeHandoffInput = {
  baseRef: string
  integrationBranch: string
  groups: readonly { title: string; tier: TriadGroupTier; branch?: string }[]
  timestampIso?: string
  nextStep?: string
}

export function buildTriadMergeHandoffMarkdown(input: TriadMergeHandoffInput): string {
  const headerLines = [
    '# Triad Big Merge Handoff',
    `- Time: ${input.timestampIso ?? new Date().toISOString()}`,
    `- Base ref: \`${input.baseRef}\``,
    `- Integration branch: \`${input.integrationBranch}\``,
    `- Merged groups (${input.groups.length}):`
  ]
  const footer = `- Next: ${input.nextStep ?? 'Review diff, run final checks/cross-review, then push or merge integration branch.'}`
  const maxGroupSlots = Math.max(1, TRIAD_MERGE_HANDOFF_MAX_LINES - headerLines.length - 2)
  const visible = input.groups.slice(0, maxGroupSlots)
  const overflow = input.groups.length - visible.length
  const groupLines = visible.map((group) => {
    const refPart = group.branch ? ` (${group.branch})` : ''
    return `  - [${group.tier.slice(0, 2).toUpperCase()}] ${group.title.replace(/\s+/g, ' ').trim()}${refPart}`
  })
  const lines = [
    ...headerLines,
    ...groupLines,
    ...(overflow > 0 ? [`  - ...and ${overflow} more group(s)`] : []),
    footer
  ]
  return lines.slice(0, TRIAD_MERGE_HANDOFF_MAX_LINES).join('\n')
}
