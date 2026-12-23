import { describe, expect, it } from 'vitest'
import { parseAgentSessionOperationTimestamp } from '../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import { toSafeReplyMessageId, toTriadHostOperationId } from './triad-host-operation-id'

const WINDOW_MS = 6 * 60 * 60 * 1000
const SAFE_REPLY_ID = /^reply-[A-Za-z0-9][A-Za-z0-9._-]*$/

describe('toTriadHostOperationId', () => {
  it('produces a native-shaped id whose timestamp stays within six hours before UTC midnight', () => {
    const now = Date.UTC(2026, 11, 21, 23, 59, 59)
    const id = toTriadHostOperationId('dag-default:coordinator:0', now)
    expect(id).toMatch(/^\d{13}-[0-9a-f]{32}$/)
    const timestamp = parseAgentSessionOperationTimestamp(id)
    if (timestamp === null) {
      throw new Error('operation id must carry a timestamp')
    }
    expect(timestamp).toBe(now - (now % WINDOW_MS))
    expect(now - timestamp).toBeLessThan(WINDOW_MS)
  })

  it('keeps retries of one Triad operation identical within the same six-hour window', () => {
    const first = toTriadHostOperationId(
      'thread-1:message-1:claude',
      Date.UTC(2026, 11, 21, 0, 0, 1)
    )
    const retry = toTriadHostOperationId(
      'thread-1:message-1:claude',
      Date.UTC(2026, 11, 21, 5, 59, 59)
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

describe('toSafeReplyMessageId', () => {
  it('keeps a safe turn id as the reply suffix', () => {
    expect(toSafeReplyMessageId('turn-abc_1.2')).toBe('reply-turn-abc_1.2')
  })

  it('hashes unsafe turn ids deterministically into a safe reply id', () => {
    expect(toSafeReplyMessageId('path:0000000000000001')).toBe('reply-77cdd1be7992ae9e47ea0889')
    expect(toSafeReplyMessageId('turn..id')).toBe('reply-8866cc0303dd3d680934b9b5')
    expect(toSafeReplyMessageId('has space')).toBe('reply-47b5c36fc0b017ba576f10f9')
    expect(toSafeReplyMessageId('')).toBe('reply-e3b0c44298fc1c149afbf4c8')
  })

  it('always returns ids accepted as thread message identifiers', () => {
    for (const turnId of ['safe-turn', 'path:0000000000000001', 'turn..id', 'has space', '']) {
      const id = toSafeReplyMessageId(turnId)
      expect(id).toBe(toSafeReplyMessageId(turnId))
      expect(id).toMatch(SAFE_REPLY_ID)
      expect(id).not.toContain('..')
    }
  })
})
