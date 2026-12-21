import { describe, expect, it } from 'vitest'
import { parseAgentSessionOperationTimestamp } from '../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import { toTriadHostOperationId } from './triad-host-operation-id'

const DAY_MS = 24 * 60 * 60 * 1000

describe('toTriadHostOperationId', () => {
  it('produces a native-shaped id with a fresh UTC day timestamp', () => {
    const now = Date.UTC(2026, 11, 21, 23, 59, 59, 999)
    const id = toTriadHostOperationId('dag-default:coordinator:0', now)
    expect(id).toMatch(/^\d{13}-[0-9a-f]{32}$/)
    expect(parseAgentSessionOperationTimestamp(id)).toBe(now - (now % DAY_MS))
  })

  it('keeps retries of one Triad operation identical within the same UTC day', () => {
    const first = toTriadHostOperationId(
      'thread-1:message-1:claude',
      Date.UTC(2026, 11, 21, 0, 0, 1)
    )
    const retry = toTriadHostOperationId(
      'thread-1:message-1:claude',
      Date.UTC(2026, 11, 21, 23, 59, 59)
    )
    expect(retry).toBe(first)
  })

  it('separates different Triad operations that share a timestamp', () => {
    const now = Date.UTC(2026, 11, 21, 12)
    expect(toTriadHostOperationId('thread-1:message-1:claude', now)).not.toBe(
      toTriadHostOperationId('thread-1:message-1:codex', now)
    )
  })
})
