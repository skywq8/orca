import {
  TRIAD_DAG_SCHEMA_VERSION,
  isTriadWorktreePolicy,
  validateTriadDagTemplate
} from './triad-dag-contract'
import type { TriadDagNode, TriadDagTemplate } from './triad-dag-contract'
import { validateTriadLoopEdges, validateTriadNodePosition } from './triad-workflow-graph'
import * as binding from './triad-project-binding'

export type PlaybookGuardResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: string; message: string }

export const TRIAD_PLAYBOOK_SCHEMA = 'triad-playbook'
export const TRIAD_PLAYBOOK_SCHEMA_VERSION = 1
export const TRIAD_PLAYBOOK_MAX_TAGS = 6
export const TRIAD_PLAYBOOK_MAX_TAG_LENGTH = 24
export const TRIAD_PLAYBOOK_MAX_DESC_LENGTH = 200
export const TRIAD_PLAYBOOK_MAX_JSON_BYTES = 262144

export type TriadPlaybookMeta = {
  description?: string
  tags?: string[]
  boundProjectIds?: string[]
  isDefault?: boolean
  updatedAt?: number
}

export type TriadPlaybookDocument = { template: TriadDagTemplate; meta?: TriadPlaybookMeta }

export type TriadPlaybookEnvelope = TriadPlaybookDocument & {
  schema: typeof TRIAD_PLAYBOOK_SCHEMA
  version: typeof TRIAD_PLAYBOOK_SCHEMA_VERSION
}

export type TriadPlaybookSummary = {
  nodeCount: number
  loopEdgeCount: number
  agentCount: number
  gateCount: number
  roleSummaries: { nodeId: string; role: string; agent: string }[]
}

const invalid = <T>(code: string): PlaybookGuardResult<T> => ({ ok: false, code, message: code })

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' &&
  value !== null &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item: unknown) => typeof item === 'string')

export function normalizeTriadPlaybookMeta(
  value: unknown
): PlaybookGuardResult<TriadPlaybookMeta | undefined> {
  if (value === undefined) {
    return { ok: true, value: undefined }
  }
  if (!isPlainObject(value)) {
    return invalid('playbook_invalid_meta')
  }
  const rawDescription = value.description
  if (rawDescription !== undefined && typeof rawDescription !== 'string') {
    return invalid('playbook_invalid_description')
  }
  const desc = typeof rawDescription === 'string' ? rawDescription.trim() : undefined
  if (desc !== undefined && desc.length > TRIAD_PLAYBOOK_MAX_DESC_LENGTH) {
    return invalid('playbook_description_too_long')
  }
  const rawTags = value.tags
  if (rawTags !== undefined && !isStringArray(rawTags)) {
    return invalid('playbook_invalid_tags')
  }
  const tagValues = isStringArray(rawTags) ? rawTags : []
  const tags = [...new Set(tagValues.map((t) => t.trim()))].filter((t) => t.length > 0)
  if (tags.some((t) => t.length > TRIAD_PLAYBOOK_MAX_TAG_LENGTH)) {
    return invalid('playbook_tag_too_long')
  }
  if (tags.length > TRIAD_PLAYBOOK_MAX_TAGS) {
    return invalid('playbook_too_many_tags')
  }
  const rawDefault = value.isDefault
  if (rawDefault !== undefined && typeof rawDefault !== 'boolean') {
    return invalid('playbook_invalid_default_flag')
  }
  const stamp = value.updatedAt
  if (stamp !== undefined && (typeof stamp !== 'number' || !Number.isFinite(stamp) || stamp < 0)) {
    return invalid('playbook_invalid_updated_at')
  }
  const bound = binding.normalizeTriadBoundProjectIds(value.boundProjectIds)
  if (!bound.ok) {
    return bound
  }
  const out: TriadPlaybookMeta = {
    ...(desc ? { description: desc } : {}),
    ...(tags.length > 0 ? { tags } : {}),
    ...(bound.value !== undefined ? { boundProjectIds: bound.value } : {}),
    ...(rawDefault === true ? { isDefault: true } : {}),
    ...(typeof stamp === 'number' ? { updatedAt: stamp } : {})
  }
  return { ok: true, value: binding.hasSubstantiveTriadPlaybookMeta(out) ? out : undefined }
}

const NODE_FIELDS = ['agent', 'model', 'reasoningEffort', 'roleLabel', 'promptTemplate'] as const

function decodeNode(raw: unknown): PlaybookGuardResult<TriadDagNode> {
  if (!isPlainObject(raw)) {
    return invalid('playbook_invalid_template')
  }
  const { id, label, kind, dependsOn, gateBefore, maxRetries, worktreePolicy } = raw
  if (
    typeof id !== 'string' ||
    typeof label !== 'string' ||
    (kind !== 'agent' && kind !== 'gate') ||
    !isStringArray(dependsOn) ||
    (gateBefore !== undefined && typeof gateBefore !== 'boolean') ||
    (maxRetries !== undefined && typeof maxRetries !== 'number') ||
    (worktreePolicy !== undefined && !isTriadWorktreePolicy(worktreePolicy)) ||
    NODE_FIELDS.some((key) => raw[key] !== undefined && typeof raw[key] !== 'string')
  ) {
    return invalid('playbook_invalid_template')
  }
  const position = validateTriadNodePosition(raw.position, id)
  if (!position.ok) {
    return position
  }
  const execution = binding.validateTriadNodeExecutionFields(raw, id)
  if (!execution.ok) {
    return invalid('playbook_invalid_template')
  }
  const node: TriadDagNode = { id, label, kind, dependsOn: [...dependsOn], ...execution.value }
  for (const key of NODE_FIELDS) {
    const fieldValue = raw[key]
    if (typeof fieldValue === 'string') {
      node[key] = fieldValue
    }
  }
  node.position = position.value
  node.gateBefore = gateBefore
  node.maxRetries = maxRetries
  node.worktreePolicy = worktreePolicy
  return { ok: true, value: node }
}

export function decodeUnknownDagTemplate(raw: unknown): PlaybookGuardResult<TriadDagTemplate> {
  if (!isPlainObject(raw)) {
    return invalid('playbook_invalid_template')
  }
  const { version, id, name, maxConcurrency, nodes, loopEdges } = raw
  if (typeof version !== 'number') {
    return invalid('playbook_invalid_template')
  }
  if (version !== TRIAD_DAG_SCHEMA_VERSION) {
    return invalid('playbook_unsupported_version')
  }
  if (
    typeof id !== 'string' ||
    typeof name !== 'string' ||
    typeof maxConcurrency !== 'number' ||
    !Array.isArray(nodes) ||
    nodes.length === 0
  ) {
    return invalid('playbook_invalid_template')
  }
  const decodedNodes: TriadDagNode[] = []
  for (const item of nodes) {
    const decoded = decodeNode(item)
    if (!decoded.ok) {
      return decoded
    }
    decodedNodes.push(decoded.value)
  }
  const validatedEdges =
    loopEdges === undefined ? undefined : validateTriadLoopEdges(decodedNodes, loopEdges)
  if (validatedEdges !== undefined && !validatedEdges.ok) {
    return validatedEdges
  }
  const candidate: TriadDagTemplate = { version, id, name, maxConcurrency, nodes: decodedNodes }
  candidate.loopEdges = validatedEdges?.ok === true ? validatedEdges.value : undefined
  const validated = validateTriadDagTemplate(candidate)
  if (!validated.ok) {
    return validated
  }
  return { ok: true, value: validated.value.template }
}

const portableMeta = (meta?: TriadPlaybookMeta): TriadPlaybookMeta | undefined => {
  const portable: TriadPlaybookMeta = {
    ...(meta?.description !== undefined ? { description: meta.description } : {}),
    ...(meta?.tags !== undefined ? { tags: [...meta.tags] } : {})
  }
  return Object.keys(portable).length === 0 ? undefined : portable
}

export function exportTriadPlaybookJson(
  template: TriadDagTemplate,
  meta?: TriadPlaybookMeta
): PlaybookGuardResult<string> {
  const decoded = decodeUnknownDagTemplate(template)
  if (!decoded.ok) {
    return decoded
  }
  const normalizedMeta = normalizeTriadPlaybookMeta(meta)
  if (!normalizedMeta.ok) {
    return normalizedMeta
  }
  const exportedMeta = portableMeta(normalizedMeta.value)
  const envelope: TriadPlaybookEnvelope = {
    schema: TRIAD_PLAYBOOK_SCHEMA,
    version: TRIAD_PLAYBOOK_SCHEMA_VERSION,
    template: decoded.value,
    meta: exportedMeta
  }
  return { ok: true, value: JSON.stringify(envelope, null, 2) }
}

export function parseTriadPlaybookJson(raw: string): PlaybookGuardResult<TriadPlaybookDocument> {
  if (raw.length === 0) {
    return invalid('playbook_empty_json')
  }
  const encodedBytes =
    raw.length > TRIAD_PLAYBOOK_MAX_JSON_BYTES ? raw.length : new TextEncoder().encode(raw).length
  if (encodedBytes > TRIAD_PLAYBOOK_MAX_JSON_BYTES) {
    return invalid('playbook_json_too_large')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return invalid('playbook_invalid_json')
  }
  if (!isPlainObject(parsed)) {
    return invalid('playbook_invalid_envelope')
  }
  if (Object.hasOwn(parsed, 'schema')) {
    if (parsed.schema !== TRIAD_PLAYBOOK_SCHEMA) {
      return invalid('playbook_unsupported_schema')
    }
    if (parsed.version !== TRIAD_PLAYBOOK_SCHEMA_VERSION) {
      return invalid('playbook_unsupported_version')
    }
    const decoded = decodeUnknownDagTemplate(parsed.template)
    if (!decoded.ok) {
      return decoded
    }
    const meta = normalizeTriadPlaybookMeta(parsed.meta)
    if (!meta.ok) {
      return meta
    }
    return { ok: true, value: { template: decoded.value, meta: meta.value } }
  }
  if (Array.isArray(parsed.nodes) && parsed.version !== TRIAD_DAG_SCHEMA_VERSION) {
    return invalid('playbook_unsupported_version')
  }
  const decoded = decodeUnknownDagTemplate(parsed)
  if (!decoded.ok) {
    return decoded
  }
  return { ok: true, value: { template: decoded.value } }
}

export function summarizeTriadPlaybook(template: TriadDagTemplate): TriadPlaybookSummary {
  const agentCount = template.nodes.filter((node) => node.kind === 'agent').length
  return {
    nodeCount: template.nodes.length,
    loopEdgeCount: template.loopEdges?.length ?? 0,
    agentCount,
    gateCount: template.nodes.length - agentCount,
    roleSummaries: template.nodes.map((node) => ({
      nodeId: node.id,
      role: (node.roleLabel ?? node.label).trim(),
      agent: (node.agent ?? '').trim()
    }))
  }
}

const cloneNode = (node: TriadDagNode): TriadDagNode => ({
  ...node,
  dependsOn: [...node.dependsOn],
  ...(node.position !== undefined ? { position: { x: node.position.x, y: node.position.y } } : {})
})

export function duplicateTriadPlaybook(
  template: TriadDagTemplate,
  nextId: string,
  nextName: string,
  meta?: TriadPlaybookMeta,
  now?: number
): PlaybookGuardResult<TriadPlaybookDocument> {
  const decoded = decodeUnknownDagTemplate(template)
  if (!decoded.ok) {
    return decoded
  }
  const normalizedMeta = normalizeTriadPlaybookMeta(meta)
  if (!normalizedMeta.ok) {
    return normalizedMeta
  }
  const nextMeta: TriadPlaybookMeta = portableMeta(normalizedMeta.value) ?? {}
  if (typeof now === 'number' && Number.isFinite(now) && now >= 0) {
    nextMeta.updatedAt = now
  }
  const hasMeta = Object.keys(nextMeta).length > 0
  const source = decoded.value
  const duplicated = decodeUnknownDagTemplate({
    ...source,
    id: nextId,
    name: nextName,
    nodes: source.nodes.map(cloneNode),
    ...(source.loopEdges !== undefined
      ? { loopEdges: source.loopEdges.map((edge) => ({ ...edge })) }
      : {})
  })
  if (!duplicated.ok) {
    return duplicated
  }
  return { ok: true, value: { template: duplicated.value, ...(hasMeta ? { meta: nextMeta } : {}) } }
}
