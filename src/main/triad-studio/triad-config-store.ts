import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import {
  createDefaultTriadConfig,
  parseTriadPersistedConfig,
  serializeTriadPersistedConfig,
  type TriadParsedConfigResult
} from '../../shared/triad-studio/triad-config-codec'
import type { TriadPersistedConfig } from '../../shared/triad-studio/triad-types'

export type TriadConfigStore = {
  load: () => Promise<TriadParsedConfigResult>
  save: (config: TriadPersistedConfig) => Promise<TriadPersistedConfig>
}

function isErrorWithCode(error: unknown, code: string): boolean {
  return error !== null && typeof error === 'object' && 'code' in error && error.code === code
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

export function createTriadConfigStore(filePath: string): TriadConfigStore {
  let writeQueue: Promise<void> = Promise.resolve()

  const load = async (): Promise<TriadParsedConfigResult> => {
    let raw: string
    try {
      raw = await readFile(filePath, 'utf8')
    } catch (error) {
      if (isErrorWithCode(error, 'ENOENT')) {
        return {
          ok: true,
          config: createDefaultTriadConfig(),
          warnings: []
        }
      }
      const message = error instanceof Error ? error.message : String(error)
      return {
        ok: false,
        config: createDefaultTriadConfig(),
        warnings: [`failed to read config: ${message}`]
      }
    }
    return parseTriadPersistedConfig(raw)
  }

  const save = async (config: TriadPersistedConfig): Promise<TriadPersistedConfig> => {
    const serialized = serializeTriadPersistedConfig(config)
    const parsed = parseTriadPersistedConfig(serialized)
    const task = writeQueue.then(async () => {
      await mkdir(dirname(filePath), { recursive: true })
      const tempPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`
      let renamed = false
      try {
        await writeFile(tempPath, serialized, 'utf8')
        await rename(tempPath, filePath)
        renamed = true
      } finally {
        if (!renamed) {
          await unlinkIfPresent(tempPath)
        }
      }
    })
    // Keep queue alive after a rejected write so later saves can proceed.
    writeQueue = task.catch(() => {})
    await task
    return parsed.config
  }

  return { load, save }
}
