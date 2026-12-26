import { randomUUID } from 'node:crypto'
import { hasErrorCode as isErrorWithCode } from '../../shared/errors/errno-code'
import { errorMessage } from '../../shared/errors/error-message'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import {
  applyTriadPlaybookMetaDelete,
  applyTriadPlaybookMetaSave,
  type TriadPlaybookMetaListResult,
  type TriadPlaybookMetaMap
} from '../../shared/triad-studio/triad-playbook-channels'
import {
  normalizeTriadPlaybookMeta,
  type PlaybookGuardResult
} from '../../shared/triad-studio/triad-playbook-meta'
import { hasSubstantiveTriadPlaybookMeta } from '../../shared/triad-studio/triad-project-binding'

type MetaGuard = PlaybookGuardResult<TriadPlaybookMetaMap>

export type TriadPlaybookMetaStore = {
  loadMeta: () => Promise<TriadPlaybookMetaListResult>
  saveMeta: (templateId: string, meta: unknown) => Promise<MetaGuard>
  deleteMeta: (templateId: string) => Promise<MetaGuard>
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

function failedLoad(warning: string): TriadPlaybookMetaListResult {
  return { ok: false, meta: {}, warnings: [warning] }
}

function unreadable(warnings: string[]): PlaybookGuardResult<never> {
  return { ok: false, code: 'playbook_store_unreadable', message: warnings.join('; ') }
}

function parseMeta(raw: string): TriadPlaybookMetaListResult {
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch (error) {
    return failedLoad(`failed to parse playbook meta: ${errorMessage(error)}`)
  }
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    return failedLoad('Playbook meta file must contain a JSON object.')
  }
  const meta: TriadPlaybookMetaMap = {}
  const warnings: string[] = []
  let defaultSeen = false
  const seenBoundProjects = new Set<string>()
  for (const [rawId, rawMeta] of Object.entries(data)) {
    const id = rawId.trim()
    if (id.length === 0) {
      warnings.push('Playbook meta entry has an empty template id.')
      continue
    }
    const normalized = normalizeTriadPlaybookMeta(rawMeta)
    if (!normalized.ok) {
      warnings.push(`${normalized.code}: ${normalized.message}`)
      continue
    }
    const value = normalized.value
    if (value === undefined) {
      continue
    }
    if (value.isDefault === true) {
      if (defaultSeen) {
        delete value.isDefault
        warnings.push(`Multiple default playbooks found; removed default flag from ${id}.`)
      } else {
        defaultSeen = true
      }
    }
    if (value.boundProjectIds !== undefined) {
      const kept = value.boundProjectIds.filter((projectId) => {
        if (!seenBoundProjects.has(projectId)) {
          seenBoundProjects.add(projectId)
          return true
        }
        warnings.push(`Duplicate bound project ${projectId} found; removed from ${id}.`)
        return false
      })
      if (kept.length > 0) {
        value.boundProjectIds = kept
      } else {
        delete value.boundProjectIds
      }
    }
    if (hasSubstantiveTriadPlaybookMeta(value)) {
      meta[id] = value
    }
  }
  return { ok: true, meta, warnings }
}

export function createTriadPlaybookMetaStore(filePath: string): TriadPlaybookMetaStore {
  let writeQueue: Promise<void> = Promise.resolve()

  const writeMeta = async (meta: TriadPlaybookMetaMap): Promise<void> => {
    await mkdir(dirname(filePath), { recursive: true })
    const tempPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`
    let renamed = false
    try {
      await writeFile(tempPath, JSON.stringify(meta, null, 2), 'utf8')
      await rename(tempPath, filePath)
      renamed = true
    } finally {
      if (!renamed) {
        await unlinkIfPresent(tempPath)
      }
    }
  }

  const loadMeta = async (): Promise<TriadPlaybookMetaListResult> => {
    let raw: string
    try {
      raw = await readFile(filePath, 'utf8')
    } catch (error) {
      if (isErrorWithCode(error, 'ENOENT')) {
        return { ok: true, meta: {}, warnings: [] }
      }
      return failedLoad(`failed to read playbook meta: ${errorMessage(error)}`)
    }
    return parseMeta(raw)
  }

  const enqueue = <T>(operation: () => Promise<T>): Promise<T> => {
    const task = writeQueue.then(operation)
    writeQueue = task.then(
      () => undefined,
      () => undefined
    )
    return task
  }

  const saveMeta = (templateId: string, meta: unknown): Promise<MetaGuard> =>
    enqueue(async () => {
      const loaded = await loadMeta()
      if (!loaded.ok) {
        return unreadable(loaded.warnings)
      }
      const applied = applyTriadPlaybookMetaSave(loaded.meta, templateId, meta)
      if (!applied.ok) {
        return applied
      }
      try {
        await writeMeta(applied.value)
      } catch (error) {
        return { ok: false, code: 'playbook_store_write_failed', message: errorMessage(error) }
      }
      return applied
    })

  const deleteMeta = (templateId: string): Promise<MetaGuard> =>
    enqueue(async () => {
      const loaded = await loadMeta()
      if (!loaded.ok) {
        return unreadable(loaded.warnings)
      }
      const applied = applyTriadPlaybookMetaDelete(loaded.meta, templateId)
      if (!applied.ok) {
        return applied
      }
      if (Object.keys(applied.value).length === Object.keys(loaded.meta).length) {
        return applied
      }
      try {
        await writeMeta(applied.value)
      } catch (error) {
        return { ok: false, code: 'playbook_store_write_failed', message: errorMessage(error) }
      }
      return applied
    })

  return { loadMeta, saveMeta, deleteMeta }
}
