import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { errorMessage } from '../../shared/errors/error-message'
import { TRIAD_GROUP_SCHEMA_VERSION } from '../../shared/triad-studio/triad-group-contract'
import { triadFail } from '../../shared/triad-studio/triad-guards'
import type { TriadGuardResult } from '../../shared/triad-studio/triad-types'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { agentLaunchSurfaceFactory } from '../runtime/rpc/methods/agent-launch/agent-launch-surfaces'
import { listInstalledWorkspaceAgents } from '../runtime/rpc/methods/preflight/installed-agents'
import { mainProcessState } from '../startup/main-process-state'
import { createTriadAutonomyAgentRunner } from './triad-autonomy-agent-runner'
import { createTriadPostMergeVerifier } from './triad-autonomy-post-merge-verifier'
import type { TriadAutonomyProposal } from './triad-autonomy-role-policy'
import { getSharedTriadGroupStore, type TriadGroupStore } from './triad-group-store'
import { resolveTriadProjectWorktreeTarget } from './triad-project-worktree-target'

const ok = <T>(value: T) => ({ ok: true as const, value })
const EPH = 'triad-autonomy'
const EPH_META = { tier: 't1-duo' as const, templateId: EPH, status: 'completed' as const }
const WT_NEW = { nameWasGenerated: true, wslUserAct: true } as const
const WT_RM = { force: true, waitForBackgroundRemoval: true } as const
const DIFF_GIT = { program: 'git', args: ['diff', '--stat', 'HEAD'] }
const DIFF_OPT = { timeoutMs: 10_000, maxOutputBytes: 65_536, terminationBarrier: true }
const getRt = () => mainProcessState.core.runtime
const listWts = async () => (await getRt()?.listManagedWorktrees(undefined, 1e9))?.worktrees ?? []
const findBase = (id: string) => {
  const rt = getRt()
  const p = rt?.listRepos().find((r) => r.id === id)?.path
  return p ?? rt?.listFolderWorkspaces().find((f) => f.id === id)?.folderPath ?? null
}
const wtBy = async (fn: (w: Awaited<ReturnType<typeof listWts>>[number]) => boolean) =>
  (await listWts()).find(fn)?.path ?? null

const runRt = <T>(code: string, fn: (rt: NonNullable<ReturnType<typeof getRt>>) => Promise<T>) => {
  const rt = getRt()
  return rt
    ? fn(rt).then(ok, (e: unknown) => triadFail(code, errorMessage(e)))
    : Promise.resolve(triadFail('runtime_unavailable', 'Orca runtime is not ready.'))
}

type CreatedWt = TriadGuardResult<{ worktreeId: string; branch?: string }>
export type TriadEphemeralGroupOpsDeps = {
  readonly groupStore: Pick<TriadGroupStore, 'saveGroup' | 'deleteGroup'> &
    Partial<Pick<TriadGroupStore, 'loadGroups'>>
  readonly createWorktree: (pid: string, gid: string) => Promise<CreatedWt>
  readonly removeWorktree: (worktreeId: string) => Promise<TriadGuardResult>
  readonly waitForWorktreeIdle?: (worktreeId: string) => Promise<void>
  readonly now?: () => number
}

const isAlreadyGone = (r: TriadGuardResult): boolean =>
  !r.ok && (r.code === 'selector_not_found' || r.message === 'selector_not_found')

export function createEphemeralAutonomyGroupOps(deps: TriadEphemeralGroupOpsDeps) {
  const owned = new Map<string, { pid: string; wt: string | null }>()
  const removedWts = new Set<string>()
  const clashErr = (id: string) =>
    triadFail('autonomy_group_id_collision', `Group "${id}" already exists.`)
  const readGroups = async (p?: string) => {
    const ls = await deps.groupStore.loadGroups?.(p)
    return ls && !ls.ok
      ? triadFail('autonomy_group_store_unreadable', ls.warnings.join('; '))
      : ok(ls?.groups ?? [])
  }
  const checkClash = async (gid: string) => {
    const ls = await readGroups()
    return !ls.ok ? ls : ls.value.some((g) => g.id === gid) ? clashErr(gid) : null
  }
  const rmWt = async (w: string): Promise<TriadGuardResult> => {
    const r = await deps.removeWorktree(w).catch(() => triadFail('rm_err', 'failed'))
    return isAlreadyGone(r) ? { ok: true } : r
  }
  const teardownWorktree = async (wt: string, gid?: string): Promise<TriadGuardResult> => {
    await deps.waitForWorktreeIdle?.(wt).catch(() => undefined)
    const rm = removedWts.has(wt) ? ok(null) : await rmWt(wt)
    if (!rm.ok) {
      return rm
    }
    removedWts.add(wt)
    const ls = gid && !owned.has(gid) ? await readGroups() : ok([])
    if (!ls.ok) {
      return ls
    }
    const hit =
      owned.has(gid ?? '') ||
      ls.value.some((g) => g.id === gid && g.templateId === EPH && g.pinnedWorktreeId === wt)
    if (gid && hit) {
      const deleted = await deps.groupStore.deleteGroup(gid)
      if (!deleted.ok) {
        return deleted
      }
      owned.delete(gid)
    }
    removedWts.delete(wt)
    return { ok: true as const }
  }
  return {
    provisionWorktree: async (pid: string, gid: string, prop?: TriadAutonomyProposal) => {
      if (owned.has(gid)) {
        return clashErr(gid)
      }
      owned.set(gid, { pid, wt: null })
      let wtId: string | null = null
      let committed = false
      try {
        const created = (await checkClash(gid)) ?? (await deps.createWorktree(pid, gid))
        if (!created.ok) {
          return created
        }
        wtId = created.value.worktreeId
        owned.set(gid, { pid, wt: wtId })
        const ts = deps.now?.() ?? Date.now()
        const saved =
          (await checkClash(gid)) ??
          (await deps.groupStore.saveGroup({
            version: TRIAD_GROUP_SCHEMA_VERSION,
            ...EPH_META,
            id: gid,
            projectId: pid,
            title: `Autonomy: ${gid}`,
            goal: prop?.goal.trim() || gid,
            runId: `triad-auto-${gid}`,
            pinnedWorktreeId: wtId,
            ...(created.value.branch ? { branchName: created.value.branch } : {}),
            ...(prop?.allowedPaths?.length ? { allowedPaths: [...prop.allowedPaths] } : {}),
            createdAt: ts,
            updatedAt: ts
          }))
        return saved.ok ? ((committed = true), ok({ worktreeId: wtId })) : saved
      } finally {
        if (!committed && (!wtId || (await rmWt(wtId)).ok)) {
          owned.delete(gid)
        }
      }
    },
    teardownWorktree,
    cleanupStaleEphemeralGroups: async (pid: string): Promise<TriadGuardResult> => {
      const ls = await readGroups(pid)
      if (!ls.ok) {
        return ls
      }
      const todo = new Map<string, string | null>()
      ls.value.forEach(
        (g) =>
          g.projectId === pid && g.templateId === EPH && todo.set(g.id, g.pinnedWorktreeId ?? null)
      )
      owned.forEach((m, id) => m.pid === pid && !todo.has(id) && todo.set(id, m.wt))
      for (const [id, wt] of todo) {
        const r = wt ? await teardownWorktree(wt, id) : await deps.groupStore.deleteGroup(id)
        if (!r.ok) {
          return r
        }
        owned.delete(id)
      }
      return { ok: true }
    }
  }
}

async function readWtDiff(id: string): Promise<string | null> {
  const cwd = id.startsWith('folder:') ? findBase(id.slice(7)) : await wtBy((w) => w.id === id)
  const spec = cwd && { ...DIFF_GIT, ...DIFF_OPT, cwd, detached: process.platform !== 'win32' }
  const r = spec ? await runProcess(spec, 'tail').catch(() => null) : null
  return r && !r.timedOut && r.code === 0 ? r.stdout.trim() || null : null
}

async function readAssistant(sid: string): Promise<string | null> {
  const es = (await getStructuredAgentSessionHost()?.reads.agentReadPage(sid, 10))?.entries
  const h = es?.findLast((e) => e.kind === 'message' && e.role === 'assistant' && e.text.trim())
  return h?.kind === 'message' ? h.text : null
}

async function resolveShared(pid: string): Promise<string | null> {
  const rt = getRt()
  return rt
    ? (resolveTriadProjectWorktreeTarget({
        hintProjectId: pid,
        worktrees: await listWts(),
        repos: rt.listRepos(),
        folderWorkspaces: rt.listFolderWorkspaces()
      })?.worktreeId ?? null)
    : null
}

const createWorktree = (pid: string, gid: string): Promise<CreatedWt> =>
  runRt('autonomy_worktree_failed', async (rt) => {
    const req = { repoSelector: `id:${pid}`, name: `triad-auto-${gid}`, ...WT_NEW }
    const w = (await rt.createManagedWorktree(req)).worktree
    return { worktreeId: w.id, ...(w.branch ? { branch: w.branch } : {}) }
  })

const removeWorktree = (id: string): Promise<TriadGuardResult> =>
  runRt('autonomy_teardown_failed', (rt) => rt.removeManagedWorktree(`id:${id}`, WT_RM)).then((r) =>
    r.ok ? { ok: true } : r
  )

export function createWorktreeCloseTracker(graceMs = 5_000) {
  const m = new Map<string, Promise<unknown>>()
  return {
    trackPendingClose: (k: string, d: Promise<unknown>) => {
      let t: ReturnType<typeof setTimeout> | undefined
      const cap = new Promise<void>((r) => void (t = setTimeout(r, graceMs)))
      const b = Promise.race([d, cap]).finally(() => clearTimeout(t))
      const p = Promise.allSettled([m.get(k) ?? Promise.resolve(), b]).finally(
        () => m.get(k) === p && m.delete(k)
      )
      m.set(k, p)
    },
    waitForWorktreeIdle: (k: string) => (m.get(k) ?? Promise.resolve()).then(() => undefined)
  }
}

export async function createDefaultTriadAutonomyLiveDeps(
  emitDelta?: (input: { sessionId: string; text: string }) => void
) {
  const dir = (await import('electron')).app.getPath('userData')
  const groupStore = getSharedTriadGroupStore(join(dir, 'triad-groups.json'))
  const ep = { groupStore, createWorktree, removeWorktree, ...createWorktreeCloseTracker() }
  return {
    ...createEphemeralAutonomyGroupOps(ep),
    readInstalledAgents: async () => {
      const rt = getRt()
      return rt ? listInstalledWorkspaceAgents(rt, {}).catch(() => []) : []
    },
    resolveTargetPath: async (p: string, b: string | null) =>
      b === null ? findBase(p) : wtBy((w) => w.repoId === p && w.branch === b),
    verifyPostMerge: createTriadPostMergeVerifier(),
    runAgent: createTriadAutonomyAgentRunner({
      getDeliveryRuntime: getRt,
      getSessionHost: getStructuredAgentSessionHost,
      createSurfaceFactory: (id) => {
        const rt = getRt()
        return rt ? agentLaunchSurfaceFactory({ runtime: rt }, id, 'triad-studio') : null
      },
      resolveSharedWorktreeId: resolveShared,
      readLatestAssistantText: readAssistant,
      readWorktreeDiffStat: readWtDiff,
      trackPendingClose: ep.trackPendingClose,
      ...(emitDelta ? { emitDelta } : {})
    })
  }
}
