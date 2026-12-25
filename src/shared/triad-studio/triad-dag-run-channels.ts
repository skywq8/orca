import type { GitStatusResult } from '../git/status/git-status-types'
import type { DagRunGuardResult, TriadDagRunRecord } from './triad-dag-run-history'
export const TRIAD_DAG_RUN_IPC_CHANNELS = {
  listDagRuns: 'triad:listDagRuns',
  saveDagRun: 'triad:saveDagRun',
  deleteDagRun: 'triad:deleteDagRun',
  getWorktreeDiffSummary: 'triad:getWorktreeDiffSummary'
} as const
export type TriadDagRunIpcHandleChannel =
  (typeof TRIAD_DAG_RUN_IPC_CHANNELS)[keyof typeof TRIAD_DAG_RUN_IPC_CHANNELS]
export const TRIAD_DAG_RUN_IPC_HANDLE_CHANNELS: readonly TriadDagRunIpcHandleChannel[] =
  Object.values(TRIAD_DAG_RUN_IPC_CHANNELS)
const TRIAD_DAG_RUN_IPC_CHANNEL_SET: ReadonlySet<string> = new Set(
  TRIAD_DAG_RUN_IPC_HANDLE_CHANNELS
)
export function isTriadDagRunIpcChannel(channel: string): channel is TriadDagRunIpcHandleChannel {
  return TRIAD_DAG_RUN_IPC_CHANNEL_SET.has(channel)
}
export type TriadDagRunListInput = { projectId?: string }
export type TriadDagRunListResult = {
  ok: boolean
  runs: TriadDagRunRecord[]
  warnings: string[]
}
export type TriadSaveDagRunInput = { run: TriadDagRunRecord }
export type TriadDeleteDagRunInput = { runId: string }
export type TriadWorktreeDiffSummaryInput = { worktreeId: string }
export type TriadWorktreeDiffSummary = {
  worktreeId: string
  available: boolean
  fileCount: number
  added: number
  removed: number
  truncated?: boolean
  error?: string
}
export type TriadDagRunPreloadApi = {
  listDagRuns: (input?: TriadDagRunListInput) => Promise<TriadDagRunListResult>
  saveDagRun: (input: TriadSaveDagRunInput) => Promise<DagRunGuardResult<TriadDagRunRecord>>
  deleteDagRun: (input: TriadDeleteDagRunInput) => Promise<DagRunGuardResult<TriadDagRunRecord[]>>
  getWorktreeDiffSummary: (
    input: TriadWorktreeDiffSummaryInput
  ) => Promise<TriadWorktreeDiffSummary>
}
type GitStatusSummarySource = Pick<
  GitStatusResult,
  'entries' | 'readError' | 'didHitLimit' | 'statusLength'
>
export function summarizeGitStatusForTriadNode(
  worktreeId: string,
  status: GitStatusSummarySource
): TriadWorktreeDiffSummary {
  const trimmedId = worktreeId.trim()
  if (typeof status.readError === 'string' && status.readError.trim().length > 0) {
    return {
      worktreeId: trimmedId,
      available: false,
      fileCount: 0,
      added: 0,
      removed: 0,
      error: status.readError.trim()
    }
  }
  const paths = new Set<string>()
  let added = 0
  let removed = 0
  for (const entry of status.entries) {
    const path = entry.path.trim()
    if (path.length > 0) {
      paths.add(path)
    }
    if (typeof entry.added === 'number' && Number.isFinite(entry.added) && entry.added >= 0) {
      added += Math.floor(entry.added)
    }
    if (typeof entry.removed === 'number' && Number.isFinite(entry.removed) && entry.removed >= 0) {
      removed += Math.floor(entry.removed)
    }
  }
  const uniqueCount = paths.size
  const truncated = status.didHitLimit === true
  const statusLength = status.statusLength
  const fileCount =
    truncated && typeof statusLength === 'number' && Number.isFinite(statusLength)
      ? Math.max(uniqueCount, Math.max(0, Math.floor(statusLength)))
      : uniqueCount
  return {
    worktreeId: trimmedId,
    available: true,
    fileCount,
    added,
    removed,
    ...(truncated ? { truncated: true } : {})
  }
}
