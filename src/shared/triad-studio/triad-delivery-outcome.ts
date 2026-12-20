export const TRIAD_DEFAULT_TURN_SETTLEMENT_BUDGET_MS = 120_000
export const TRIAD_MAX_AUTO_RETRY_NOT_DELIVERED = 1

export type TriadDeliverySource = 'launch' | 'structured-turn'

export type TriadDeliveryStatus =
  | 'journaled'
  | 'queued'
  | 'handed-to-terminal'
  | 'pending-timeout'
  | 'not-delivered'
  | 'unconfirmed'
  | 'refused'
  | 'cancelled'

export type TriadDeliveryResolution = {
  status: TriadDeliveryStatus
  source: TriadDeliverySource
  retryable: boolean
  neverResend: boolean
  requiresManualAction: boolean
  messageId?: string
  clientMessageId?: string
  reason?: string
  refusalCode?: string
}

type TriadLaunchRetryEvidence = {
  hasIdempotentOperationId: boolean
  attemptCount: number
}

export type TriadLaunchPromptOutcomeInput = TriadLaunchRetryEvidence &
  (
    | { outcome: 'journaled'; messageId: string }
    | { outcome: 'handed-to-terminal' }
    | { outcome: 'not-delivered' }
    | { outcome: 'unconfirmed' }
  )

export type TriadStructuredTurnDispatchState = 'pending' | 'accepted' | 'rejected' | 'unknown'

export type TriadStructuredTurnSubmission = {
  dispatchState: TriadStructuredTurnDispatchState
  reason?: string | null
}

type TriadStructuredTurnCommon = {
  elapsedMs: number
  budgetMs?: number
  cancelled?: boolean
}

export type TriadStructuredTurnOutcomeInput = TriadStructuredTurnCommon &
  (
    | { kind: 'refused'; refusalCode: string; reason?: string | null }
    | { kind: 'queued'; clientMessageId: string }
    | { kind: 'sent'; clientMessageId: string; submission?: TriadStructuredTurnSubmission }
  )

export type TriadAutoRetryContext = {
  hasIdempotentOperationId: boolean
  attemptCount: number
}

function nonEmptyReason(
  reason: string | null | undefined
): { reason: string } | Record<string, never> {
  return typeof reason === 'string' && reason.trim().length > 0 ? { reason } : {}
}

function resolveSettlementBudget(budgetMs: number | undefined): number {
  if (typeof budgetMs === 'number' && Number.isFinite(budgetMs) && budgetMs > 0) {
    return budgetMs
  }
  return TRIAD_DEFAULT_TURN_SETTLEMENT_BUDGET_MS
}

export function resolveLaunchPromptDelivery(
  input: TriadLaunchPromptOutcomeInput
): TriadDeliveryResolution {
  switch (input.outcome) {
    case 'journaled':
      return {
        status: 'journaled',
        source: 'launch',
        retryable: false,
        neverResend: true,
        requiresManualAction: false,
        messageId: input.messageId
      }
    case 'handed-to-terminal':
      return {
        status: 'handed-to-terminal',
        source: 'launch',
        retryable: false,
        neverResend: true,
        requiresManualAction: false
      }
    case 'unconfirmed':
      return {
        status: 'unconfirmed',
        source: 'launch',
        retryable: false,
        neverResend: true,
        requiresManualAction: true
      }
    case 'not-delivered': {
      const retryable =
        input.hasIdempotentOperationId && input.attemptCount < TRIAD_MAX_AUTO_RETRY_NOT_DELIVERED
      return {
        status: 'not-delivered',
        source: 'launch',
        retryable,
        neverResend: false,
        requiresManualAction: !retryable
      }
    }
  }
}

export function resolveStructuredTurnDelivery(
  input: TriadStructuredTurnOutcomeInput
): TriadDeliveryResolution {
  if (input.cancelled === true) {
    return {
      status: 'cancelled',
      source: 'structured-turn',
      retryable: false,
      neverResend: true,
      requiresManualAction: false
    }
  }
  switch (input.kind) {
    case 'refused':
      return {
        status: 'refused',
        source: 'structured-turn',
        retryable: false,
        neverResend: true,
        requiresManualAction: true,
        refusalCode: input.refusalCode,
        ...nonEmptyReason(input.reason)
      }
    case 'queued':
      return {
        status: 'queued',
        source: 'structured-turn',
        retryable: false,
        neverResend: true,
        requiresManualAction: false,
        clientMessageId: input.clientMessageId
      }
    case 'sent': {
      const { submission } = input
      if (submission === undefined) {
        return {
          status: 'unconfirmed',
          source: 'structured-turn',
          retryable: false,
          neverResend: true,
          requiresManualAction: true,
          clientMessageId: input.clientMessageId
        }
      }
      switch (submission.dispatchState) {
        case 'accepted':
          return {
            status: 'journaled',
            source: 'structured-turn',
            retryable: false,
            neverResend: true,
            requiresManualAction: false,
            clientMessageId: input.clientMessageId
          }
        case 'rejected':
          return {
            status: 'refused',
            source: 'structured-turn',
            retryable: false,
            neverResend: true,
            requiresManualAction: true,
            clientMessageId: input.clientMessageId,
            ...nonEmptyReason(submission.reason)
          }
        case 'unknown':
          return {
            status: 'unconfirmed',
            source: 'structured-turn',
            retryable: false,
            neverResend: true,
            requiresManualAction: true,
            clientMessageId: input.clientMessageId,
            ...nonEmptyReason(submission.reason)
          }
        case 'pending': {
          const timedOut = input.elapsedMs >= resolveSettlementBudget(input.budgetMs)
          return {
            status: timedOut ? 'pending-timeout' : 'queued',
            source: 'structured-turn',
            retryable: false,
            neverResend: true,
            requiresManualAction: timedOut,
            clientMessageId: input.clientMessageId
          }
        }
      }
    }
  }
}

export function canAutoRetryTriadDelivery(
  resolution: TriadDeliveryResolution,
  context: TriadAutoRetryContext
): boolean {
  return (
    resolution.status === 'not-delivered' &&
    !resolution.neverResend &&
    resolution.retryable &&
    context.hasIdempotentOperationId &&
    Number.isInteger(context.attemptCount) &&
    context.attemptCount >= 0 &&
    context.attemptCount < TRIAD_MAX_AUTO_RETRY_NOT_DELIVERED
  )
}
