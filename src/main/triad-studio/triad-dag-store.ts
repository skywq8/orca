import { randomUUID } from 'node:crypto'
import { hasErrorCode as isErrorWithCode } from '../../shared/errors/errno-code'
import { errorMessage } from '../../shared/errors/error-message'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import {
  TRIAD_DAG_SCHEMA_VERSION,
  createDefaultTriadDagTemplate,
  isTriadWorktreePolicy,
  validateTriadDagTemplate,
  type TriadDagNode,
  type TriadDagTemplate
} from '../../shared/triad-studio/triad-dag-contract'
import {
  validateTriadLoopEdges,
  validateTriadNodePosition
} from '../../shared/triad-studio/triad-workflow-graph'
import { validateTriadNodeExecutionFields } from '../../shared/triad-studio/triad-project-binding'

export type TriadDagTemplatesLoadResult = {
  ok: boolean
  templates: TriadDagTemplate[]
  warnings: string[]
}

export type TriadDagStore = {
  loadTemplates: () => Promise<TriadDagTemplatesLoadResult>
  saveTemplate: (template: TriadDagTemplate) => Promise<TriadDagTemplate>
  deleteTemplate: (templateId: string) => Promise<TriadDagTemplatesLoadResult>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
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

function failedLoad(warning: string): TriadDagTemplatesLoadResult {
  return { ok: false, templates: [createDefaultTriadDagTemplate()], warnings: [warning] }
}

function readDagNode(value: unknown): TriadDagNode | null {
  if (!isRecord(value)) {
    return null
  }
  const { id, label, kind, dependsOn, agent, model, reasoningEffort, promptTemplate } = value
  const { gateBefore, maxRetries, roleLabel, position, worktreePolicy } = value
  if (typeof id !== 'string' || typeof label !== 'string') {
    return null
  }
  if (
    !Array.isArray(dependsOn) ||
    !dependsOn.every((item): item is string => typeof item === 'string')
  ) {
    return null
  }
  if (kind !== 'agent' && kind !== 'gate') {
    return null
  }
  if (agent !== undefined && typeof agent !== 'string') {
    return null
  }
  if (model !== undefined && typeof model !== 'string') {
    return null
  }
  if (reasoningEffort !== undefined && typeof reasoningEffort !== 'string') {
    return null
  }
  if (promptTemplate !== undefined && typeof promptTemplate !== 'string') {
    return null
  }
  if (gateBefore !== undefined && typeof gateBefore !== 'boolean') {
    return null
  }
  if (maxRetries !== undefined && typeof maxRetries !== 'number') {
    return null
  }
  if (roleLabel !== undefined && typeof roleLabel !== 'string') {
    return null
  }
  if (worktreePolicy !== undefined && !isTriadWorktreePolicy(worktreePolicy)) {
    return null
  }
  const checkedPosition = validateTriadNodePosition(position, id)
  if (!checkedPosition.ok) {
    return null
  }
  const execution = validateTriadNodeExecutionFields(value, id)
  if (!execution.ok) {
    return null
  }
  const node: TriadDagNode = { id, label, kind, dependsOn: [...dependsOn] }
  Object.assign(node, execution.value)
  if (agent !== undefined) {
    node.agent = agent
  }
  if (model !== undefined) {
    node.model = model
  }
  if (reasoningEffort !== undefined) {
    node.reasoningEffort = reasoningEffort
  }
  if (promptTemplate !== undefined) {
    node.promptTemplate = promptTemplate
  }
  if (gateBefore !== undefined) {
    node.gateBefore = gateBefore
  }
  if (maxRetries !== undefined) {
    node.maxRetries = maxRetries
  }
  if (roleLabel !== undefined) {
    node.roleLabel = roleLabel
  }
  if (checkedPosition.value !== undefined) {
    node.position = checkedPosition.value
  }
  if (worktreePolicy !== undefined) {
    node.worktreePolicy = worktreePolicy
  }
  return node
}

function readDagTemplate(value: unknown): TriadDagTemplate | null {
  if (!isRecord(value)) {
    return null
  }
  const { version, id, name, maxConcurrency, nodes, loopEdges } = value
  if (version !== TRIAD_DAG_SCHEMA_VERSION) {
    return null
  }
  if (typeof id !== 'string' || typeof name !== 'string' || typeof maxConcurrency !== 'number') {
    return null
  }
  if (!Array.isArray(nodes)) {
    return null
  }
  const readNodes: TriadDagNode[] = []
  for (const raw of nodes) {
    const node = readDagNode(raw)
    if (node === null) {
      return null
    }
    readNodes.push(node)
  }
  const template: TriadDagTemplate = {
    version: TRIAD_DAG_SCHEMA_VERSION,
    id,
    name,
    maxConcurrency,
    nodes: readNodes
  }
  if (loopEdges !== undefined) {
    if (!Array.isArray(loopEdges)) {
      return null
    }
    const checkedLoopEdges = validateTriadLoopEdges(readNodes, loopEdges)
    if (!checkedLoopEdges.ok) {
      return null
    }
    if (checkedLoopEdges.value.length > 0) {
      template.loopEdges = checkedLoopEdges.value
    }
  }
  return template
}

function parseTemplates(raw: string): TriadDagTemplatesLoadResult {
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch (error) {
    const message = errorMessage(error)
    return failedLoad(`failed to parse DAG templates: ${message}`)
  }
  if (!Array.isArray(data)) {
    return failedLoad('DAG templates file must contain a JSON array.')
  }
  const templates: TriadDagTemplate[] = []
  const warnings: string[] = []
  for (const item of data) {
    const candidate = readDagTemplate(item)
    if (candidate === null) {
      warnings.push('DAG template entry has an invalid shape.')
      continue
    }
    const checked = validateTriadDagTemplate(candidate)
    if (!checked.ok) {
      warnings.push(`${checked.code}: ${checked.message}`)
      continue
    }
    templates.push(checked.value.template)
  }
  if (warnings.length > 0) {
    return { ok: false, templates: [createDefaultTriadDagTemplate()], warnings }
  }
  return { ok: true, templates, warnings: [] }
}

export function createTriadDagStore(filePath: string): TriadDagStore {
  let writeQueue: Promise<void> = Promise.resolve()

  const writeTemplates = async (templates: TriadDagTemplate[]): Promise<void> => {
    await mkdir(dirname(filePath), { recursive: true })
    const tempPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`
    let renamed = false
    try {
      await writeFile(tempPath, JSON.stringify(templates, null, 2), 'utf8')
      await rename(tempPath, filePath)
      renamed = true
    } finally {
      if (!renamed) {
        await unlinkIfPresent(tempPath)
      }
    }
  }

  const loadTemplates = async (): Promise<TriadDagTemplatesLoadResult> => {
    let raw: string
    try {
      raw = await readFile(filePath, 'utf8')
    } catch (error) {
      if (isErrorWithCode(error, 'ENOENT')) {
        return { ok: true, templates: [createDefaultTriadDagTemplate()], warnings: [] }
      }
      const message = errorMessage(error)
      return failedLoad(`failed to read DAG templates: ${message}`)
    }
    return parseTemplates(raw)
  }

  const saveTemplate = async (template: TriadDagTemplate): Promise<TriadDagTemplate> => {
    const checked = validateTriadDagTemplate(template)
    if (!checked.ok) {
      throw new Error(`Invalid Triad DAG template (${checked.code}): ${checked.message}`)
    }
    const normalized = checked.value.template
    const task = writeQueue.then(async () => {
      const loaded = await loadTemplates()
      if (!loaded.ok) {
        throw new Error(
          `Refusing to overwrite an unreadable DAG store: ${loaded.warnings.join('; ')}`
        )
      }
      const templates = loaded.templates.filter((item) => item.id !== normalized.id)
      templates.push(normalized)
      await writeTemplates(templates)
    })
    writeQueue = task.catch(() => {})
    await task
    return normalized
  }

  const deleteTemplate = async (templateId: string): Promise<TriadDagTemplatesLoadResult> => {
    const id = templateId.trim()
    if (id.length === 0) {
      return failedLoad('Template id is required.')
    }
    const task = writeQueue.then(async (): Promise<TriadDagTemplatesLoadResult> => {
      const loaded = await loadTemplates()
      if (!loaded.ok) {
        return loaded
      }
      const templates = loaded.templates.filter((item) => item.id !== id)
      if (templates.length === loaded.templates.length) {
        return loaded
      }
      await writeTemplates(templates)
      return { ok: true, templates, warnings: [] }
    })
    writeQueue = task.then(
      () => undefined,
      () => undefined
    )
    return task
  }

  return { loadTemplates, saveTemplate, deleteTemplate }
}
