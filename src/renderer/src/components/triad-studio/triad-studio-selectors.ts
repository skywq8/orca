import type {
  ProviderRateLimits,
  RateLimitState
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import { TRIAD_DEFAULT_AGENT_PRIORITY } from '../../../../shared/triad-studio/triad-channels'
import type { TriadDagTemplate } from '../../../../shared/triad-studio/triad-dag-contract'
import { mapRateLimitToTriadQuotaSummary } from '../../../../shared/triad-studio/triad-quota-mapper'
import type {
  TriadQuotaSummary,
  TriadRole,
  TriadRoleAssignment,
  TriadWorkspaceKind
} from '../../../../shared/triad-studio/triad-types'

export type TriadProjectOption = {
  id: string
  label: string
  workspaceKind: TriadWorkspaceKind
  path: string
  source?: 'repo' | 'folder-workspace'
  projectGroupId?: string
  executionHostId?: ExecutionHostId | null
}

export type TriadProjectRepoSource = Pick<Repo, 'id' | 'displayName' | 'path' | 'kind'>
export type TriadFolderWorkspaceSource = Pick<FolderWorkspace, 'id' | 'name' | 'folderPath'> & {
  projectGroupId?: string
  executionHostId?: ExecutionHostId | null
}

export type TriadQuotaReadings = Pick<
  RateLimitState,
  'antigravity' | 'claude' | 'codex' | 'deepseek'
>

function compareTriadProjectOptions(left: TriadProjectOption, right: TriadProjectOption): number {
  if (left.label !== right.label) {
    return left.label < right.label ? -1 : 1
  }
  if (left.id !== right.id) {
    return left.id < right.id ? -1 : 1
  }
  return 0
}

export function buildTriadProjectOptions(
  repos: readonly TriadProjectRepoSource[],
  folderWorkspaces: readonly TriadFolderWorkspaceSource[]
): TriadProjectOption[] {
  const options: TriadProjectOption[] = []
  for (const repo of repos) {
    options.push({
      id: repo.id,
      label: repo.displayName,
      workspaceKind: repo.kind === 'folder' ? 'folder' : 'git',
      path: repo.path,
      source: 'repo'
    })
  }
  for (const folder of folderWorkspaces) {
    options.push({
      id: folder.id,
      label: folder.name,
      workspaceKind: 'folder',
      path: folder.folderPath,
      source: 'folder-workspace',
      ...(folder.projectGroupId !== undefined ? { projectGroupId: folder.projectGroupId } : {}),
      ...(folder.executionHostId !== undefined ? { executionHostId: folder.executionHostId } : {})
    })
  }
  return options.sort(compareTriadProjectOptions)
}

export function buildNewOrcaComposerModalData(project: TriadProjectOption | null): {
  initialRepoId?: string
  initialProjectGroupId?: string
} {
  if (project === null) {
    return {}
  }
  if (project.source === 'folder-workspace') {
    const groupId = project.projectGroupId?.trim()
    return groupId ? { initialProjectGroupId: groupId } : {}
  }
  return { initialRepoId: project.id }
}

export function mergeTriadPlaybookPool(
  builtin: readonly TriadDagTemplate[],
  saved: readonly TriadDagTemplate[]
): TriadDagTemplate[] {
  const merged = new Map<string, TriadDagTemplate>()
  for (const template of builtin) {
    merged.set(template.id, template)
  }
  for (const template of saved) {
    merged.set(template.id, template)
  }
  return [...merged.values()]
}

export function resolveSelectedTriadProject(
  options: readonly TriadProjectOption[],
  selectedId: string | null | undefined,
  activeRepoId: string | null | undefined
): TriadProjectOption | null {
  if (selectedId) {
    const selected = options.find((option) => option.id === selectedId)
    if (selected) {
      return selected
    }
  }
  if (activeRepoId) {
    const active = options.find((option) => option.id === activeRepoId)
    if (active) {
      return active
    }
  }
  return options[0] ?? null
}

function readQuotaReading(
  rateLimits: TriadQuotaReadings,
  agent: string
): ProviderRateLimits | null {
  switch (agent) {
    case 'antigravity':
      return rateLimits.antigravity
    case 'claude':
      return rateLimits.claude
    case 'codex':
      return rateLimits.codex
    case 'dsh':
      return rateLimits.deepseek
    default:
      return null
  }
}

export function buildTriadQuotaSummaries(
  rateLimits: TriadQuotaReadings,
  priority: readonly string[] = TRIAD_DEFAULT_AGENT_PRIORITY
): TriadQuotaSummary[] {
  return priority.map((agent) => {
    const reading = readQuotaReading(rateLimits, agent)
    if (!reading) {
      return {
        provider: agent,
        status: 'not-configured',
        usedPercent: null,
        resetsAt: null,
        detail: 'Not configured'
      }
    }
    return mapRateLimitToTriadQuotaSummary({ ...reading })
  })
}

export function normalizeDetectedAgents(
  detectedAgentIds: readonly string[] | null | undefined
): string[] {
  const seen = new Set<string>()
  const normalized: string[] = []
  for (const raw of detectedAgentIds ?? []) {
    const agent = raw.trim()
    if (agent.length > 0 && !seen.has(agent)) {
      seen.add(agent)
      normalized.push(agent)
    }
  }
  return normalized
}

export function formatRoleSummary(
  role: TriadRole,
  assignment: TriadRoleAssignment,
  unassignedLabel = 'not assigned',
  roleDisplayLabel: string = role
): string {
  const agent = assignment.agent.trim()
  if (!assignment.enabled || agent.length === 0) {
    return `${roleDisplayLabel} · ${unassignedLabel}`
  }
  const parts = [roleDisplayLabel, agent]
  const model = assignment.model?.trim()
  if (model) {
    parts.push(model)
  }
  const reasoningEffort = assignment.reasoningEffort?.trim()
  if (reasoningEffort) {
    parts.push(reasoningEffort)
  }
  return parts.join(' · ')
}
