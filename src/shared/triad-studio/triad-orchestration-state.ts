import { validateArenaWorkspaceAndConcurrency } from './triad-ipc-guard'
import type {
  TriadArenaCompetitorRecord,
  TriadFlowMode,
  TriadPipelineStageRecord,
  TriadRole,
  TriadRoleMap,
  TriadRunRecord,
  TriadStageStatus,
  TriadWorkspaceKind
} from './triad-types'

export { reconcileSnapshotWithEvent, type TriadReconcileResult } from './triad-event-reconcile'

const PIPELINE_STAGE_ORDER: readonly TriadRole[] = ['coordinator', 'executor', 'advisor']

export type TriadCreatePipelineInput = {
  id: string
  projectId: string
  workspaceKind: TriadWorkspaceKind
  prompt: string
  flowMode: TriadFlowMode
  roles: TriadRoleMap
  now: number
}

export type TriadStateTransitionResult<T> =
  | { ok: true; run: T }
  | { ok: false; code: string; message: string }

function isActiveStatus(status: TriadStageStatus): boolean {
  return status === 'pending' || status === 'running' || status === 'awaiting_gate'
}

function transitionError(
  code: string,
  message: string
): { ok: false; code: string; message: string } {
  return { ok: false, code, message }
}

export function createPipelineRun(input: TriadCreatePipelineInput): TriadRunRecord {
  const enabledRoles = PIPELINE_STAGE_ORDER.filter((role) => {
    const assignment = input.roles[role]
    return assignment.enabled && assignment.agent.trim().length > 0
  })
  if (enabledRoles.length === 0) {
    throw new Error('Cannot create pipeline run without at least one enabled role.')
  }
  const stages: TriadPipelineStageRecord[] = enabledRoles.map((role, index) => ({
    role,
    agent: input.roles[role].agent.trim(),
    status: index === 0 ? 'running' : 'pending',
    ...(index === 0 ? { startedAt: input.now } : {})
  }))
  return {
    id: input.id,
    mode: 'pipeline',
    workspaceKind: input.workspaceKind,
    projectId: input.projectId,
    prompt: input.prompt,
    flowMode: input.flowMode,
    status: 'running',
    createdAt: input.now,
    updatedAt: input.now,
    stages
  }
}

export function completePipelineStage(
  run: TriadRunRecord,
  role: TriadRole,
  outcome: 'completed' | 'failed',
  options?: { now?: number; summary?: string; error?: string }
): TriadStateTransitionResult<TriadRunRecord> {
  if (run.mode !== 'pipeline' || !run.stages) {
    return { ok: false, code: 'invalid_run_mode', message: 'Run is not a pipeline run.' }
  }
  const index = run.stages.findIndex((stage) => stage.role === role)
  if (index === -1) {
    return { ok: false, code: 'stage_not_found', message: `Stage ${role} not found.` }
  }
  const current = run.stages[index]
  if (current.status !== 'running') {
    return {
      ok: false,
      code: 'stage_not_running',
      message: `Stage ${role} is ${current.status}, expected running.`
    }
  }
  const now = options?.now ?? Date.now()
  const stages: TriadPipelineStageRecord[] = run.stages.map((stage, i) => {
    if (i === index) {
      return {
        ...stage,
        status: outcome,
        finishedAt: now,
        ...(options?.summary !== undefined ? { summary: options.summary } : {}),
        ...(options?.error !== undefined ? { error: options.error } : {})
      }
    }
    if (
      outcome === 'failed' &&
      i > index &&
      (stage.status === 'pending' || stage.status === 'awaiting_gate')
    ) {
      return { ...stage, status: 'cancelled', finishedAt: now }
    }
    return stage
  })
  if (outcome === 'failed') {
    return { ok: true, run: { ...run, status: 'failed', updatedAt: now, stages } }
  }
  const nextIndex = index + 1
  if (nextIndex >= stages.length) {
    return { ok: true, run: { ...run, status: 'completed', updatedAt: now, stages } }
  }
  const nextStatus = run.flowMode === 'semi-auto' ? 'awaiting_gate' : 'running'
  stages[nextIndex] = {
    ...stages[nextIndex],
    status: nextStatus,
    ...(nextStatus === 'running' ? { startedAt: now } : {})
  }
  return { ok: true, run: { ...run, status: nextStatus, updatedAt: now, stages } }
}

export function approvePipelineDecisionGate(
  run: TriadRunRecord,
  role: TriadRole,
  now: number = Date.now()
): TriadStateTransitionResult<TriadRunRecord> {
  if (run.mode !== 'pipeline' || !run.stages) {
    return { ok: false, code: 'invalid_run_mode', message: 'Run is not a pipeline run.' }
  }
  const index = run.stages.findIndex((stage) => stage.role === role)
  if (index === -1) {
    return { ok: false, code: 'stage_not_found', message: `Stage ${role} not found.` }
  }
  if (run.stages[index].status !== 'awaiting_gate') {
    return {
      ok: false,
      code: 'invalid_gate_state',
      message: `Stage ${role} is ${run.stages[index].status}, expected awaiting_gate.`
    }
  }
  const stages = run.stages.map((stage, i) =>
    i === index ? { ...stage, status: 'running' as const, startedAt: now } : stage
  )
  return { ok: true, run: { ...run, status: 'running', updatedAt: now, stages } }
}

export type TriadCreateArenaInput = {
  id: string
  projectId: string
  workspaceKind: TriadWorkspaceKind
  prompt: string
  competitors: readonly {
    id: string
    agent: string
    worktreeId: string
    branch?: string
    sessionId?: string
  }[]
  now: number
}

export function createArenaRun(
  input: TriadCreateArenaInput
): TriadStateTransitionResult<TriadRunRecord> {
  const baseCheck = validateArenaWorkspaceAndConcurrency(
    input.workspaceKind,
    input.competitors.length
  )
  if (!baseCheck.ok) {
    return baseCheck
  }
  const seenIds = new Set<string>()
  const seenWorktrees = new Set<string>()
  const competitors: TriadArenaCompetitorRecord[] = []
  for (let index = 0; index < input.competitors.length; index++) {
    const entry = input.competitors[index]
    const id = entry.id.trim()
    const worktreeId = entry.worktreeId.trim()
    if (id.length === 0) {
      return transitionError('empty_competitor_id', 'Arena competitor id must not be empty.')
    }
    if (worktreeId.length === 0) {
      return transitionError('empty_worktree_id', 'Arena competitor worktree id must not be empty.')
    }
    if (seenIds.has(id)) {
      return transitionError('duplicate_competitor_id', `Duplicate competitor id: ${id}.`)
    }
    if (seenWorktrees.has(worktreeId)) {
      return transitionError(
        'duplicate_worktree_slot',
        `Duplicate worktree id assigned to arena slot: ${worktreeId}.`
      )
    }
    seenIds.add(id)
    seenWorktrees.add(worktreeId)
    const sessionId = entry.sessionId?.trim()
    competitors.push({
      id,
      slot: index + 1,
      agent: entry.agent.trim(),
      worktreeId,
      ...(entry.branch !== undefined ? { branch: entry.branch } : {}),
      ...(sessionId ? { sessionId } : {}),
      status: 'running',
      cleanupEligible: false,
      startedAt: input.now
    })
  }
  return {
    ok: true,
    run: {
      id: input.id,
      mode: 'arena',
      workspaceKind: input.workspaceKind,
      projectId: input.projectId,
      prompt: input.prompt,
      flowMode: 'full-auto',
      status: 'running',
      createdAt: input.now,
      updatedAt: input.now,
      competitors
    }
  }
}

export function selectArenaWinner(
  run: TriadRunRecord,
  competitorId: string,
  now: number = Date.now()
): TriadStateTransitionResult<TriadRunRecord> {
  if (run.mode !== 'arena' || !run.competitors) {
    return { ok: false, code: 'invalid_run_mode', message: 'Run is not an arena run.' }
  }
  if (run.status === 'cancelled' || run.status === 'failed') {
    return {
      ok: false,
      code: 'run_not_selectable',
      message: `Cannot select winner for ${run.status} arena run.`
    }
  }
  const target = run.competitors.find((competitor) => competitor.id === competitorId)
  if (!target) {
    return {
      ok: false,
      code: 'competitor_not_found',
      message: `Arena competitor ${competitorId} not found.`
    }
  }
  if (target.status === 'failed' || target.status === 'cancelled') {
    return {
      ok: false,
      code: 'competitor_not_selectable',
      message: `Arena competitor ${competitorId} is ${target.status} and cannot win.`
    }
  }
  const competitors = run.competitors.map((competitor) => ({
    ...competitor,
    cleanupEligible: competitor.id !== competitorId
  }))
  return {
    ok: true,
    run: {
      ...run,
      status: 'completed',
      updatedAt: now,
      winnerCompetitorId: competitorId,
      competitors
    }
  }
}

export function cancelTriadRun(
  run: TriadRunRecord,
  now: number = Date.now()
): TriadStateTransitionResult<TriadRunRecord> {
  if (run.status === 'completed' || run.status === 'failed' || run.status === 'cancelled') {
    return {
      ok: false,
      code: 'run_already_terminal',
      message: `Run ${run.id} is already ${run.status}.`
    }
  }
  const stages = run.stages?.map((stage) =>
    isActiveStatus(stage.status)
      ? { ...stage, status: 'cancelled' as const, finishedAt: now }
      : stage
  )
  const competitors = run.competitors?.map((competitor) =>
    isActiveStatus(competitor.status)
      ? { ...competitor, status: 'cancelled' as const, finishedAt: now }
      : competitor
  )
  return {
    ok: true,
    run: {
      ...run,
      status: 'cancelled',
      updatedAt: now,
      ...(stages ? { stages } : {}),
      ...(competitors ? { competitors } : {})
    }
  }
}
