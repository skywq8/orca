import { randomUUID } from 'node:crypto'
import { appendFile, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  TRIAD_THREADS_SCHEMA_VERSION,
  shouldSuggestThreadArchive,
  validateTriadDeleteThreadInput,
  type TriadDeleteThreadInput,
  type TriadDiscussionThread,
  type TriadThreadArchiveHint,
  type TriadThreadMessage
} from '../../shared/triad-studio/triad-mention-contract'
import type { TriadGuardResult } from '../../shared/triad-studio/triad-types'

export type TriadThreadListResult = {
  ok: boolean
  threads: TriadDiscussionThread[]
  archiveHint: TriadThreadArchiveHint
  warning?: string
}

export type TriadCreateThreadInput = {
  id: string
  projectId: string
  title: string
  now: number
}

export type TriadThreadStore = {
  listThreads: (projectId: string) => Promise<TriadThreadListResult>
  createThread: (input: TriadCreateThreadInput) => Promise<TriadGuardResult<TriadDiscussionThread>>
  appendMessage: (message: TriadThreadMessage) => Promise<TriadGuardResult<TriadThreadMessage>>
  readMessages: (threadId: string) => Promise<TriadGuardResult<TriadThreadMessage[]>>
  deleteThread: (input: TriadDeleteThreadInput) => Promise<TriadGuardResult<{ threadId: string }>>
}

const SAFE_IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

export function isSafeTriadIdentifier(value: string): boolean {
  const trimmed = value.trim()
  return (
    trimmed.length > 0 &&
    trimmed === value &&
    SAFE_IDENTIFIER_PATTERN.test(trimmed) &&
    !trimmed.includes('..')
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isErrorWithCode(error: unknown, code: string): boolean {
  return isRecord(error) && error.code === code
}

function fail(code: string, message: string): { ok: false; code: string; message: string } {
  return { ok: false, code, message }
}

function isDiscussionThread(value: unknown): value is TriadDiscussionThread {
  if (!isRecord(value)) {
    return false
  }
  const { version, id, projectId, title, archived, createdAt, updatedAt } = value
  return (
    version === TRIAD_THREADS_SCHEMA_VERSION &&
    typeof id === 'string' &&
    typeof projectId === 'string' &&
    typeof title === 'string' &&
    typeof archived === 'boolean' &&
    typeof createdAt === 'number' &&
    typeof updatedAt === 'number'
  )
}

function isThreadMessage(value: unknown): value is TriadThreadMessage {
  if (!isRecord(value)) {
    return false
  }
  const { id, threadId, role, author, content, mentions, dispatches, createdAt } = value
  return (
    typeof id === 'string' &&
    typeof threadId === 'string' &&
    (role === 'user' || role === 'agent' || role === 'system') &&
    typeof author === 'string' &&
    typeof content === 'string' &&
    Array.isArray(mentions) &&
    mentions.every((item) => typeof item === 'string') &&
    Array.isArray(dispatches) &&
    typeof createdAt === 'number'
  )
}

async function unlinkIfPresent(path: string): Promise<void> {
  try {
    await unlink(path)
  } catch (error) {
    if (!isErrorWithCode(error, 'ENOENT')) {
      throw error
    }
  }
}

function parseThreadIndex(raw: string): TriadDiscussionThread[] | null {
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch {
    return null
  }
  if (!isRecord(data) || data.version !== TRIAD_THREADS_SCHEMA_VERSION) {
    return null
  }
  if (!Array.isArray(data.threads)) {
    return null
  }
  const threads: TriadDiscussionThread[] = []
  for (const item of data.threads) {
    if (!isDiscussionThread(item)) {
      return null
    }
    threads.push(item)
  }
  return threads
}

export function createTriadThreadStore(baseDir: string): TriadThreadStore {
  const indexPath = join(baseDir, 'index.json')
  let writeQueue: Promise<void> = Promise.resolve()

  const messagesPath = (threadId: string): string => join(baseDir, `${threadId}.jsonl`)

  const readIndex = async (): Promise<{ ok: boolean; threads: TriadDiscussionThread[] }> => {
    try {
      const raw = await readFile(indexPath, 'utf8')
      const threads = parseThreadIndex(raw)
      return threads === null ? { ok: false, threads: [] } : { ok: true, threads }
    } catch (error) {
      if (isErrorWithCode(error, 'ENOENT')) {
        return { ok: true, threads: [] }
      }
      return { ok: false, threads: [] }
    }
  }

  const writeIndex = async (threads: TriadDiscussionThread[]): Promise<void> => {
    await mkdir(baseDir, { recursive: true })
    const tempPath = `${indexPath}.${process.pid}.${randomUUID()}.tmp`
    let renamed = false
    try {
      await writeFile(
        tempPath,
        JSON.stringify({ version: TRIAD_THREADS_SCHEMA_VERSION, threads }, null, 2),
        'utf8'
      )
      await rename(tempPath, indexPath)
      renamed = true
    } finally {
      if (!renamed) {
        await unlinkIfPresent(tempPath)
      }
    }
  }

  const enqueue = <T>(task: () => Promise<T>): Promise<T> => {
    const next = writeQueue.then(task)
    writeQueue = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  const listThreads = async (projectId: string): Promise<TriadThreadListResult> => {
    const index = await readIndex()
    const threads = index.threads.filter((thread) => thread.projectId === projectId)
    return {
      ok: index.ok,
      threads,
      archiveHint: shouldSuggestThreadArchive(threads.length),
      ...(index.ok ? {} : { warning: 'The thread index is unreadable.' })
    }
  }

  const createThread = (
    input: TriadCreateThreadInput
  ): Promise<TriadGuardResult<TriadDiscussionThread>> =>
    enqueue(async () => {
      const id = input.id.trim()
      const projectId = input.projectId.trim()
      if (!isSafeTriadIdentifier(id)) {
        return fail('invalid_thread_id', 'Thread id must be a safe identifier.')
      }
      if (!isSafeTriadIdentifier(projectId)) {
        return fail('invalid_project_id', 'Project id must be a safe identifier.')
      }
      const title = input.title.trim()
      if (title.length === 0) {
        return { ok: false, code: 'missing_thread_title', message: 'Thread title is required.' }
      }
      const index = await readIndex()
      if (!index.ok) {
        return fail('thread_index_corrupt', 'The thread index is unreadable.')
      }
      if (index.threads.some((thread) => thread.id === id)) {
        return fail('thread_already_exists', `Discussion thread already exists: ${id}`)
      }
      const thread: TriadDiscussionThread = {
        version: TRIAD_THREADS_SCHEMA_VERSION,
        id,
        projectId,
        title,
        archived: false,
        createdAt: input.now,
        updatedAt: input.now
      }
      await writeIndex([...index.threads, thread])
      return { ok: true, value: thread }
    })

  const appendMessage = (
    message: TriadThreadMessage
  ): Promise<TriadGuardResult<TriadThreadMessage>> =>
    enqueue(async () => {
      if (!isSafeTriadIdentifier(message.id)) {
        return fail('invalid_message_id', 'Message id must be a safe identifier.')
      }
      if (!isSafeTriadIdentifier(message.threadId)) {
        return fail('invalid_thread_id', 'Thread id must be a safe identifier.')
      }
      const index = await readIndex()
      if (!index.ok) {
        return fail('thread_index_corrupt', 'The thread index is unreadable.')
      }
      if (!index.threads.some((thread) => thread.id === message.threadId)) {
        return fail('thread_not_found', `Discussion thread not found: ${message.threadId}`)
      }
      await mkdir(baseDir, { recursive: true })
      await appendFile(messagesPath(message.threadId), `${JSON.stringify(message)}\n`, 'utf8')
      const threads = index.threads.map((thread) =>
        thread.id === message.threadId ? { ...thread, updatedAt: message.createdAt } : thread
      )
      await writeIndex(threads)
      return { ok: true, value: message }
    })

  const readMessages = async (
    threadId: string
  ): Promise<TriadGuardResult<TriadThreadMessage[]>> => {
    if (!isSafeTriadIdentifier(threadId)) {
      return fail('invalid_thread_id', 'Thread id must be a safe identifier.')
    }
    let raw: string
    try {
      raw = await readFile(messagesPath(threadId), 'utf8')
    } catch (error) {
      if (isErrorWithCode(error, 'ENOENT')) {
        return { ok: true, value: [] }
      }
      return { ok: false, code: 'thread_read_failed', message: 'Failed to read thread messages.' }
    }
    const messages: TriadThreadMessage[] = []
    for (const line of raw.split('\n')) {
      const trimmed = line.trim()
      if (trimmed.length === 0) {
        continue
      }
      let parsed: unknown
      try {
        parsed = JSON.parse(trimmed)
      } catch {
        return fail('thread_message_corrupt', 'A thread message line is not valid JSON.')
      }
      if (!isThreadMessage(parsed)) {
        return fail('thread_message_corrupt', 'A thread message line has an invalid shape.')
      }
      if (parsed.threadId !== threadId) {
        return fail('thread_message_corrupt', 'A thread message belongs to another thread.')
      }
      messages.push(parsed)
    }
    return { ok: true, value: messages }
  }

  const deleteThread = (
    input: TriadDeleteThreadInput
  ): Promise<TriadGuardResult<{ threadId: string }>> =>
    enqueue(async () => {
      const index = await readIndex()
      if (!index.ok) {
        return fail('thread_index_corrupt', 'The thread index is unreadable.')
      }
      const threadId = input.threadId.trim()
      const existing = isSafeTriadIdentifier(threadId)
        ? (index.threads.find((thread) => thread.id === threadId) ?? null)
        : null
      const checked = validateTriadDeleteThreadInput(input, existing)
      if (!checked.ok) {
        return checked
      }
      await writeIndex(index.threads.filter((thread) => thread.id !== checked.value.threadId))
      await unlinkIfPresent(messagesPath(checked.value.threadId))
      return { ok: true, value: { threadId: checked.value.threadId } }
    })

  return { listThreads, createThread, appendMessage, readMessages, deleteThread }
}
