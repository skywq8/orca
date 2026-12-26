import { errorMessage } from '../../shared/errors/error-message'
import {
  selectReadyTriadDagNodes,
  validateTriadDagTemplate,
  type TriadDagNode,
  type TriadDagNodeRuntimeState,
  type TriadDagTemplate
} from '../../shared/triad-studio/triad-dag-contract'
import {
  canAutoRetryTriadDelivery,
  type TriadDeliveryResolution,
  type TriadDeliveryStatus
} from '../../shared/triad-studio/triad-delivery-outcome'
import {
  applyTriadLoopRework,
  type TriadLoopEdgeCountMap,
  type TriadLoopReworkResult
} from '../../shared/triad-studio/triad-workflow-graph'
import type {
  TriadGuardResult,
  TriadRole,
  TriadRoleMap,
  TriadStageStatus
} from '../../shared/triad-studio/triad-types'

export type TriadDagNodeRuntime = TriadDagNodeRuntimeState & {
  deliveryStatus?: TriadDeliveryStatus
  operationId?: string
  reason?: string
}

export type TriadDagNodeExecution = {
  runId: string
  node: TriadDagNode
  agent: string
  operationId: string
  attemptCount: number
  projectId?: string
  pinnedWorktreeId?: string
}

export type TriadDagNodeRunner = (
  execution: TriadDagNodeExecution
) => Promise<TriadDeliveryResolution>

export type TriadDagStepArgs = {
  template: TriadDagTemplate
  runId: string
  projectId?: string
  pinnedWorktreeId?: string
  roles: TriadRoleMap
  states?: readonly TriadDagNodeRuntime[]
  approvedGateIds?: readonly string[]
  runner: TriadDagNodeRunner
}

export type TriadDagStepResult = {
  ok: boolean
  code?: string
  message?: string
  paused: boolean
  stalled: boolean
  states: TriadDagNodeRuntime[]
}

const MAX_DAG_STEPS = 500

function isRoleKey(value: string): value is TriadRole {
  return value === 'coordinator' || value === 'executor' || value === 'advisor'
}

export function resolveDagNodeAgent(
  node: TriadDagNode,
  roles: TriadRoleMap
): TriadGuardResult<string> {
  if (node.kind !== 'agent') {
    return {
      ok: false,
      code: 'dag_node_not_agent',
      message: `DAG node ${node.id} is not an agent node.`
    }
  }
  const rawAgent = (node.agent ?? '').trim()
  if (isRoleKey(rawAgent)) {
    const assignment = roles[rawAgent]
    const agent = assignment.agent.trim()
    if (!assignment.enabled || agent.length === 0) {
      return {
        ok: false,
        code: 'dag_role_agent_unresolved',
        message: `Role ${rawAgent} has no enabled agent for DAG node ${node.id}.`
      }
    }
    return { ok: true, value: agent }
  }
  return { ok: true, value: rawAgent }
}

export function deduplicateDagRuntimeStates(
  states: readonly TriadDagNodeRuntimeState[]
): TriadDagNodeRuntimeState[] {
  const byNodeId = new Map<string, TriadDagNodeRuntimeState>()
  for (const state of states) {
    byNodeId.set(state.nodeId, state)
  }
  return [...byNodeId.values()]
}

function toInitialStates(
  template: TriadDagTemplate,
  states: readonly TriadDagNodeRuntime[],
  approved: ReadonlySet<string>
): TriadDagNodeRuntime[] {
  const existing = new Map(
    deduplicateDagRuntimeStates(states).map((state) => [state.nodeId, { ...state }])
  )
  return template.nodes.map((node) => {
    const state: TriadDagNodeRuntime = existing.get(node.id) ?? {
      nodeId: node.id,
      status: 'pending',
      attemptCount: 0
    }
    if (state.status === 'awaiting_gate' && approved.has(node.id)) {
      state.status = 'pending'
    }
    return state
  })
}

async function runDagNode(
  ctx: Pick<TriadDagStepArgs, 'runId' | 'runner' | 'projectId' | 'pinnedWorktreeId'>,
  node: TriadDagNode,
  agent: string,
  state: TriadDagNodeRuntime
): Promise<void> {
  state.status = 'running'
  let retriesUsed = 0
  for (;;) {
    const attemptCount = state.attemptCount
    const operationId = `${ctx.runId}:${node.id}:${attemptCount}`
    state.operationId = operationId
    let resolution: TriadDeliveryResolution
    try {
      resolution = await ctx.runner({
        runId: ctx.runId,
        node,
        agent,
        operationId,
        attemptCount,
        ...(ctx.projectId === undefined ? {} : { projectId: ctx.projectId }),
        ...(ctx.pinnedWorktreeId === undefined ? {} : { pinnedWorktreeId: ctx.pinnedWorktreeId })
      })
    } catch (error) {
      state.status = 'failed'
      state.deliveryStatus = 'unconfirmed'
      state.attemptCount = attemptCount + 1
      state.reason = errorMessage(error)
      return
    }
    state.attemptCount = attemptCount + 1
    state.deliveryStatus = resolution.status
    if (resolution.status === 'journaled') {
      state.status = 'completed'
      return
    }
    if (resolution.status === 'queued' || resolution.status === 'handed-to-terminal') {
      state.status = 'running'
      return
    }
    const retryAllowed =
      node.maxRetries === 1 &&
      retriesUsed < 1 &&
      canAutoRetryTriadDelivery(resolution, {
        hasIdempotentOperationId: operationId.trim().length > 0,
        attemptCount: retriesUsed
      })
    if (retryAllowed) {
      retriesUsed += 1
      continue
    }
    state.status = 'failed'
    state.reason = resolution.reason ?? resolution.status
    return
  }
}

export function reworkTriadDagNode(params: {
  template: TriadDagTemplate
  edgeId: string
  states: readonly TriadDagNodeRuntimeState[]
  loopCounts: TriadLoopEdgeCountMap
}): TriadGuardResult<TriadLoopReworkResult> {
  const checked = validateTriadDagTemplate(params.template)
  if (!checked.ok) {
    return checked
  }
  return applyTriadLoopRework({ ...params, template: checked.value.template })
}

export async function executeTriadDagStep(args: TriadDagStepArgs): Promise<TriadDagStepResult> {
  const checked = validateTriadDagTemplate(args.template)
  if (!checked.ok) {
    return {
      ok: false,
      code: checked.code,
      message: checked.message,
      paused: false,
      stalled: false,
      states: deduplicateDagRuntimeStates(args.states ?? [])
    }
  }
  const template = checked.value.template
  const approved = new Set(args.approvedGateIds ?? [])
  const states = toInitialStates(template, args.states ?? [], approved)
  const stateById = new Map(states.map((state) => [state.nodeId, state]))
  const nodeById = new Map(template.nodes.map((node) => [node.id, node]))
  const ready = selectReadyTriadDagNodes(template, states)
  if (ready.length === 0) {
    const waiting = states.some((state) => state.status === 'running')
    return {
      ok: true,
      paused: waiting,
      stalled: !waiting && states.some((state) => state.status === 'pending'),
      states
    }
  }
  const gateBlocked: string[] = []
  for (const nodeId of ready) {
    const node = nodeById.get(nodeId)
    if (node === undefined) {
      continue
    }
    if ((node.kind === 'gate' || node.gateBefore === true) && !approved.has(nodeId)) {
      gateBlocked.push(nodeId)
    }
  }
  if (gateBlocked.length > 0) {
    for (const nodeId of gateBlocked) {
      const state = stateById.get(nodeId)
      if (state !== undefined) {
        state.status = 'awaiting_gate'
      }
    }
    return { ok: true, paused: true, stalled: false, states }
  }
  const runnable: { node: TriadDagNode; state: TriadDagNodeRuntime; agent: string }[] = []
  for (const nodeId of ready) {
    const node = nodeById.get(nodeId)
    const state = stateById.get(nodeId)
    if (node === undefined || state === undefined) {
      continue
    }
    if (node.kind === 'gate') {
      state.status = 'completed'
      continue
    }
    const resolved = resolveDagNodeAgent(node, args.roles)
    if (!resolved.ok) {
      state.status = 'failed'
      state.reason = `${resolved.code}: ${resolved.message}`
      continue
    }
    runnable.push({ node, state, agent: resolved.value })
  }
  await Promise.all(runnable.map(({ node, state, agent }) => runDagNode(args, node, agent, state)))
  const waiting = states.some((state) => state.status === 'running')
  const readyNow = selectReadyTriadDagNodes(template, states)
  return { ok: true, paused: waiting && readyNow.length === 0, stalled: false, states }
}

export async function runTriadDagToCompletion(args: TriadDagStepArgs): Promise<TriadDagStepResult> {
  let states = args.states ?? []
  for (let step = 0; step < MAX_DAG_STEPS; step += 1) {
    const result = await executeTriadDagStep({ ...args, states })
    states = result.states
    if (!result.ok || result.paused || result.stalled) {
      return result
    }
    if (
      states.every(
        (state) =>
          state.status === 'completed' || state.status === 'failed' || state.status === 'cancelled'
      )
    ) {
      return result
    }
  }
  return {
    ok: false,
    code: 'dag_step_limit',
    message: 'DAG execution exceeded the step limit.',
    paused: false,
    stalled: true,
    states: [...states]
  }
}

export const TRIAD_DAG_RUNTIME_STATUSES: readonly TriadStageStatus[] = [
  'pending',
  'running',
  'awaiting_gate',
  'completed',
  'failed',
  'cancelled'
]
