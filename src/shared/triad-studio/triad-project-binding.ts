import {
  AGENT_PERMISSION_CHOICES,
  isAgentPermissionChoice,
  type AgentPermissionChoice
} from '../agent-launch/permissions/tui-agent-permission-choice'
import {
  isAgentSessionInteractionMode,
  type AgentSessionInteractionMode
} from '../agent-session/options/permissions/agent-session-interaction-mode'
import type { PlaybookGuardResult, TriadPlaybookMeta } from './triad-playbook-meta'
import type { TriadPlaybookMetaMap } from './triad-playbook-channels'

export { AGENT_PERMISSION_CHOICES, isAgentPermissionChoice, isAgentSessionInteractionMode }
export type { AgentPermissionChoice, AgentSessionInteractionMode }

export const TRIAD_PLAYBOOK_MAX_BOUND_PROJECTS = 64
export const TRIAD_PROJECT_ID_MAX_LENGTH = 128

export type TriadNodeExecutionFields = {
  permissionMode?: AgentPermissionChoice
  interactionMode?: AgentSessionInteractionMode
}

export function validateTriadNodeExecutionFields(
  raw: { permissionMode?: unknown; interactionMode?: unknown },
  nodeId: string
): PlaybookGuardResult<TriadNodeExecutionFields> {
  const value: TriadNodeExecutionFields = {}
  if (raw.permissionMode !== undefined) {
    if (!isAgentPermissionChoice(raw.permissionMode)) {
      return {
        ok: false,
        code: 'dag_invalid_permission_mode',
        message: `Node ${nodeId} has an invalid permissionMode.`
      }
    }
    value.permissionMode = raw.permissionMode
  }
  if (raw.interactionMode !== undefined) {
    if (!isAgentSessionInteractionMode(raw.interactionMode)) {
      return {
        ok: false,
        code: 'dag_invalid_interaction_mode',
        message: `Node ${nodeId} has an invalid interactionMode.`
      }
    }
    value.interactionMode = raw.interactionMode
  }
  return { ok: true, value }
}

export function hasSubstantiveTriadPlaybookMeta(meta: TriadPlaybookMeta | undefined): boolean {
  return (
    Boolean(meta?.description) ||
    Boolean(meta?.tags && meta.tags.length > 0) ||
    meta?.isDefault === true ||
    Boolean(meta?.boundProjectIds && meta.boundProjectIds.length > 0)
  )
}

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item: unknown) => typeof item === 'string')

export function normalizeTriadBoundProjectIds(
  value: unknown
): PlaybookGuardResult<string[] | undefined> {
  if (value === undefined) {
    return { ok: true, value: undefined }
  }
  if (!isStringArray(value)) {
    return {
      ok: false,
      code: 'playbook_invalid_bound_projects',
      message: 'boundProjectIds must be an array of strings.'
    }
  }
  const seen = new Set<string>()
  const bound: string[] = []
  for (const raw of value) {
    const id = raw.trim()
    if (id.length === 0 || seen.has(id)) {
      continue
    }
    if (id.length > TRIAD_PROJECT_ID_MAX_LENGTH) {
      return {
        ok: false,
        code: 'playbook_bound_project_id_too_long',
        message: `Bound project ids must be at most ${TRIAD_PROJECT_ID_MAX_LENGTH} characters.`
      }
    }
    seen.add(id)
    bound.push(id)
  }
  if (bound.length > TRIAD_PLAYBOOK_MAX_BOUND_PROJECTS) {
    return {
      ok: false,
      code: 'playbook_too_many_bound_projects',
      message: `At most ${TRIAD_PLAYBOOK_MAX_BOUND_PROJECTS} bound projects are allowed.`
    }
  }
  return { ok: true, value: bound.length > 0 ? bound : undefined }
}

export function findTriadBoundPlaybookId(
  meta: TriadPlaybookMetaMap,
  projectId: string,
  availableTemplateIds: readonly string[]
): string | undefined {
  const id = projectId.trim()
  if (id.length === 0) {
    return undefined
  }
  return availableTemplateIds.find(
    (templateId) => meta[templateId]?.boundProjectIds?.includes(id) === true
  )
}

export function resolveTriadProjectPlaybookId(
  meta: TriadPlaybookMetaMap,
  projectId: string | undefined,
  availableTemplateIds: readonly string[]
): string | undefined {
  const bound =
    projectId === undefined
      ? undefined
      : findTriadBoundPlaybookId(meta, projectId, availableTemplateIds)
  if (bound !== undefined) {
    return bound
  }
  return availableTemplateIds.find((templateId) => meta[templateId]?.isDefault === true)
}

function clonePlaybookMeta(meta: TriadPlaybookMeta | undefined): TriadPlaybookMeta {
  if (meta === undefined) {
    return {}
  }
  return {
    ...meta,
    ...(meta.tags !== undefined ? { tags: [...meta.tags] } : {}),
    ...(meta.boundProjectIds !== undefined ? { boundProjectIds: [...meta.boundProjectIds] } : {})
  }
}

export function buildBoundPlaybookMetaUpdate(
  meta: TriadPlaybookMeta | undefined,
  projectId: string
): TriadPlaybookMeta | undefined {
  const out = clonePlaybookMeta(meta)
  const id = projectId.trim()
  if (id.length > 0 && id.length <= TRIAD_PROJECT_ID_MAX_LENGTH) {
    const current = normalizeTriadBoundProjectIds(out.boundProjectIds)
    const bound = current.ok && current.value !== undefined ? current.value : []
    if (!bound.includes(id) && bound.length < TRIAD_PLAYBOOK_MAX_BOUND_PROJECTS) {
      bound.push(id)
    }
    if (bound.length > 0) {
      out.boundProjectIds = bound
    }
  }
  return hasSubstantiveTriadPlaybookMeta(out) ? out : undefined
}

export function buildUnboundPlaybookMetaUpdate(
  meta: TriadPlaybookMeta | undefined,
  projectId: string
): TriadPlaybookMeta | undefined {
  const out = clonePlaybookMeta(meta)
  const id = projectId.trim()
  if (id.length > 0 && out.boundProjectIds !== undefined) {
    const current = normalizeTriadBoundProjectIds(out.boundProjectIds)
    const bound = current.ok && current.value !== undefined ? current.value : []
    const remaining = bound.filter((project) => project !== id)
    if (remaining.length > 0) {
      out.boundProjectIds = remaining
    } else {
      delete out.boundProjectIds
    }
  }
  return hasSubstantiveTriadPlaybookMeta(out) ? out : undefined
}
