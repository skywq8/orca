import { describe, expect, it } from 'vitest'
import { launchPromptCreateInputs } from '../agent-launch/agent-launch-prompt-delivery'
import type { AgentLaunchSurfaceFactory } from '../agent-launch/agent-launch-surface-factories'
import { canAutoRetryTriadDelivery } from '../../shared/triad-studio/triad-delivery-outcome'
import {
  deliverTriadInitialTurn,
  resolveTriadConversationFence,
  safeResolveLaunchDelivery,
  safeResolveStructuredTurnDelivery,
  sendTriadFollowUpTurn,
  type TriadDeliveryRuntime
} from './triad-dual-channel-delivery'
import { createTriadSurfaceFactory } from './triad-surface-factory'

type StructuredArgs = Parameters<AgentLaunchSurfaceFactory['createStructuredSession']>[0]
type TerminalArgs = Parameters<AgentLaunchSurfaceFactory['createTerminalAgent']>[0]
type DeliverArgs = Parameters<NonNullable<AgentLaunchSurfaceFactory['deliverTerminalPrompt']>>[0]
type FollowUpHost = Parameters<typeof resolveTriadConversationFence>[0]

function makeFactory(
  overrides: Partial<AgentLaunchSurfaceFactory> = {}
): AgentLaunchSurfaceFactory {
  return {
    createStructuredSession: async () => ({ sessionId: 'sess-1', handle: 'h-1', fence: 1 }),
    createTerminalAgent: async () => ({ handle: 'term-1' }),
    ...overrides
  }
}

function hostWithConversation(
  getConversation: FollowUpHost['deps']['store']['getConversation']
): FollowUpHost {
  return {
    send: async () => {
      throw new Error('send should not be called')
    },
    waitForSendSettlement: async () => {
      throw new Error('waitForSendSettlement should not be called')
    },
    deps: { store: { getConversation } }
  }
}

describe('createTriadSurfaceFactory', () => {
  it('forwards firstMessage, startupPrompt, and deliverTerminalPrompt to host deps', async () => {
    const structuredCalls: StructuredArgs[] = []
    const terminalCalls: TerminalArgs[] = []
    const deliverCalls: DeliverArgs[] = []
    const surface = {
      sessionId: 's-1',
      handle: 'h-1',
      fence: 1,
      firstMessage: { clientMessageId: 'cm-1' }
    }
    const factory = createTriadSurfaceFactory({
      createStructuredForWorktree: async (args) => {
        structuredCalls.push(args)
        return surface
      },
      createTerminalForWorktree: async (args) => {
        terminalCalls.push(args)
        return { handle: 'term-1', promptRodeLaunchCommand: true }
      },
      deliverTerminalPromptToPty: async (args) => {
        deliverCalls.push(args)
        return true
      }
    })
    const { firstMessage } = launchPromptCreateInputs({
      prompt: { text: 'run it', delivery: 'submit' }
    })
    const created = await factory.createStructuredSession({
      worktreeId: 'wt-1',
      agent: 'claude',
      ...(firstMessage ? { firstMessage } : {})
    })
    expect(created).toEqual(surface)
    expect(structuredCalls[0]?.firstMessage).toBe(firstMessage)
    const terminal = await factory.createTerminalAgent({
      worktreeId: 'wt-2',
      agent: 'trae',
      startupPrompt: 'typed line'
    })
    expect(terminal).toEqual({ handle: 'term-1', promptRodeLaunchCommand: true })
    expect(terminalCalls[0]?.startupPrompt).toBe('typed line')
    const delivered = await factory.deliverTerminalPrompt?.({
      handle: 'term-1',
      agent: 'trae',
      freshLaunch: true,
      prompt: { text: 'next', delivery: 'submit' }
    })
    expect(delivered).toBe(true)
    expect(deliverCalls[0]?.handle).toBe('term-1')
    expect(deliverCalls[0]?.prompt).toEqual({ text: 'next', delivery: 'submit' })
  })

  it('rejects a blank worktreeId or handle before touching host deps', async () => {
    let calls = 0
    const factory = createTriadSurfaceFactory({
      createStructuredForWorktree: async () => {
        calls += 1
        return { sessionId: 's', handle: 'h', fence: 1 }
      },
      createTerminalForWorktree: async () => {
        calls += 1
        return { handle: 'term' }
      },
      deliverTerminalPromptToPty: async () => {
        calls += 1
        return true
      }
    })
    await expect(
      factory.createStructuredSession({ worktreeId: '  ', agent: 'claude' })
    ).rejects.toThrow('Triad surface factory requires a non-empty worktreeId.')
    await expect(factory.createTerminalAgent({ worktreeId: '  ', agent: 'trae' })).rejects.toThrow(
      'Triad surface factory requires a non-empty worktreeId.'
    )
    const deliver = factory.deliverTerminalPrompt
    expect(deliver).toBeDefined()
    if (deliver) {
      await expect(
        deliver({
          handle: '   ',
          agent: 'trae',
          freshLaunch: true,
          prompt: { text: 'x', delivery: 'submit' }
        })
      ).rejects.toThrow('Triad surface factory requires a non-empty handle.')
    }
    expect(calls).toBe(0)
  })
})

describe('resolveTriadConversationFence', () => {
  it('reads the live conversation fence and falls back to zero when missing', () => {
    const seen: string[] = []
    const host = hostWithConversation((sessionId) => {
      seen.push(sessionId)
      return sessionId === 'sess-1' ? { currentFence: 7 } : null
    })
    expect(resolveTriadConversationFence(host, 'sess-1')).toBe(7)
    expect(resolveTriadConversationFence(host, 'sess-missing')).toBe(0)
    expect(seen).toEqual(['sess-1', 'sess-missing'])
  })
})

describe('safeResolveLaunchDelivery', () => {
  it('fails closed for invalid attemptCount values', () => {
    for (const attemptCount of [-1, 0.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const result = safeResolveLaunchDelivery({
        outcome: 'journaled',
        messageId: 'msg-1',
        hasIdempotentOperationId: true,
        attemptCount
      })
      expect(result.status).toBe('unconfirmed')
      expect(result.source).toBe('launch')
      expect(result.retryable).toBe(false)
      expect(result.neverResend).toBe(true)
      expect(result.requiresManualAction).toBe(true)
      expect(result.reason).toBe('Invalid attemptCount.')
    }
  })

  it('fails closed for unknown runtime outcomes', () => {
    const result = safeResolveLaunchDelivery({
      outcome: 'delivered?',
      hasIdempotentOperationId: true,
      attemptCount: 0
    })
    expect(result.status).toBe('unconfirmed')
    expect(result.source).toBe('launch')
    expect(result.retryable).toBe(false)
    expect(result.neverResend).toBe(true)
    expect(result.requiresManualAction).toBe(true)
    expect(result.reason).toContain('Unknown launch prompt outcome')
  })
})

describe('safeResolveStructuredTurnDelivery', () => {
  it('fails closed for invalid elapsedMs values and never allows a blind resend', () => {
    for (const elapsedMs of [Number.NaN, -1, Number.POSITIVE_INFINITY]) {
      const result = safeResolveStructuredTurnDelivery({
        kind: 'sent',
        elapsedMs,
        clientMessageId: 'cm-1',
        submission: { dispatchState: 'pending' }
      })
      expect(result.status).toBe('pending-timeout')
      expect(result.source).toBe('structured-turn')
      expect(result.retryable).toBe(false)
      expect(result.neverResend).toBe(true)
      expect(result.requiresManualAction).toBe(true)
      expect(result.reason).toBe('Invalid elapsedMs.')
      expect(
        canAutoRetryTriadDelivery(result, { hasIdempotentOperationId: true, attemptCount: 0 })
      ).toBe(false)
    }
  })

  it('keeps a refused outcome even when elapsedMs is invalid', () => {
    const result = safeResolveStructuredTurnDelivery({
      kind: 'refused',
      elapsedMs: Number.NaN,
      refusalCode: 'busy',
      reason: 'try later'
    })
    expect(result.status).toBe('refused')
    expect(result.source).toBe('structured-turn')
    expect(result.refusalCode).toBe('busy')
    expect(result.retryable).toBe(false)
    expect(result.neverResend).toBe(true)
    expect(result.requiresManualAction).toBe(true)
  })

  it('fails closed for an unknown dispatch state', () => {
    const result = safeResolveStructuredTurnDelivery({
      kind: 'sent',
      elapsedMs: 5,
      clientMessageId: 'cm-1',
      submission: { dispatchState: 'shipped' }
    })
    expect(result.status).toBe('unconfirmed')
    expect(result.neverResend).toBe(true)
    expect(result.retryable).toBe(false)
    expect(result.requiresManualAction).toBe(true)
    expect(result.reason).toContain('Unknown structured turn dispatch state')
  })
})

describe('deliverTriadInitialTurn', () => {
  const structuredRuntime: TriadDeliveryRuntime = {
    getStructuredAgentSessionCreateSupport: async () => ({ supported: true })
  }

  it('delivers through the structured channel and reports journaled', async () => {
    const calls: StructuredArgs[] = []
    const surfaces = makeFactory({
      createStructuredSession: async (args) => {
        calls.push(args)
        return {
          sessionId: 'sess-1',
          handle: 'h-1',
          fence: 1,
          firstMessage: args.firstMessage
            ? { clientMessageId: args.firstMessage.clientMessageId }
            : { clientMessageId: 'missing' }
        }
      }
    })
    const result = await deliverTriadInitialTurn({
      runtime: structuredRuntime,
      worktreeId: 'wt-1',
      agent: 'claude',
      promptText: 'hello',
      operationId: '  op-1  ',
      attemptCount: 0,
      surfaces
    })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.firstMessage).toBeDefined()
    expect(calls[0]?.firstMessage?.clientMessageId).toBe('op-1')
    expect(result.status).toBe('journaled')
    expect(result.source).toBe('launch')
    expect(result.messageId).toBe(calls[0]?.firstMessage?.clientMessageId)
    expect(result.canAutoRetry).toBe(false)
    expect(result.neverResend).toBe(true)
    expect(result.requiresManualAction).toBe(false)
  })

  it('falls back to the terminal channel for pure TUI agents and hands the prompt to the PTY', async () => {
    const terminalCalls: TerminalArgs[] = []
    const deliverCalls: DeliverArgs[] = []
    const surfaces = makeFactory({
      createTerminalAgent: async (args) => {
        terminalCalls.push(args)
        return { handle: 'term-1' }
      },
      deliverTerminalPrompt: async (args) => {
        deliverCalls.push(args)
        return true
      }
    })
    const runtime: TriadDeliveryRuntime = {
      getStructuredAgentSessionCreateSupport: async () => {
        throw new Error('a pure TUI agent must not read structured support')
      }
    }
    const result = await deliverTriadInitialTurn({
      runtime,
      worktreeId: 'wt-1',
      agent: 'trae',
      promptText: 'hello',
      operationId: 'op-1',
      attemptCount: 0,
      surfaces
    })
    expect(terminalCalls).toHaveLength(1)
    expect(deliverCalls).toHaveLength(1)
    expect(deliverCalls[0]?.handle).toBe('term-1')
    expect(deliverCalls[0]?.freshLaunch).toBe(true)
    expect(deliverCalls[0]?.prompt).toEqual({ text: 'hello', delivery: 'submit' })
    expect(result.status).toBe('handed-to-terminal')
    expect(result.source).toBe('launch')
    expect(result.retryable).toBe(false)
    expect(result.canAutoRetry).toBe(false)
    expect(result.neverResend).toBe(true)
  })

  it('allows one automatic retry only for an idempotent not-delivered launch', async () => {
    const surfaces = makeFactory({
      createStructuredSession: async () => ({ sessionId: 'sess-1', handle: 'h-1', fence: 1 })
    })
    const retryable = await deliverTriadInitialTurn({
      runtime: structuredRuntime,
      worktreeId: 'wt-1',
      agent: 'claude',
      promptText: '',
      operationId: 'op-1',
      attemptCount: 0,
      surfaces
    })
    expect(retryable.status).toBe('not-delivered')
    expect(retryable.retryable).toBe(true)
    expect(retryable.neverResend).toBe(false)
    expect(retryable.canAutoRetry).toBe(true)

    const exhausted = await deliverTriadInitialTurn({
      runtime: structuredRuntime,
      worktreeId: 'wt-1',
      agent: 'claude',
      promptText: '',
      operationId: 'op-1',
      attemptCount: 1,
      surfaces
    })
    expect(exhausted.status).toBe('not-delivered')
    expect(exhausted.retryable).toBe(false)
    expect(exhausted.canAutoRetry).toBe(false)

    const anonymous = await deliverTriadInitialTurn({
      runtime: structuredRuntime,
      worktreeId: 'wt-1',
      agent: 'claude',
      promptText: '',
      operationId: '   ',
      attemptCount: 0,
      surfaces
    })
    expect(anonymous.status).toBe('not-delivered')
    expect(anonymous.retryable).toBe(false)
    expect(anonymous.canAutoRetry).toBe(false)
  })

  it('keeps the structured launch error reason on unconfirmed without automatic retry', async () => {
    const surfaces = makeFactory({
      createStructuredSession: async () => {
        throw new Error('Invalid operation id format')
      }
    })
    const result = await deliverTriadInitialTurn({
      runtime: structuredRuntime,
      worktreeId: 'wt-1',
      agent: 'claude',
      promptText: 'hello',
      operationId: 'op-1',
      attemptCount: 0,
      surfaces
    })
    expect(result.status).toBe('unconfirmed')
    expect(result.canAutoRetry).toBe(false)
    expect(result.neverResend).toBe(true)
    expect(result.retryable).toBe(false)
    expect(result.requiresManualAction).toBe(true)
    expect(result.reason).toBe('Invalid operation id format')
  })

  it('keeps the terminal launch error reason on unconfirmed without automatic retry', async () => {
    const surfaces = makeFactory({
      createTerminalAgent: async () => {
        throw new Error('terminal launch refused')
      }
    })
    const runtime: TriadDeliveryRuntime = {
      getStructuredAgentSessionCreateSupport: async () => {
        throw new Error('a pure TUI agent must not read structured support')
      }
    }
    const result = await deliverTriadInitialTurn({
      runtime,
      worktreeId: 'wt-1',
      agent: 'trae',
      promptText: 'hello',
      operationId: 'op-1',
      attemptCount: 0,
      surfaces
    })
    expect(result.status).toBe('unconfirmed')
    expect(result.neverResend).toBe(true)
    expect(result.reason).toBe('terminal launch refused')
  })
})

describe('sendTriadFollowUpTurn', () => {
  it('reports the host error message when the turn send throws', async () => {
    const base = hostWithConversation(() => null)
    const host = {
      ...base,
      send: async () => {
        throw new Error('boom')
      }
    }
    const result = await sendTriadFollowUpTurn({
      host,
      sessionId: 'sess-1',
      callerKey: 'triad',
      operationId: 'op-1',
      promptText: 'hello',
      attemptCount: 0
    })
    expect(result.status).toBe('unconfirmed')
    expect(result.source).toBe('structured-turn')
    expect(result.reason).toContain('boom')
    expect(result.canAutoRetry).toBe(false)
    expect(result.neverResend).toBe(true)
  })
})
