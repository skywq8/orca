import { TRIAD_ARENA_MAX_CONCURRENCY, TRIAD_ARENA_MIN_CONCURRENCY } from './triad-channels'
import type {
  TriadCleanupArenaWorktreesInput,
  TriadGuardResult,
  TriadRunRecord,
  TriadStartArenaInput,
  TriadWorkspaceKind
} from './triad-types'

export class TriadUnauthorizedSenderError extends Error {
  readonly code = 'unauthorized_sender' as const
  readonly channel: string

  constructor(channel: string) {
    super(`Unauthorized renderer sender rejected for IPC channel: ${channel}`)
    this.name = 'TriadUnauthorizedSenderError'
    this.channel = channel
  }
}

export function assertTriadTrustedSender(isFullTrust: boolean, channel: string): void {
  if (!isFullTrust) {
    throw new TriadUnauthorizedSenderError(channel)
  }
}

export function validateArenaWorkspaceAndConcurrency(
  workspaceKind: TriadWorkspaceKind,
  competitorCount: number
): TriadGuardResult {
  if (workspaceKind !== 'git') {
    return {
      ok: false,
      code: 'folder_workspace_unsupported',
      message: 'Arena mode requires a Git workspace to isolate competitor worktrees.'
    }
  }
  if (
    competitorCount < TRIAD_ARENA_MIN_CONCURRENCY ||
    competitorCount > TRIAD_ARENA_MAX_CONCURRENCY
  ) {
    return {
      ok: false,
      code: 'arena_concurrency_out_of_range',
      message: `Arena concurrency must be between ${TRIAD_ARENA_MIN_CONCURRENCY} and ${TRIAD_ARENA_MAX_CONCURRENCY}.`
    }
  }
  return { ok: true }
}

export function validateTriadStartArenaInput(input: TriadStartArenaInput): TriadGuardResult {
  if (input.projectId.trim().length === 0) {
    return {
      ok: false,
      code: 'empty_project_id',
      message: 'Arena project id must not be empty.'
    }
  }
  const baseCheck = validateArenaWorkspaceAndConcurrency(
    input.workspaceKind,
    input.competitors.length
  )
  if (!baseCheck.ok) {
    return baseCheck
  }
  if (input.prompt.trim().length === 0) {
    return {
      ok: false,
      code: 'empty_prompt',
      message: 'Arena prompt must not be empty.'
    }
  }
  for (const competitor of input.competitors) {
    if (competitor.agent.trim().length === 0) {
      return {
        ok: false,
        code: 'invalid_competitor_agent',
        message: 'Every arena competitor must specify an agent.'
      }
    }
  }
  return { ok: true }
}

export function validateTriadCleanupWorktreeInput(
  input: TriadCleanupArenaWorktreesInput,
  authoritativeRun: TriadRunRecord
): TriadGuardResult<{ worktreeIds: string[] }> {
  if (input.confirmedBySecurityDialog !== true) {
    return {
      ok: false,
      code: 'security_confirmation_required',
      message: 'Cleaning up arena worktrees requires confirmation in the security dialog.'
    }
  }
  if (
    authoritativeRun.mode !== 'arena' ||
    authoritativeRun.id !== input.runId ||
    !authoritativeRun.competitors
  ) {
    return {
      ok: false,
      code: 'run_mismatch',
      message: 'Authoritative arena run does not match cleanup request.'
    }
  }
  const winner = authoritativeRun.winnerCompetitorId
    ? authoritativeRun.competitors.find((c) => c.id === authoritativeRun.winnerCompetitorId)
    : undefined
  if (!winner) {
    return {
      ok: false,
      code: 'winner_not_selected',
      message: 'Select a winning competitor before cleaning up arena worktrees.'
    }
  }
  const winnerWorktreeId = winner.worktreeId.trim()

  if (input.worktreeIds.length === 0) {
    return {
      ok: false,
      code: 'empty_worktree_list',
      message: 'At least one valid worktree id must be specified for cleanup.'
    }
  }

  const byWorktreeId = new Map(
    authoritativeRun.competitors.map((competitor) => [competitor.worktreeId.trim(), competitor])
  )
  const normalizedIds: string[] = []
  const seen = new Set<string>()

  for (const rawId of input.worktreeIds) {
    const id = rawId.trim()
    if (id.length === 0) {
      return {
        ok: false,
        code: 'empty_worktree_list',
        message: 'At least one valid worktree id must be specified for cleanup.'
      }
    }
    if (seen.has(id)) {
      return {
        ok: false,
        code: 'duplicate_worktree_id',
        message: `Duplicate worktree id in cleanup request: ${id}.`
      }
    }
    if (id === winnerWorktreeId) {
      return {
        ok: false,
        code: 'cannot_cleanup_winner',
        message: 'Cannot remove the winning arena worktree.'
      }
    }
    const owner = byWorktreeId.get(id)
    if (!owner) {
      return {
        ok: false,
        code: 'worktree_not_in_run',
        message: `Worktree ${id} does not belong to arena run ${authoritativeRun.id}.`
      }
    }
    if (owner.cleanupEligible !== true) {
      return {
        ok: false,
        code: 'worktree_not_cleanup_eligible',
        message: `Worktree ${id} is not marked eligible for cleanup.`
      }
    }
    seen.add(id)
    normalizedIds.push(id)
  }

  return { ok: true, value: { worktreeIds: normalizedIds } }
}
