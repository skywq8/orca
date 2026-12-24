import { normalizeTriadPlaybookMeta } from './triad-playbook-meta'
import type { PlaybookGuardResult, TriadPlaybookMeta } from './triad-playbook-meta'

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
    ...(meta.tags !== undefined ? { tags: [...meta.tags] } : {})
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
  const next: TriadPlaybookMetaMap = {}
  for (const [key, value] of Object.entries(map)) {
    if (key === id) {
      continue
    }
    if (nextMeta?.isDefault === true && value.isDefault === true) {
      const withoutDefault = cloneMeta(value)
      delete withoutDefault.isDefault
      if (Object.keys(withoutDefault).length > 0) {
        next[key] = withoutDefault
      }
      continue
    }
    next[key] = cloneMeta(value)
  }
  if (nextMeta !== undefined) {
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
    if (key !== id) {
      next[key] = cloneMeta(value)
    }
  }
  return { ok: true, value: next }
}
