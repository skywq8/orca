import { describe, expect, it } from 'vitest'
import {
  buildTriadThreadId,
  copySafeText,
  formatTriadFlowGoalFromMessage
} from './triad-discuss-message-format'

describe('buildTriadThreadId', () => {
  it('builds an ascii slug with a base36 timestamp suffix and optional entropy token', () => {
    expect(buildTriadThreadId('My First Thread!', 1700000000000, '')).toBe(
      'thread-my-first-thread-loyw3v28'
    )
    expect(buildTriadThreadId('My First Thread!', 1700000000000, 'AB-12_cd99')).toBe(
      'thread-my-first-thread-loyw3v28-ab12cd'
    )
  })

  it('prevents collisions for identical non-ascii titles created in the same millisecond', () => {
    const first = buildTriadThreadId('设计讨论', 1700000000123)
    const second = buildTriadThreadId('设计讨论', 1700000000123)
    expect(first).toMatch(/^thread-topic-loyw3v5n-[a-z0-9]{6}$/)
    expect(second).toMatch(/^thread-topic-loyw3v5n-[a-z0-9]{6}$/)
    expect(first).not.toBe(second)
  })

  it('trims surrounding whitespace and separators and truncates the timestamp', () => {
    expect(buildTriadThreadId('  --Hello, World!!  ', 12345.9, '')).toBe('thread-hello-world-9ix')
  })

  it('clamps negative timestamps to zero', () => {
    expect(buildTriadThreadId('Deep Work', -5, '')).toBe('thread-deep-work-0')
  })
})

describe('formatTriadFlowGoalFromMessage', () => {
  it('trims the message and normalizes line endings', () => {
    expect(formatTriadFlowGoalFromMessage('  line1\r\nline2\rline3  ')).toBe('line1\nline2\nline3')
  })

  it('returns an empty string for blank content', () => {
    expect(formatTriadFlowGoalFromMessage(' \n\t ')).toBe('')
  })

  it('truncates by code points without splitting surrogate pairs', () => {
    expect(formatTriadFlowGoalFromMessage('a😀b', 2)).toBe('a😀')
    expect(formatTriadFlowGoalFromMessage('😀😀😀', 2)).toBe('😀😀')
    expect(formatTriadFlowGoalFromMessage('hello', 0)).toBe('')
    expect(formatTriadFlowGoalFromMessage('abc', 2.9)).toBe('ab')
  })
})

describe('copySafeText', () => {
  it('normalizes newlines and strips null characters', () => {
    expect(copySafeText('a\r\nb\u0000c')).toBe('a\nbc')
  })
})
