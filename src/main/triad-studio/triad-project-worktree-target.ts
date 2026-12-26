import { errorMessage } from '../../shared/errors/error-message'
import type { TriadWorktreePolicy } from '../../shared/triad-studio/triad-dag-contract'
import {
  folderWorkspaceKey,
  parseWorkspaceKey
} from '../../shared/workspace/identity/workspace-scope'
import type { TriadOrchestrationAdapter } from './triad-runtime-adapter'

export type TriadParsedProjectId = { ok: true; projectId: string | undefined } | { ok: false }

export type TriadResolvedProjectTarget = {
  projectId: string
  worktreeId: string | null
  isFolderWorkspace?: boolean
}

export type TriadProjectTargetInput = {
  hintProjectId?: string
  worktrees: readonly { id: string; repoId: string }[]
  repos: readonly { id: string }[]
  folderWorkspaces: readonly { id: string }[]
}

export type TriadEnsureWorktreeInput = {
  target: TriadResolvedProjectTarget
  policy: TriadWorktreePolicy
  scopeKey: string
  name: string
  competitorId: string
  agent: string
  slot?: number
}

export type TriadEnsureWorktreeResult =
  | { ok: true; worktreeId: string }
  | { ok: false; message: string }

export type TriadWorktreeEnsurer = {
  ensureWorktree: (input: TriadEnsureWorktreeInput) => Promise<TriadEnsureWorktreeResult>
}

const ZERO_COMMIT_MESSAGE =
  'Cannot create a Git worktree before the repository has its initial commit. Create an initial commit first or use a folder workspace.'

export function parseOptionalTriadProjectId(raw: unknown): TriadParsedProjectId {
  if (raw === undefined) {
    return { ok: true, projectId: undefined }
  }
  if (typeof raw !== 'string') {
    return { ok: false }
  }
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    return { ok: false }
  }
  return { ok: true, projectId: trimmed }
}

export function resolveTriadProjectWorktreeTarget(
  input: TriadProjectTargetInput
): TriadResolvedProjectTarget | null {
  const hint = input.hintProjectId?.trim() ?? ''
  if (hint.length > 0) {
    const worktree = input.worktrees.find((candidate) => candidate.repoId === hint)
    if (worktree !== undefined) {
      return { projectId: hint, worktreeId: worktree.id }
    }
    if (input.repos.some((repo) => repo.id === hint)) {
      return { projectId: hint, worktreeId: null }
    }
    if (input.folderWorkspaces.some((folder) => folder.id === hint)) {
      return { projectId: hint, worktreeId: folderWorkspaceKey(hint), isFolderWorkspace: true }
    }
    return null
  }
  const fallback = input.worktrees[0]
  if (fallback !== undefined) {
    return { projectId: fallback.repoId, worktreeId: fallback.id }
  }
  const firstFolder = input.folderWorkspaces[0]
  if (firstFolder !== undefined) {
    return {
      projectId: firstFolder.id,
      worktreeId: folderWorkspaceKey(firstFolder.id),
      isFolderWorkspace: true
    }
  }
  return null
}

export function collectTriadThreadProjectIds(
  repos: readonly { id: string }[],
  folderWorkspaces: readonly { id: string }[]
): string[] {
  const ids: string[] = []
  for (const id of [
    ...repos.map((repo) => repo.id),
    ...folderWorkspaces.map((folder) => folder.id)
  ]) {
    if (id.length > 0 && !ids.includes(id)) {
      ids.push(id)
    }
  }
  return ids
}

export function resolveTriadFolderWorkspacePath(
  worktreeId: string,
  folderWorkspaces: readonly { id: string; folderPath: string }[]
): string | null {
  const parsed = parseWorkspaceKey(worktreeId)
  if (parsed?.type !== 'folder') {
    return null
  }
  const folder = folderWorkspaces.find((candidate) => candidate.id === parsed.folderWorkspaceId)
  return folder?.folderPath ?? null
}

const ZERO_COMMIT_ERROR_RE =
  /default base ref|unborn|no commits yet|ambiguous argument 'head'|not a valid object name: 'head'/i

function normalizeProvisionError(message: string): string {
  return ZERO_COMMIT_ERROR_RE.test(message) ? ZERO_COMMIT_MESSAGE : message
}

function folderTarget(target: TriadResolvedProjectTarget, worktreeId: string): boolean {
  return target.isFolderWorkspace === true || parseWorkspaceKey(worktreeId)?.type === 'folder'
}

export function createTriadWorktreeEnsurer(
  adapter: Pick<TriadOrchestrationAdapter, 'provisionWorktree'>
): TriadWorktreeEnsurer {
  const inflight = new Map<string, Promise<TriadEnsureWorktreeResult>>()
  const provision = async (input: TriadEnsureWorktreeInput): Promise<TriadEnsureWorktreeResult> => {
    try {
      const provisioned = await adapter.provisionWorktree({
        projectId: input.target.projectId,
        name: input.name,
        competitorId: input.competitorId,
        slot: input.slot ?? 1,
        agent: input.agent
      })
      if (!provisioned.ok) {
        return { ok: false, message: normalizeProvisionError(provisioned.message) }
      }
      return { ok: true, worktreeId: provisioned.value.worktreeId }
    } catch (error) {
      return { ok: false, message: normalizeProvisionError(errorMessage(error)) }
    }
  }
  const ensureWorktree = async (
    input: TriadEnsureWorktreeInput
  ): Promise<TriadEnsureWorktreeResult> => {
    const { target, policy } = input
    const existingWorktreeId = target.worktreeId ?? ''
    if (folderTarget(target, existingWorktreeId)) {
      if (existingWorktreeId.length === 0) {
        return { ok: false, message: `Folder workspace ${target.projectId} has no workspace id.` }
      }
      return { ok: true, worktreeId: existingWorktreeId }
    }
    if (policy !== 'isolated') {
      if (existingWorktreeId.length > 0) {
        return { ok: true, worktreeId: existingWorktreeId }
      }
      const pending = inflight.get(input.scopeKey)
      if (pending !== undefined) {
        return pending
      }
      const created = provision(input).finally(() => {
        if (inflight.get(input.scopeKey) === created) {
          inflight.delete(input.scopeKey)
        }
      })
      inflight.set(input.scopeKey, created)
      return created
    }
    return provision(input)
  }
  return { ensureWorktree }
}
