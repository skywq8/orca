import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { TriadDagRunListResult } from '../../shared/triad-studio/triad-dag-run-channels'
import {
  normalizeTriadDagRunRecord,
  TRIAD_DAG_RUN_HISTORY_MAX_RECORDS,
  upsertTriadDagRunHistory,
  type DagRunGuardResult,
  type TriadDagRunRecord
} from '../../shared/triad-studio/triad-dag-run-history'

export type TriadDagRunStore = {
  loadRuns: (projectId?: string) => Promise<TriadDagRunListResult>
  saveRun: (raw: unknown) => Promise<DagRunGuardResult<TriadDagRunRecord>>
  deleteRun: (runId: string) => Promise<DagRunGuardResult<TriadDagRunRecord[]>>
}

function isErrorWithCode(error: unknown, code: string): boolean {
  return error !== null && typeof error === 'object' && 'code' in error && error.code === code
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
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

function failedLoad(warning: string): TriadDagRunListResult {
  return { ok: false, runs: [], warnings: [warning] }
}

function unreadable(warnings: string[]): DagRunGuardResult<never> {
  return { ok: false, code: 'dag_run_store_unreadable', message: warnings.join('; ') }
}

function parseRuns(raw: string): TriadDagRunListResult {
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch (error) {
    return failedLoad(`failed to parse DAG run history: ${errorMessage(error)}`)
  }
  if (!Array.isArray(data)) {
    return failedLoad('DAG run history file must contain a JSON array.')
  }
  let runs: TriadDagRunRecord[] = []
  const warnings: string[] = []
  for (const rawRun of data) {
    const normalized = normalizeTriadDagRunRecord(rawRun)
    if (!normalized.ok) {
      warnings.push(`${normalized.code}: ${normalized.message}`)
      continue
    }
    runs = upsertTriadDagRunHistory(runs, normalized.value, TRIAD_DAG_RUN_HISTORY_MAX_RECORDS)
  }
  return { ok: true, runs, warnings }
}

export function createTriadDagRunStore(filePath: string): TriadDagRunStore {
  let writeQueue: Promise<void> = Promise.resolve()

  const writeRuns = async (runs: TriadDagRunRecord[]): Promise<void> => {
    await mkdir(dirname(filePath), { recursive: true })
    const tempPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`
    let renamed = false
    try {
      await writeFile(tempPath, JSON.stringify(runs, null, 2), 'utf8')
      await rename(tempPath, filePath)
      renamed = true
    } finally {
      if (!renamed) {
        await unlinkIfPresent(tempPath)
      }
    }
  }

  const loadRuns = async (projectId?: string): Promise<TriadDagRunListResult> => {
    let raw: string
    try {
      raw = await readFile(filePath, 'utf8')
    } catch (error) {
      if (isErrorWithCode(error, 'ENOENT')) {
        return { ok: true, runs: [], warnings: [] }
      }
      return failedLoad(`failed to read DAG run history: ${errorMessage(error)}`)
    }
    const parsed = parseRuns(raw)
    if (!parsed.ok) {
      return parsed
    }
    const project = projectId?.trim() ?? ''
    if (project.length === 0) {
      return parsed
    }
    return { ...parsed, runs: parsed.runs.filter((run) => run.projectId === project) }
  }

  const enqueue = <T>(operation: () => Promise<T>): Promise<T> => {
    const task = writeQueue.then(operation)
    writeQueue = task.then(
      () => undefined,
      () => undefined
    )
    return task
  }

  const saveRun = (raw: unknown): Promise<DagRunGuardResult<TriadDagRunRecord>> =>
    enqueue(async () => {
      const normalized = normalizeTriadDagRunRecord(raw)
      if (!normalized.ok) {
        return normalized
      }
      const loaded = await loadRuns()
      if (!loaded.ok) {
        return unreadable(loaded.warnings)
      }
      const next = upsertTriadDagRunHistory(loaded.runs, normalized.value)
      try {
        await writeRuns(next)
      } catch (error) {
        return { ok: false, code: 'dag_run_store_write_failed', message: errorMessage(error) }
      }
      return normalized
    })

  const deleteRun = (runId: string): Promise<DagRunGuardResult<TriadDagRunRecord[]>> =>
    enqueue(async () => {
      const trimmedId = typeof runId === 'string' ? runId.trim() : ''
      if (trimmedId.length === 0) {
        return {
          ok: false,
          code: 'dag_run_invalid_run_id',
          message: 'DAG run id must not be empty.'
        }
      }
      const loaded = await loadRuns()
      if (!loaded.ok) {
        return unreadable(loaded.warnings)
      }
      const next = loaded.runs.filter((run) => run.runId !== trimmedId)
      if (next.length === loaded.runs.length) {
        return { ok: true, value: loaded.runs }
      }
      try {
        await writeRuns(next)
      } catch (error) {
        return { ok: false, code: 'dag_run_store_write_failed', message: errorMessage(error) }
      }
      return { ok: true, value: next }
    })

  return { loadRuns, saveRun, deleteRun }
}
