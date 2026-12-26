import { normalizeTriadPlaybookMeta } from './triad-playbook-meta'
import type { PlaybookGuardResult, TriadPlaybookMeta } from './triad-playbook-meta'
import { hasSubstantiveTriadPlaybookMeta } from './triad-project-binding'

export const TRIAD_PLAYBOOK_META_IPC_CHANNELS = {
  listPlaybookMeta: 'triad:listPlaybookMeta',
  savePlaybookMeta: 'triad:savePlaybookMeta',
  deletePlaybookMeta: 'triad:deletePlaybookMeta'
} as const

export type TriadPlaybookMetaIpcHandleChannel =
  (typeof TRIAD_PLAYBOOK_META_IPC_CHANNELS)[keyof typeof TRIAD_PLAYBOOK_META_IPC_CHANNELS]

export const TRIAD_PLAYBOOK_META_IPC_HANDLE_CHANNELS: readonly TriadPlaybookMetaIpcHandleChannel[] =
  Object.values(TRIAD_PLAYBOOK_META_IPC_CHANNELS)

const TRIAD_PLAYBOOK_META_IPC_CHANNEL_SET: ReadonlySet<string> = new Set(
  TRIAD_PLAYBOOK_META_IPC_HANDLE_CHANNELS
)

export function isTriadPlaybookMetaIpcChannel(
  channel: string
): channel is TriadPlaybookMetaIpcHandleChannel {
  return TRIAD_PLAYBOOK_META_IPC_CHANNEL_SET.has(channel)
}

export type TriadPlaybookMetaMap = Record<string, TriadPlaybookMeta>

export type TriadPlaybookMetaListResult = {
  ok: boolean
  meta: TriadPlaybookMetaMap
  warnings: string[]
}

export type TriadSavePlaybookMetaInput = {
  templateId: string
  meta?: TriadPlaybookMeta
}

export type TriadDeletePlaybookMetaInput = {
  templateId: string
}

export type TriadPlaybookMetaPreloadApi = {
  listPlaybookMeta: () => Promise<TriadPlaybookMetaListResult>
  savePlaybookMeta: (
    input: TriadSavePlaybookMetaInput
  ) => Promise<PlaybookGuardResult<TriadPlaybookMetaMap>>
  deletePlaybookMeta: (
    input: TriadDeletePlaybookMetaInput
  ) => Promise<PlaybookGuardResult<TriadPlaybookMetaMap>>
}

function cloneMeta(meta: TriadPlaybookMeta): TriadPlaybookMeta {
  return {
    ...meta,
    ...(meta.tags !== undefined ? { tags: [...meta.tags] } : {}),
    ...(meta.boundProjectIds !== undefined ? { boundProjectIds: [...meta.boundProjectIds] } : {})
  }
}

function invalidTemplateId<T>(): PlaybookGuardResult<T> {
  return {
    ok: false,
    code: 'playbook_invalid_template_id',
    message: 'Playbook template id is required.'
  }
}

export function applyTriadPlaybookMetaSave(
  map: TriadPlaybookMetaMap,
  templateId: string,
  meta: unknown
): PlaybookGuardResult<TriadPlaybookMetaMap> {
  const id = templateId.trim()
  if (id.length === 0) {
    return invalidTemplateId()
  }
  const normalized = normalizeTriadPlaybookMeta(meta)
  if (!normalized.ok) {
    return normalized
  }
  const nextMeta = normalized.value
  const claimed = new Set(nextMeta?.boundProjectIds ?? [])
  const next: TriadPlaybookMetaMap = {}
  for (const [key, value] of Object.entries(map)) {
    if (key === id) {
      continue
    }
    const copy = cloneMeta(value)
    if (nextMeta?.isDefault === true && copy.isDefault === true) {
      delete copy.isDefault
    }
    if (copy.boundProjectIds !== undefined && claimed.size > 0) {
      const remaining = copy.boundProjectIds.filter((project) => !claimed.has(project))
      if (remaining.length > 0) {
        copy.boundProjectIds = remaining
      } else {
        delete copy.boundProjectIds
      }
    }
    if (hasSubstantiveTriadPlaybookMeta(copy)) {
      next[key] = copy
    }
  }
  if (nextMeta !== undefined && hasSubstantiveTriadPlaybookMeta(nextMeta)) {
    next[id] = cloneMeta(nextMeta)
  }
  return { ok: true, value: next }
}

export function applyTriadPlaybookMetaDelete(
  map: TriadPlaybookMetaMap,
  templateId: string
): PlaybookGuardResult<TriadPlaybookMetaMap> {
  const id = templateId.trim()
  if (id.length === 0) {
    return invalidTemplateId()
  }
  const next: TriadPlaybookMetaMap = {}
  for (const [key, value] of Object.entries(map)) {
    if (key !== id && hasSubstantiveTriadPlaybookMeta(value)) {
      next[key] = cloneMeta(value)
    }
  }
  return { ok: true, value: next }
}
