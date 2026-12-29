import { globsOverlap, normalizeScopePath, hasTraversalSegment } from './triad-write-scope-match'

export type TriadWriteScopeGroup = {
  readonly id: string
  readonly allowedPaths: readonly string[]
  readonly worktreeId?: string
  readonly sharedWorktree?: boolean
}

export type TriadWriteScopeInput = {
  readonly groups: readonly TriadWriteScopeGroup[]
  readonly sharedWorktreeGuardActive?: boolean
}

export type TriadWriteScopeConflict = {
  readonly kind: 'scope-overlap' | 'shared-high-risk'
  readonly groupIds: string[]
  readonly paths: string[]
  readonly message: string
}

export type TriadWriteScopeCheckResult = {
  readonly ok: boolean
  readonly conflicts: TriadWriteScopeConflict[]
  readonly lockfileWarnings: string[]
  readonly sharedGuardConflict: boolean
}

export type TriadHostBuildSemaphore = {
  readonly run: <T>(task: () => Promise<T> | T) => Promise<T>
}

const LOCKFILES = [
  'pnpm-lock.yaml',
  'package-lock.json',
  'yarn.lock',
  'bun.lock',
  'bun.lockb'
] as const
const AGENTS_SCOPE = '**/AGENTS.md'
const SHARED_SCOPE = 'src/shared/**'

function partitionScopes(group: TriadWriteScopeGroup): {
  scopes: string[]
  traversal: string[]
} {
  const normalized = group.allowedPaths
    .map((item) => normalizeScopePath(item))
    .filter((item) => item.length > 0)
  const traversal = normalized.filter((item) => hasTraversalSegment(item))
  const safe = normalized.filter((item) => !hasTraversalSegment(item))
  return { scopes: safe.length > 0 ? safe : ['**'], traversal }
}

function collectTraversalConflict(
  group: TriadWriteScopeGroup,
  traversal: readonly string[],
  conflicts: TriadWriteScopeConflict[]
): void {
  if (traversal.length === 0) {
    return
  }
  conflicts.push({
    kind: 'shared-high-risk',
    groupIds: [group.id],
    paths: [...traversal],
    message: `Group ${group.id} scope escapes workspace root: ${traversal.join(', ')}.`
  })
}

function touchesAgentsScope(scope: string): boolean {
  const agentTarget = scope.includes('*') || scope === 'AGENTS.md' || scope.endsWith('/AGENTS.md')
  return agentTarget && globsOverlap(scope, AGENTS_SCOPE)
}

function checkHighRiskScopes(
  group: TriadWriteScopeGroup,
  scopes: readonly string[],
  conflicts: TriadWriteScopeConflict[],
  lockfileWarnings: string[]
): void {
  for (const scope of scopes) {
    for (const lockfile of LOCKFILES) {
      if (globsOverlap(scope, lockfile)) {
        lockfileWarnings.push(`Group ${group.id} scope ${scope} includes ${lockfile}.`)
      }
    }
    const risky: string[] = []
    if (touchesAgentsScope(scope)) {
      risky.push('AGENTS.md', AGENTS_SCOPE)
    }
    if (globsOverlap(scope, SHARED_SCOPE)) {
      risky.push(SHARED_SCOPE)
    }
    if (risky.length > 0) {
      conflicts.push({
        kind: 'shared-high-risk',
        groupIds: [group.id],
        paths: risky,
        message: `Group ${group.id} scope ${scope} touches shared high-risk path(s).`
      })
    }
  }
}

export function checkDisjointWriteScopes(input: TriadWriteScopeInput): TriadWriteScopeCheckResult {
  const conflicts: TriadWriteScopeConflict[] = []
  const lockfileWarnings: string[] = []
  const scopesByGroup = input.groups.map((group) => ({ group, ...partitionScopes(group) }))
  for (let i = 0; i < scopesByGroup.length; i++) {
    for (let j = i + 1; j < scopesByGroup.length; j++) {
      const left = scopesByGroup[i]
      const right = scopesByGroup[j]
      if (!left || !right) {
        continue
      }
      let pair: [string, string] | null = null
      for (const a of left.scopes) {
        for (const b of right.scopes) {
          if (pair === null && globsOverlap(a, b)) {
            pair = [a, b]
          }
        }
      }
      if (pair !== null) {
        conflicts.push({
          kind: 'scope-overlap',
          groupIds: [left.group.id, right.group.id],
          paths: pair,
          message: `Parallel groups ${left.group.id} and ${right.group.id} overlap: ${pair[0]} / ${pair[1]}.`
        })
      }
    }
  }
  for (const { group, scopes, traversal } of scopesByGroup) {
    collectTraversalConflict(group, traversal, conflicts)
    checkHighRiskScopes(group, scopes, conflicts, lockfileWarnings)
  }
  const seenWorktrees = new Set<string>()
  let sharedGuardConflict = input.sharedWorktreeGuardActive === true
  for (const group of input.groups) {
    if (group.sharedWorktree === true) {
      sharedGuardConflict = true
    }
    const worktreeId = group.worktreeId?.trim() ?? ''
    if (worktreeId.length === 0) {
      continue
    }
    if (seenWorktrees.has(worktreeId)) {
      sharedGuardConflict = true
    }
    seenWorktrees.add(worktreeId)
  }
  return {
    ok: conflicts.length === 0 && lockfileWarnings.length === 0 && !sharedGuardConflict,
    conflicts,
    lockfileWarnings,
    sharedGuardConflict
  }
}

export function createHostBuildSemaphore(maxConcurrent = 1): TriadHostBuildSemaphore {
  const limit =
    typeof maxConcurrent === 'number' && Number.isFinite(maxConcurrent)
      ? Math.max(1, Math.trunc(maxConcurrent))
      : 1
  let active = 0
  const waiters: (() => void)[] = []
  const pump = (): void => {
    while (active < limit && waiters.length > 0) {
      active += 1
      waiters.shift()?.()
    }
  }
  const run = async <T>(task: () => Promise<T> | T): Promise<T> => {
    await new Promise<void>((resolve) => {
      waiters.push(resolve)
      pump()
    })
    try {
      return await task()
    } finally {
      active -= 1
      pump()
    }
  }
  return { run }
}
