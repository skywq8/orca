import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { hasErrorCode } from '../../shared/errors/errno-code'
import { errorMessage } from '../../shared/errors/error-message'
import {
  validateTriadGroupRecord,
  type TriadGroupRecord
} from '../../shared/triad-studio/triad-group-contract'
import type { TriadGroupsListResult } from '../../shared/triad-studio/triad-group-preload-types'
import type { TriadGuardResult } from '../../shared/triad-studio/triad-types'

export type TriadGroupStore = {
  loadGroups: (projectId?: string) => Promise<TriadGroupsListResult>
  getGroup: (groupId: string) => Promise<TriadGroupRecord | null>
  saveGroup: (raw: unknown) => Promise<TriadGuardResult<TriadGroupRecord>>
  deleteGroup: (groupId: string) => Promise<TriadGuardResult<TriadGroupRecord[]>>
}

const MAX_GROUPS = 200

async function unlinkIfPresent(path: string): Promise<void> {
  try {
    await unlink(path)
  } catch (error) {
    if (!hasErrorCode(error, 'ENOENT')) {
      throw error
    }
  }
}

function upsertGroup(
  groups: readonly TriadGroupRecord[],
  record: TriadGroupRecord
): TriadGroupRecord[] {
  const rest = groups.filter((item) => item.id !== record.id)
  return [record, ...rest].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, MAX_GROUPS)
}

function parseGroups(raw: string): TriadGroupsListResult {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    return { ok: false, groups: [], warnings: [`failed to parse groups: ${errorMessage(error)}`] }
  }
  if (!Array.isArray(parsed)) {
    return { ok: false, groups: [], warnings: ['Triad groups file must contain a JSON array.'] }
  }
  let groups: TriadGroupRecord[] = []
  const warnings: string[] = []
  for (const item of parsed) {
    const checked = validateTriadGroupRecord(item)
    if (!checked.ok) {
      warnings.push(`${checked.code}: ${checked.message}`)
      continue
    }
    groups = upsertGroup(groups, checked.value)
  }
  return { ok: true, groups, warnings }
}

export function createTriadGroupStore(filePath: string): TriadGroupStore {
  let writeQueue: Promise<void> = Promise.resolve()

  const writeAll = async (groups: readonly TriadGroupRecord[]): Promise<void> => {
    await mkdir(dirname(filePath), { recursive: true })
    const tmp = `${filePath}.${process.pid}.${randomUUID()}.tmp`
    let renamed = false
    try {
      await writeFile(tmp, JSON.stringify(groups, null, 2), 'utf8')
      await rename(tmp, filePath)
      renamed = true
    } finally {
      if (!renamed) {
        await unlinkIfPresent(tmp)
      }
    }
  }

  const loadGroups = async (projectId?: string): Promise<TriadGroupsListResult> => {
    let raw: string
    try {
      raw = await readFile(filePath, 'utf8')
    } catch (error) {
      if (hasErrorCode(error, 'ENOENT')) {
        return { ok: true, groups: [], warnings: [] }
      }
      return { ok: false, groups: [], warnings: [`failed to read groups: ${errorMessage(error)}`] }
    }
    const parsed = parseGroups(raw)
    if (!parsed.ok) {
      return parsed
    }
    const project = projectId?.trim() ?? ''
    if (project.length === 0) {
      return parsed
    }
    return { ...parsed, groups: parsed.groups.filter((item) => item.projectId === project) }
  }

  const enqueue = <T>(op: () => Promise<T>): Promise<T> => {
    const task = writeQueue.then(op)
    writeQueue = task.then(
      () => undefined,
      () => undefined
    )
    return task
  }

  const getGroup = async (groupId: string): Promise<TriadGroupRecord | null> => {
    const id = groupId.trim()
    if (id.length === 0) {
      return null
    }
    const loaded = await loadGroups()
    return loaded.ok ? (loaded.groups.find((item) => item.id === id) ?? null) : null
  }

  const saveGroup = (raw: unknown): Promise<TriadGuardResult<TriadGroupRecord>> =>
    enqueue(async () => {
      const checked = validateTriadGroupRecord(raw)
      if (!checked.ok) {
        return checked
      }
      const loaded = await loadGroups()
      if (!loaded.ok) {
        return { ok: false, code: 'group_store_unreadable', message: loaded.warnings.join('; ') }
      }
      await writeAll(upsertGroup(loaded.groups, checked.value))
      return { ok: true, value: checked.value }
    })

  const deleteGroup = (groupId: string): Promise<TriadGuardResult<TriadGroupRecord[]>> =>
    enqueue(async () => {
      const id = groupId.trim()
      if (id.length === 0) {
        return { ok: false, code: 'group_invalid_id', message: 'Group id is required.' }
      }
      const loaded = await loadGroups()
      if (!loaded.ok) {
        return { ok: false, code: 'group_store_unreadable', message: loaded.warnings.join('; ') }
      }
      const next = loaded.groups.filter((item) => item.id !== id)
      await writeAll(next)
      return { ok: true, value: next }
    })

  return { loadGroups, getGroup, saveGroup, deleteGroup }
}

const SHARED_GROUP_STORES = new Map<string, TriadGroupStore>()

export function getSharedTriadGroupStore(filePath: string): TriadGroupStore {
  const key = resolve(filePath)
  const existing = SHARED_GROUP_STORES.get(key)
  if (existing) {
    return existing
  }
  const created = createTriadGroupStore(key)
  SHARED_GROUP_STORES.set(key, created)
  return created
}
