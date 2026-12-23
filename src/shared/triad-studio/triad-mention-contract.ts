import type { TriadDeliveryStatus } from './triad-delivery-outcome'
import type { TriadGuardResult } from './triad-types'

export const TRIAD_THREADS_SCHEMA_VERSION = 1 as const
export const TRIAD_THREADS_PROJECT_SOFT_LIMIT = 50 as const
export const TRIAD_MAX_MENTIONS_PER_MESSAGE = 6 as const
export const TRIAD_MENTION_DISPATCH_MODE = 'parallel' as const

export type TriadThreadMessageRole = 'user' | 'agent' | 'system'

export type TriadThreadTargetDispatch = {
  operationId: string
  targetAgent: string
  mode: typeof TRIAD_MENTION_DISPATCH_MODE
  status: TriadDeliveryStatus
}

export type TriadThreadMessage = {
  id: string
  threadId: string
  role: TriadThreadMessageRole
  author: string
  content: string
  mentions: string[]
  dispatches: TriadThreadTargetDispatch[]
  createdAt: number
}

export type TriadDiscussionThread = {
  version: typeof TRIAD_THREADS_SCHEMA_VERSION
  id: string
  projectId: string
  title: string
  archived: boolean
  createdAt: number
  updatedAt: number
}

export type TriadThreadArchiveHint = {
  shouldSuggestArchive: boolean
  count: number
  softLimit: number
}

export type TriadDeleteThreadInput = {
  threadId: string
  projectId: string
  confirmedBySecurityDialog: boolean
}

const MENTION_PATTERN = /@([A-Za-z0-9][A-Za-z0-9_-]*)/g
const MENTION_LEFT_BLOCKER = /[A-Za-z0-9._%+-]/

function scanMentionTokens(content: string): string[] {
  const tokens: string[] = []
  for (const match of content.matchAll(MENTION_PATTERN)) {
    const token = match[1]
    if (token === undefined) {
      continue
    }
    const atIndex = match.index ?? 0
    if (atIndex > 0) {
      const previous = content[atIndex - 1]
      if (previous !== undefined && MENTION_LEFT_BLOCKER.test(previous)) {
        continue
      }
    }
    tokens.push(token)
  }
  return tokens
}

export function extractUnknownTriadMentions(
  content: string,
  knownAgents: readonly string[]
): string[] {
  const known = new Set(knownAgents.map((agent) => agent.toLowerCase()))
  const seen = new Set<string>()
  const unknown: string[] = []
  for (const token of scanMentionTokens(content)) {
    const key = token.toLowerCase()
    if (known.has(key) || seen.has(key)) {
      continue
    }
    seen.add(key)
    unknown.push(token)
  }
  return unknown
}

export function appendMentionToDraft(draft: string, agent: string): string {
  if (agent.trim().length === 0) {
    return draft
  }
  const trimmed = draft.trimEnd()
  return trimmed.length === 0 ? `@${agent} ` : `${trimmed} @${agent} `
}

export function parseTriadMentions(
  content: string,
  knownAgents: readonly string[]
): TriadGuardResult<string[]> {
  const canonicalByLower = new Map<string, string>()
  for (const knownAgent of knownAgents) {
    const agent = knownAgent.trim()
    if (agent.length === 0) {
      continue
    }
    const key = agent.toLowerCase()
    if (!canonicalByLower.has(key)) {
      canonicalByLower.set(key, agent)
    }
  }
  const matched: string[] = []
  for (const token of scanMentionTokens(content)) {
    const canonical = canonicalByLower.get(token.toLowerCase())
    if (canonical === undefined) {
      continue
    }
    if (!matched.includes(canonical)) {
      matched.push(canonical)
    }
  }
  if (matched.length > TRIAD_MAX_MENTIONS_PER_MESSAGE) {
    return {
      ok: false,
      code: 'too_many_mentions',
      message: `A message may mention at most ${TRIAD_MAX_MENTIONS_PER_MESSAGE} agents.`
    }
  }
  return { ok: true, value: matched }
}

export function buildParallelMentionDispatches(params: {
  threadId: string
  messageId: string
  mentions: readonly string[]
}): TriadGuardResult<TriadThreadTargetDispatch[]> {
  const threadId = params.threadId.trim()
  if (threadId.length === 0) {
    return { ok: false, code: 'missing_thread_id', message: 'Thread id is required.' }
  }
  const messageId = params.messageId.trim()
  if (messageId.length === 0) {
    return { ok: false, code: 'missing_message_id', message: 'Message id is required.' }
  }
  const seen = new Set<string>()
  const dispatches: TriadThreadTargetDispatch[] = []
  for (const rawMention of params.mentions) {
    const targetAgent = rawMention.trim()
    if (targetAgent.length === 0) {
      continue
    }
    const key = targetAgent.toLowerCase()
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    dispatches.push({
      operationId: `${threadId}:${messageId}:${targetAgent}`,
      targetAgent,
      mode: TRIAD_MENTION_DISPATCH_MODE,
      status: 'queued'
    })
  }
  return { ok: true, value: dispatches }
}

export function shouldSuggestThreadArchive(projectThreadCount: number): TriadThreadArchiveHint {
  return {
    shouldSuggestArchive: projectThreadCount > TRIAD_THREADS_PROJECT_SOFT_LIMIT,
    count: projectThreadCount,
    softLimit: TRIAD_THREADS_PROJECT_SOFT_LIMIT
  }
}

export function validateTriadDeleteThreadInput(
  input: TriadDeleteThreadInput,
  existingThread: TriadDiscussionThread | null
): TriadGuardResult<{ threadId: string; projectId: string }> {
  if (input.confirmedBySecurityDialog !== true) {
    return {
      ok: false,
      code: 'security_confirmation_required',
      message: 'Deleting a discussion thread requires security dialog confirmation.'
    }
  }
  const threadId = input.threadId.trim()
  if (threadId.length === 0) {
    return { ok: false, code: 'missing_thread_id', message: 'Thread id is required.' }
  }
  const projectId = input.projectId.trim()
  if (projectId.length === 0) {
    return { ok: false, code: 'missing_project_id', message: 'Project id is required.' }
  }
  if (existingThread === null || existingThread.id !== threadId) {
    return {
      ok: false,
      code: 'thread_not_found',
      message: `Discussion thread not found: ${threadId}`
    }
  }
  if (existingThread.projectId !== projectId) {
    return {
      ok: false,
      code: 'thread_project_mismatch',
      message: 'Discussion thread belongs to a different project.'
    }
  }
  return { ok: true, value: { threadId, projectId } }
}
