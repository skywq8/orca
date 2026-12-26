import type { AgentLaunchSurfaceFactory } from '../agent-launch/agent-launch-surface-factories'
import type { AgentLaunchIntent } from '../../shared/agent-launch/contracts/agent-launch-intent'
import type { TuiAgent } from '../../shared/agent-launch/catalog/tui-agent'
import {
  deliverTerminalLaunchPrompt,
  launchPromptCreateInputs,
  terminalPromptCreateInputs
} from '../agent-launch/agent-launch-prompt-delivery'
import {
  readStructuredCreateSupport,
  type CreateSupportRuntime
} from '../agent-launch/agent-launch-support-place'
import type { AgentLaunchSurfaceExecution } from '../agent-launch/agent-launch-execution'
import {
  sendAgentTurn,
  type StructuredAgentTurnHost,
  type StructuredSessionTurn,
  type StructuredSessionTurnOutcome
} from '../runtime/orchestration/turn-delivery/send-agent-turn'
import {
  canAutoRetryTriadDelivery,
  resolveLaunchPromptDelivery,
  resolveStructuredTurnDelivery,
  TRIAD_DEFAULT_TURN_SETTLEMENT_BUDGET_MS,
  type TriadDeliveryResolution,
  type TriadStructuredTurnDispatchState
} from '../../shared/triad-studio/triad-delivery-outcome'
import { errorMessage } from '../../shared/errors/error-message'

export type TriadDeliveryOutcome = TriadDeliveryResolution & { canAutoRetry: boolean }

export type TriadDeliveryRuntime = CreateSupportRuntime & {
  requireStore?: AgentLaunchSurfaceExecution['runtime']['requireStore']
}

type RetryEvidence = { hasIdempotentOperationId: boolean; attemptCount: number; reason?: string }
type HaltFields = { retryable: false; neverResend: true; requiresManualAction: true }
type TurnFailureStatus = 'unconfirmed' | 'pending-timeout'

const HALT: HaltFields = { retryable: false, neverResend: true, requiresManualAction: true }

function launchFail(reason: string): TriadDeliveryResolution {
  return { ...HALT, status: 'unconfirmed', source: 'launch', reason }
}

function turnFail(status: TurnFailureStatus, reason: string): TriadDeliveryResolution {
  return { ...HALT, status, source: 'structured-turn', reason }
}

function retryEvidence(operationId: string, attemptCount: number): RetryEvidence {
  return { hasIdempotentOperationId: operationId.trim().length > 0, attemptCount }
}

export type TriadLaunchDeliveryInput = RetryEvidence & { outcome: string; messageId?: string }

export function safeResolveLaunchDelivery(input: TriadLaunchDeliveryInput) {
  if (!Number.isInteger(input.attemptCount) || input.attemptCount < 0) {
    return launchFail('Invalid attemptCount.')
  }
  const { outcome } = input
  const resolution =
    outcome === 'journaled'
      ? resolveLaunchPromptDelivery({ ...input, outcome, messageId: input.messageId ?? '' })
      : outcome === 'handed-to-terminal' || outcome === 'not-delivered' || outcome === 'unconfirmed'
        ? resolveLaunchPromptDelivery({ ...input, outcome })
        : launchFail(`Unknown launch prompt outcome: ${String(outcome)}`)
  const reason = input.reason?.trim()
  return reason !== undefined && reason.length > 0 && !resolution.reason?.trim()
    ? { ...resolution, reason: input.reason }
    : resolution
}

export type TriadStructuredDeliveryInput = {
  kind: string
  elapsedMs: number
  budgetMs?: number
  cancelled?: boolean
  refusalCode?: string
  reason?: string | null
  clientMessageId?: string
  submission?: { dispatchState: string; reason?: string | null }
}

function isDispatchState(value: string): value is TriadStructuredTurnDispatchState {
  return value === 'pending' || value === 'accepted' || value === 'rejected' || value === 'unknown'
}

export function safeResolveStructuredTurnDelivery(
  input: TriadStructuredDeliveryInput
): TriadDeliveryResolution {
  if (input.cancelled === true) {
    return resolveStructuredTurnDelivery({
      kind: 'refused',
      refusalCode: '',
      elapsedMs: 0,
      cancelled: true
    })
  }
  const invalidElapsed = !Number.isFinite(input.elapsedMs) || input.elapsedMs < 0
  if (invalidElapsed && input.kind === 'sent' && input.submission?.dispatchState === 'pending') {
    return turnFail('pending-timeout', 'Invalid elapsedMs.')
  }
  const elapsedMs = invalidElapsed ? 0 : input.elapsedMs
  const { budgetMs } = input
  const timing = budgetMs === undefined ? { elapsedMs } : { elapsedMs, budgetMs }
  if (input.kind === 'refused') {
    if (typeof input.refusalCode !== 'string') {
      return turnFail('unconfirmed', 'Invalid refusalCode.')
    }
    return resolveStructuredTurnDelivery({
      kind: 'refused',
      refusalCode: input.refusalCode,
      ...timing,
      ...(input.reason === undefined ? {} : { reason: input.reason })
    })
  }
  if (input.kind !== 'queued' && input.kind !== 'sent') {
    const unknownKind = `Unknown structured turn outcome kind: ${String(input.kind)}`
    return turnFail('unconfirmed', input.reason ?? unknownKind)
  }
  if (typeof input.clientMessageId !== 'string') {
    return turnFail('unconfirmed', 'Invalid clientMessageId.')
  }
  const clientMessageId = input.clientMessageId
  if (input.kind === 'queued') {
    return resolveStructuredTurnDelivery({ kind: 'queued', clientMessageId, ...timing })
  }
  const { submission } = input
  if (submission === undefined) {
    return resolveStructuredTurnDelivery({ kind: 'sent', clientMessageId, ...timing })
  }
  if (!isDispatchState(submission.dispatchState)) {
    return turnFail(
      'unconfirmed',
      `Unknown structured turn dispatch state: ${String(submission.dispatchState)}`
    )
  }
  const { dispatchState } = submission
  const reason = submission.reason
  return resolveStructuredTurnDelivery({
    kind: 'sent',
    clientMessageId,
    submission: { dispatchState, ...(reason === undefined ? {} : { reason }) },
    ...timing
  })
}

type TriadFollowUpHost = StructuredAgentTurnHost & {
  deps: { store: { getConversation: (sessionId: string) => { currentFence: number } | null } }
}

export function resolveTriadConversationFence(host: TriadFollowUpHost, sessionId: string): number {
  return host.deps.store.getConversation(sessionId)?.currentFence ?? 0
}

export type TriadInitialTurnArgs = {
  runtime: TriadDeliveryRuntime
  worktreeId: string
  agent: TuiAgent
  promptText: string
  operationId: string
  attemptCount: number
  surfaces: AgentLaunchSurfaceFactory
  launchOptions?: Readonly<Record<string, string>>
  chatOptions?: Readonly<Record<string, string>>
  signal?: AbortSignal
}

export async function deliverTriadInitialTurn(
  args: TriadInitialTurnArgs
): Promise<TriadDeliveryOutcome> {
  const { runtime, worktreeId, agent, promptText, operationId, attemptCount, surfaces, signal } =
    args
  const evidence = retryEvidence(operationId, attemptCount)
  const support = await readStructuredCreateSupport(runtime, { worktreeId }, agent, false)
  let input: TriadLaunchDeliveryInput
  if (support?.supported === true) {
    const inputs = launchPromptCreateInputs(
      { prompt: { text: promptText, delivery: 'submit' } },
      signal
    )
    const { firstMessage } = inputs
    const trimmedOpId = operationId.trim()
    const turnInputs =
      firstMessage !== undefined && trimmedOpId.length > 0
        ? { ...inputs, firstMessage: { ...firstMessage, clientMessageId: trimmedOpId } }
        : inputs
    const extras = {
      ...(args.launchOptions ? { options: args.launchOptions } : {}),
      ...(args.chatOptions ? { chatOptions: args.chatOptions } : {})
    }
    const seed = { ...turnInputs, ...extras }
    try {
      const created = await surfaces.createStructuredSession({ worktreeId, agent, ...seed })
      input =
        created.firstMessage !== undefined
          ? { outcome: 'journaled', messageId: created.firstMessage.clientMessageId, ...evidence }
          : {
              outcome: inputs.firstMessage === undefined ? 'not-delivered' : 'unconfirmed',
              ...evidence
            }
    } catch (error) {
      input = { outcome: 'unconfirmed', reason: errorMessage(error), ...evidence }
    }
  } else {
    const intent: AgentLaunchIntent = {
      agent,
      target: { kind: 'existing', worktree: worktreeId },
      prompt: { text: promptText, delivery: 'submit' }
    }
    try {
      const created = await surfaces.createTerminalAgent({
        worktreeId,
        agent,
        ...terminalPromptCreateInputs(intent),
        ...(args.launchOptions ? { options: args.launchOptions } : {}),
        ...(signal ? { signal } : {})
      })
      if (created.promptRodeLaunchCommand === true) {
        input = { outcome: 'handed-to-terminal', ...evidence }
      } else {
        const execution: AgentLaunchSurfaceExecution = {
          runtime: {
            getStructuredAgentSessionCreateSupport: (selector, agentId, options) =>
              runtime.getStructuredAgentSessionCreateSupport(selector, agentId, options),
            requireStore: () => runtime.requireStore?.() ?? { getSettings: () => null }
          },
          intent,
          surfaces,
          ...(signal ? { signal } : {})
        }
        const disposal = await deliverTerminalLaunchPrompt(execution, created.handle, {
          freshLaunch: true,
          ...(created.terminalCreation ? { terminalCreation: created.terminalCreation } : {})
        })
        input =
          disposal.outcome === 'journaled'
            ? { outcome: 'journaled', messageId: disposal.messageId, ...evidence }
            : { outcome: disposal.outcome, ...evidence }
      }
    } catch (error) {
      input = { outcome: 'unconfirmed', reason: errorMessage(error), ...evidence }
    }
  }
  const resolution = safeResolveLaunchDelivery(input)
  return { ...resolution, canAutoRetry: canAutoRetryTriadDelivery(resolution, evidence) }
}

export type TriadFollowUpTurnArgs = {
  host: TriadFollowUpHost
  sessionId: string
  callerKey: string
  operationId: string
  promptText: string
  attemptCount: number
  budgetMs?: number
}

function structuredInput(
  outcome: StructuredSessionTurnOutcome,
  elapsedMs: number,
  budgetMs: number
): TriadStructuredDeliveryInput {
  if (outcome.kind === 'refused') {
    return {
      kind: 'refused',
      refusalCode: outcome.refusal.code,
      reason: outcome.refusal.message,
      elapsedMs,
      budgetMs
    }
  }
  if (outcome.kind === 'queued') {
    return { kind: 'queued', clientMessageId: outcome.clientMessageId, elapsedMs, budgetMs }
  }
  const { submission } = outcome
  const extra =
    submission === undefined
      ? {}
      : { submission: { dispatchState: submission.dispatchState, reason: submission.reason } }
  return { kind: 'sent', clientMessageId: outcome.clientMessageId, elapsedMs, budgetMs, ...extra }
}

export async function sendTriadFollowUpTurn(
  args: TriadFollowUpTurnArgs
): Promise<TriadDeliveryOutcome> {
  const startedAt = Date.now()
  const budgetMs = args.budgetMs ?? TRIAD_DEFAULT_TURN_SETTLEMENT_BUDGET_MS
  const turn: StructuredSessionTurn = {
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: args.promptText }] },
    operationId: args.operationId,
    expectedRuntimeFence: resolveTriadConversationFence(args.host, args.sessionId),
    delivery: 'now'
  }
  let input: TriadStructuredDeliveryInput
  try {
    const outcome = await sendAgentTurn({
      kind: 'structured-session',
      host: args.host,
      sessionId: args.sessionId,
      callerKey: args.callerKey,
      budgetMs,
      turn
    })
    input = structuredInput(outcome, Date.now() - startedAt, budgetMs)
  } catch (error) {
    input = {
      kind: 'host-error',
      elapsedMs: Date.now() - startedAt,
      budgetMs,
      reason: errorMessage(error)
    }
  }
  const resolution = safeResolveStructuredTurnDelivery(input)
  const evidence = retryEvidence(args.operationId, args.attemptCount)
  return { ...resolution, canAutoRetry: canAutoRetryTriadDelivery(resolution, evidence) }
}
