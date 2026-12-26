import * as dag from '../../../../shared/triad-studio/triad-dag-contract'

export type DagNodeDraft = {
  rowKey: string
  id: string
  label: string
  kind: dag.TriadDagNodeKind
  agent: string
  model: string
  reasoningEffort: string
  roleLabel: string
  position?: dag.TriadNodePosition
  dependsOn: string
  promptTemplate: string
  gateBefore: boolean
  maxRetries: string
  worktreePolicy: dag.TriadWorktreePolicy
  permissionMode?: dag.TriadDagNode['permissionMode']
  interactionMode?: dag.TriadDagNode['interactionMode']
}

export type DagTemplateDraft = {
  id: string
  name: string
  maxConcurrency: string
  nodes: DagNodeDraft[]
  loopEdges?: dag.TriadDagLoopEdge[]
}

let dagRowKeySeed = 0

export function createDagRowKey(): string {
  dagRowKeySeed += 1
  return `dag-row-${dagRowKeySeed}`
}

export function toDagNodeDraft(node: dag.TriadDagNode): DagNodeDraft {
  return {
    rowKey: createDagRowKey(),
    id: node.id,
    label: node.label,
    kind: node.kind,
    agent: node.agent ?? '',
    model: node.model ?? '',
    reasoningEffort: node.reasoningEffort ?? '',
    roleLabel: node.roleLabel ?? '',
    ...(node.position !== undefined ? { position: { ...node.position } } : {}),
    dependsOn: node.dependsOn.join(', '),
    promptTemplate: node.promptTemplate ?? '',
    gateBefore: node.gateBefore === true || node.kind === 'gate',
    maxRetries: String(node.maxRetries ?? 0),
    worktreePolicy: node.worktreePolicy ?? dag.TRIAD_DEFAULT_WORKTREE_POLICY,
    ...(node.permissionMode !== undefined ? { permissionMode: node.permissionMode } : {}),
    ...(node.interactionMode !== undefined ? { interactionMode: node.interactionMode } : {})
  }
}

export function toDagTemplateDraft(template: dag.TriadDagTemplate): DagTemplateDraft {
  return {
    id: template.id,
    name: template.name,
    maxConcurrency: String(template.maxConcurrency),
    nodes: template.nodes.map(toDagNodeDraft),
    ...(template.loopEdges !== undefined
      ? { loopEdges: template.loopEdges.map((edge) => ({ ...edge })) }
      : {})
  }
}

export function toDagNode(node: DagNodeDraft): dag.TriadDagNode {
  const agent = node.agent.trim()
  const model = node.model.trim()
  const reasoningEffort = node.reasoningEffort.trim()
  const roleLabel = node.roleLabel.trim()
  return {
    id: node.id.trim(),
    label: node.label.trim(),
    kind: node.kind,
    ...(node.kind === 'agent' && agent.length > 0 ? { agent } : {}),
    ...(model.length > 0 ? { model } : {}),
    ...(reasoningEffort.length > 0 ? { reasoningEffort } : {}),
    ...(roleLabel.length > 0 ? { roleLabel } : {}),
    ...(node.position !== undefined ? { position: { ...node.position } } : {}),
    ...(node.promptTemplate.trim() ? { promptTemplate: node.promptTemplate.trim() } : {}),
    dependsOn: node.dependsOn
      .split(',')
      .map((part) => part.trim())
      .filter((part) => part.length > 0),
    gateBefore: node.kind === 'gate' || node.gateBefore,
    maxRetries: node.kind === 'agent' && node.maxRetries === '1' ? 1 : 0,
    worktreePolicy: node.worktreePolicy,
    ...(node.permissionMode !== undefined ? { permissionMode: node.permissionMode } : {}),
    ...(node.interactionMode !== undefined ? { interactionMode: node.interactionMode } : {})
  }
}

export function toDagTemplate(draft: DagTemplateDraft): dag.TriadDagTemplate {
  return {
    version: dag.TRIAD_DAG_SCHEMA_VERSION,
    id: draft.id.trim(),
    name: draft.name.trim(),
    maxConcurrency: Number(draft.maxConcurrency),
    nodes: draft.nodes.map(toDagNode),
    ...(draft.loopEdges !== undefined && draft.loopEdges.length > 0
      ? { loopEdges: draft.loopEdges.map((edge) => ({ ...edge })) }
      : {})
  }
}

export function emptyDagNodeDraft(index: number, label: string): DagNodeDraft {
  return {
    rowKey: createDagRowKey(),
    id: `node-${index + 1}`,
    label,
    kind: 'agent',
    agent: '',
    model: '',
    reasoningEffort: '',
    roleLabel: '',
    dependsOn: '',
    promptTemplate: '',
    gateBefore: false,
    maxRetries: '0',
    worktreePolicy: dag.TRIAD_DEFAULT_WORKTREE_POLICY
  }
}
