import { describe, expect, it } from 'vitest'
import {
  appendMentionToDraft,
  buildParallelMentionDispatches,
  extractUnknownTriadMentions,
  parseTriadMentions,
  shouldSuggestThreadArchive,
  validateTriadDeleteThreadInput
} from './triad-mention-contract'
import type { TriadDiscussionThread } from './triad-mention-contract'

const knownAgents = ['Claude', 'Codex', 'antigravity', 'gemini', 'opencode', 'cursor', 'copilot']

function mentionValue(result: ReturnType<typeof parseTriadMentions>): string[] {
  if (!result.ok) {
    throw new Error(result.message)
  }
  return result.value
}

function mentionFailureCode(result: ReturnType<typeof parseTriadMentions>): string {
  expect(result.ok).toBe(false)
  return result.ok ? 'unexpected-success' : result.code
}

describe('parseTriadMentions', () => {
  it('normalizes known agents case-insensitively and keeps first-mention order', () => {
    expect(
      mentionValue(parseTriadMentions('请@Claude，以及 @Codex 与 @claude 一起看', knownAgents))
    ).toEqual(['Claude', 'Codex'])
    expect(
      mentionValue(parseTriadMentions('@codex and @ANTIGRAVITY and @Codex', knownAgents))
    ).toEqual(['Codex', 'antigravity'])
    expect(mentionValue(parseTriadMentions('(@claude)', knownAgents))).toEqual(['Claude'])
  })

  it('skips emails, unknown agents and plain text', () => {
    expect(
      mentionValue(parseTriadMentions('mail foo@claude.com about @codex', knownAgents))
    ).toEqual(['Codex'])
    expect(mentionValue(parseTriadMentions('@unknown and @claude', knownAgents))).toEqual([
      'Claude'
    ])
    expect(mentionValue(parseTriadMentions('no mentions here', knownAgents))).toEqual([])
    expect(mentionValue(parseTriadMentions('', knownAgents))).toEqual([])
  })

  it('rejects more than six distinct mentioned agents', () => {
    expect(
      mentionValue(
        parseTriadMentions('@claude @codex @antigravity @gemini @opencode @cursor', knownAgents)
      )
    ).toHaveLength(6)

    const seven = '@claude @codex @antigravity @gemini @opencode @cursor @copilot'
    expect(mentionFailureCode(parseTriadMentions(seven, knownAgents))).toBe('too_many_mentions')

    const repeated = '@claude '.repeat(20)
    expect(mentionValue(parseTriadMentions(repeated, knownAgents))).toEqual(['Claude'])
  })
})

describe('extractUnknownTriadMentions', () => {
  it('matches known agents case-insensitively and ignores emails and repeated tokens', () => {
    expect(
      extractUnknownTriadMentions('@Claude hi @Ghost @ghost @ALIEN mail foo@Codex.com', knownAgents)
    ).toEqual(['Ghost', 'ALIEN'])
    expect(extractUnknownTriadMentions('foo@ghost.com @codex', knownAgents)).toEqual([])
  })

  it('preserves first-seen order for unknown mentions', () => {
    expect(extractUnknownTriadMentions('@zeta @Alpha @ZETA @alpha @beta', [])).toEqual([
      'zeta',
      'Alpha',
      'beta'
    ])
  })
})

describe('appendMentionToDraft', () => {
  it('appends without a leading space for empty or whitespace drafts', () => {
    expect(appendMentionToDraft('', 'claude')).toBe('@claude ')
    expect(appendMentionToDraft('  \n\t', 'claude')).toBe('@claude ')
  })

  it('separates from existing content and returns the draft for an empty agent', () => {
    expect(appendMentionToDraft('hello', 'claude')).toBe('hello @claude ')
    expect(appendMentionToDraft('hello  \n', 'claude')).toBe('hello @claude ')
    expect(appendMentionToDraft('hello', '')).toBe('hello')
    expect(appendMentionToDraft('hello', '   ')).toBe('hello')
  })
})

describe('buildParallelMentionDispatches', () => {
  it('builds deterministic parallel dispatches with idempotent operation ids', () => {
    const params = {
      threadId: ' thread-1 ',
      messageId: ' message-9 ',
      mentions: ['claude', 'codex', 'Claude', 'claude', '  ', 'antigravity']
    }
    const first = buildParallelMentionDispatches(params)
    const second = buildParallelMentionDispatches(params)
    expect(first.ok).toBe(true)
    expect(second.ok).toBe(true)
    if (!first.ok) {
      throw new Error(first.message)
    }
    expect(first.value).toEqual([
      {
        operationId: 'thread-1:message-9:claude',
        targetAgent: 'claude',
        mode: 'parallel',
        status: 'queued'
      },
      {
        operationId: 'thread-1:message-9:codex',
        targetAgent: 'codex',
        mode: 'parallel',
        status: 'queued'
      },
      {
        operationId: 'thread-1:message-9:antigravity',
        targetAgent: 'antigravity',
        mode: 'parallel',
        status: 'queued'
      }
    ])
    expect(second).toEqual(first)
  })

  it('rejects missing thread or message ids', () => {
    const missingThread = buildParallelMentionDispatches({
      threadId: '  ',
      messageId: 'message-9',
      mentions: ['claude']
    })
    expect(missingThread.ok ? 'ok' : missingThread.code).toBe('missing_thread_id')

    const missingMessage = buildParallelMentionDispatches({
      threadId: 'thread-1',
      messageId: '',
      mentions: ['claude']
    })
    expect(missingMessage.ok ? 'ok' : missingMessage.code).toBe('missing_message_id')
  })
})

describe('shouldSuggestThreadArchive', () => {
  it('suggests archiving only after the soft limit is exceeded', () => {
    expect(shouldSuggestThreadArchive(50)).toEqual({
      shouldSuggestArchive: false,
      count: 50,
      softLimit: 50
    })
    expect(shouldSuggestThreadArchive(51)).toEqual({
      shouldSuggestArchive: true,
      count: 51,
      softLimit: 50
    })
    expect(shouldSuggestThreadArchive(0)).toEqual({
      shouldSuggestArchive: false,
      count: 0,
      softLimit: 50
    })
  })
})

describe('validateTriadDeleteThreadInput', () => {
  const existingThread: TriadDiscussionThread = {
    version: 1,
    id: 'thread-1',
    projectId: 'project-1',
    title: 'Retry semantics',
    archived: false,
    createdAt: 100,
    updatedAt: 200
  }

  it('requires security dialog confirmation before inspecting the thread', () => {
    const result = validateTriadDeleteThreadInput(
      { threadId: 'thread-1', projectId: 'project-1', confirmedBySecurityDialog: false },
      existingThread
    )
    expect(result.ok ? 'ok' : result.code).toBe('security_confirmation_required')

    const confirmedMissing = validateTriadDeleteThreadInput(
      { threadId: 'missing', projectId: 'project-1', confirmedBySecurityDialog: true },
      null
    )
    expect(confirmedMissing.ok ? 'ok' : confirmedMissing.code).toBe('thread_not_found')
  })

  it('rejects unknown threads and cross-project deletion', () => {
    const unknown = validateTriadDeleteThreadInput(
      { threadId: 'thread-2', projectId: 'project-1', confirmedBySecurityDialog: true },
      existingThread
    )
    expect(unknown.ok ? 'ok' : unknown.code).toBe('thread_not_found')

    const mismatch = validateTriadDeleteThreadInput(
      { threadId: 'thread-1', projectId: 'project-2', confirmedBySecurityDialog: true },
      existingThread
    )
    expect(mismatch.ok ? 'ok' : mismatch.code).toBe('thread_project_mismatch')

    const missingProject = validateTriadDeleteThreadInput(
      { threadId: 'thread-1', projectId: '   ', confirmedBySecurityDialog: true },
      existingThread
    )
    expect(missingProject.ok ? 'ok' : missingProject.code).toBe('missing_project_id')

    const missingThread = validateTriadDeleteThreadInput(
      { threadId: '   ', projectId: 'project-1', confirmedBySecurityDialog: true },
      existingThread
    )
    expect(missingThread.ok ? 'ok' : missingThread.code).toBe('missing_thread_id')
  })

  it('returns trimmed identifiers for a confirmed matching thread', () => {
    const result = validateTriadDeleteThreadInput(
      { threadId: ' thread-1 ', projectId: ' project-1 ', confirmedBySecurityDialog: true },
      existingThread
    )
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.value).toEqual({ threadId: 'thread-1', projectId: 'project-1' })
    }
  })
})
