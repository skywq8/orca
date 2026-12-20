import { describe, expect, it } from 'vitest'
import {
  canAutoRetryTriadDelivery,
  resolveLaunchPromptDelivery,
  resolveStructuredTurnDelivery
} from './triad-delivery-outcome'
import type {
  TriadAutoRetryContext,
  TriadStructuredTurnOutcomeInput
} from './triad-delivery-outcome'

const retryableContext: TriadAutoRetryContext = {
  hasIdempotentOperationId: true,
  attemptCount: 0
}

function sentPending(elapsedMs: number, budgetMs?: number): TriadStructuredTurnOutcomeInput {
  return {
    kind: 'sent',
    clientMessageId: 'client-1',
    elapsedMs,
    submission: { dispatchState: 'pending' },
    ...(budgetMs === undefined ? {} : { budgetMs })
  }
}

describe('resolveLaunchPromptDelivery', () => {
  it('maps launch outcomes to explicit delivery resolutions', () => {
    expect(
      resolveLaunchPromptDelivery({
        outcome: 'journaled',
        messageId: 'message-7',
        hasIdempotentOperationId: false,
        attemptCount: 0
      })
    ).toEqual({
      status: 'journaled',
      source: 'launch',
      retryable: false,
      neverResend: true,
      requiresManualAction: false,
      messageId: 'message-7'
    })

    expect(
      resolveLaunchPromptDelivery({
        outcome: 'handed-to-terminal',
        hasIdempotentOperationId: true,
        attemptCount: 0
      })
    ).toEqual({
      status: 'handed-to-terminal',
      source: 'launch',
      retryable: false,
      neverResend: true,
      requiresManualAction: false
    })

    expect(
      resolveLaunchPromptDelivery({
        outcome: 'unconfirmed',
        hasIdempotentOperationId: true,
        attemptCount: 0
      })
    ).toEqual({
      status: 'unconfirmed',
      source: 'launch',
      retryable: false,
      neverResend: true,
      requiresManualAction: true
    })
  })

  it('allows one automatic retry only for not-delivered with idempotent evidence', () => {
    expect(
      resolveLaunchPromptDelivery({
        outcome: 'not-delivered',
        hasIdempotentOperationId: true,
        attemptCount: 0
      })
    ).toEqual({
      status: 'not-delivered',
      source: 'launch',
      retryable: true,
      neverResend: false,
      requiresManualAction: false
    })

    expect(
      resolveLaunchPromptDelivery({
        outcome: 'not-delivered',
        hasIdempotentOperationId: true,
        attemptCount: 1
      })
    ).toEqual({
      status: 'not-delivered',
      source: 'launch',
      retryable: false,
      neverResend: false,
      requiresManualAction: true
    })

    expect(
      resolveLaunchPromptDelivery({
        outcome: 'not-delivered',
        hasIdempotentOperationId: false,
        attemptCount: 0
      })
    ).toEqual({
      status: 'not-delivered',
      source: 'launch',
      retryable: false,
      neverResend: false,
      requiresManualAction: true
    })
  })
})

describe('resolveStructuredTurnDelivery', () => {
  it('treats cancellation as an explicit terminal resolution', () => {
    expect(
      resolveStructuredTurnDelivery({
        kind: 'sent',
        clientMessageId: 'client-1',
        submission: { dispatchState: 'pending' },
        elapsedMs: 10,
        cancelled: true
      })
    ).toEqual({
      status: 'cancelled',
      source: 'structured-turn',
      retryable: false,
      neverResend: true,
      requiresManualAction: false
    })
  })

  it('maps refused and queued outcomes without offering a resend', () => {
    expect(
      resolveStructuredTurnDelivery({
        kind: 'refused',
        refusalCode: 'session-closed',
        reason: 'Session was closed.',
        elapsedMs: 0
      })
    ).toEqual({
      status: 'refused',
      source: 'structured-turn',
      retryable: false,
      neverResend: true,
      requiresManualAction: true,
      refusalCode: 'session-closed',
      reason: 'Session was closed.'
    })

    expect(
      resolveStructuredTurnDelivery({
        kind: 'refused',
        refusalCode: 'empty',
        reason: '   ',
        elapsedMs: 0
      })
    ).toEqual({
      status: 'refused',
      source: 'structured-turn',
      retryable: false,
      neverResend: true,
      requiresManualAction: true,
      refusalCode: 'empty'
    })

    expect(
      resolveStructuredTurnDelivery({ kind: 'queued', clientMessageId: 'client-2', elapsedMs: 5 })
    ).toEqual({
      status: 'queued',
      source: 'structured-turn',
      retryable: false,
      neverResend: true,
      requiresManualAction: false,
      clientMessageId: 'client-2'
    })
  })

  it('maps every dispatch state for sent submissions', () => {
    expect(
      resolveStructuredTurnDelivery({
        kind: 'sent',
        clientMessageId: 'client-3',
        submission: { dispatchState: 'accepted' },
        elapsedMs: 1
      })
    ).toEqual({
      status: 'journaled',
      source: 'structured-turn',
      retryable: false,
      neverResend: true,
      requiresManualAction: false,
      clientMessageId: 'client-3'
    })

    expect(
      resolveStructuredTurnDelivery({
        kind: 'sent',
        clientMessageId: 'client-3',
        submission: { dispatchState: 'rejected', reason: 'host rejected the message' },
        elapsedMs: 1
      })
    ).toEqual({
      status: 'refused',
      source: 'structured-turn',
      retryable: false,
      neverResend: true,
      requiresManualAction: true,
      clientMessageId: 'client-3',
      reason: 'host rejected the message'
    })

    expect(
      resolveStructuredTurnDelivery({
        kind: 'sent',
        clientMessageId: 'client-3',
        submission: { dispatchState: 'unknown', reason: 'host restarted' },
        elapsedMs: 1
      })
    ).toEqual({
      status: 'unconfirmed',
      source: 'structured-turn',
      retryable: false,
      neverResend: true,
      requiresManualAction: true,
      clientMessageId: 'client-3',
      reason: 'host restarted'
    })

    expect(
      resolveStructuredTurnDelivery({
        kind: 'sent',
        clientMessageId: 'client-3',
        elapsedMs: 1
      })
    ).toEqual({
      status: 'unconfirmed',
      source: 'structured-turn',
      retryable: false,
      neverResend: true,
      requiresManualAction: true,
      clientMessageId: 'client-3'
    })

    expect(
      resolveStructuredTurnDelivery({
        kind: 'sent',
        clientMessageId: 'client-3',
        submission: { dispatchState: 'unknown', reason: '  ' },
        elapsedMs: 1
      })
    ).toEqual({
      status: 'unconfirmed',
      source: 'structured-turn',
      retryable: false,
      neverResend: true,
      requiresManualAction: true,
      clientMessageId: 'client-3'
    })
  })

  it('keeps unacknowledged pending sends queued until the settlement budget lapses', () => {
    expect(resolveStructuredTurnDelivery(sentPending(119_999))).toEqual({
      status: 'queued',
      source: 'structured-turn',
      retryable: false,
      neverResend: true,
      requiresManualAction: false,
      clientMessageId: 'client-1'
    })

    expect(resolveStructuredTurnDelivery(sentPending(120_000))).toEqual({
      status: 'pending-timeout',
      source: 'structured-turn',
      retryable: false,
      neverResend: true,
      requiresManualAction: true,
      clientMessageId: 'client-1'
    })

    expect(resolveStructuredTurnDelivery(sentPending(499, 500)).status).toBe('queued')
    expect(resolveStructuredTurnDelivery(sentPending(500, 500)).status).toBe('pending-timeout')

    for (const invalidBudget of [0, -5, Number.NaN]) {
      expect(resolveStructuredTurnDelivery(sentPending(119_999, invalidBudget)).status).toBe(
        'queued'
      )
      expect(resolveStructuredTurnDelivery(sentPending(120_000, invalidBudget)).status).toBe(
        'pending-timeout'
      )
    }
  })
})

describe('canAutoRetryTriadDelivery', () => {
  it('never auto-retries outcomes that must not be resent without user input', () => {
    const blocked = [
      resolveLaunchPromptDelivery({
        outcome: 'handed-to-terminal',
        hasIdempotentOperationId: true,
        attemptCount: 0
      }),
      resolveLaunchPromptDelivery({
        outcome: 'unconfirmed',
        hasIdempotentOperationId: true,
        attemptCount: 0
      }),
      resolveStructuredTurnDelivery({ kind: 'refused', refusalCode: 'x', elapsedMs: 0 }),
      resolveStructuredTurnDelivery(sentPending(120_000))
    ]
    for (const resolution of blocked) {
      expect(canAutoRetryTriadDelivery(resolution, retryableContext)).toBe(false)
    }
  })

  it('allows at most one automatic retry for not-delivered with an idempotent operation id', () => {
    const retryable = resolveLaunchPromptDelivery({
      outcome: 'not-delivered',
      hasIdempotentOperationId: true,
      attemptCount: 0
    })
    expect(canAutoRetryTriadDelivery(retryable, retryableContext)).toBe(true)
    expect(
      canAutoRetryTriadDelivery(retryable, { hasIdempotentOperationId: true, attemptCount: 1 })
    ).toBe(false)
    expect(
      canAutoRetryTriadDelivery(retryable, { hasIdempotentOperationId: false, attemptCount: 0 })
    ).toBe(false)
    expect(
      canAutoRetryTriadDelivery(retryable, { hasIdempotentOperationId: true, attemptCount: -1 })
    ).toBe(false)
    expect(
      canAutoRetryTriadDelivery(retryable, { hasIdempotentOperationId: true, attemptCount: 0.5 })
    ).toBe(false)
  })

  it('rejects not-delivered resolutions that are already non-retryable', () => {
    const withoutId = resolveLaunchPromptDelivery({
      outcome: 'not-delivered',
      hasIdempotentOperationId: false,
      attemptCount: 0
    })
    expect(withoutId.retryable).toBe(false)
    expect(canAutoRetryTriadDelivery(withoutId, retryableContext)).toBe(false)

    const spent = resolveLaunchPromptDelivery({
      outcome: 'not-delivered',
      hasIdempotentOperationId: true,
      attemptCount: 1
    })
    expect(spent.retryable).toBe(false)
    expect(canAutoRetryTriadDelivery(spent, retryableContext)).toBe(false)
  })
})
