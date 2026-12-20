import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type {
  TriadGuardResult,
  TriadRunRecord,
  TriadStartArenaInput
} from '../../shared/triad-studio/triad-types'

export type TriadProvisionWorktreeInput = {
  projectId: string
  name: string
  competitorId: string
  slot: number
  agent: string
}

export type TriadProvisionWorktreeResult = {
  competitorId: string
  worktreeId: string
  branch?: string
  sessionId?: string
}

export type TriadOrchestrationAdapter = {
  provisionWorktree: (
    input: TriadProvisionWorktreeInput
  ) => Promise<TriadGuardResult<TriadProvisionWorktreeResult>>
  removeWorktree: (worktreeId: string) => Promise<TriadGuardResult>
  stopSession: (sessionId: string) => Promise<TriadGuardResult>
  openInOrca: (worktreeId: string) => Promise<TriadGuardResult>
  detectAgents: () => Promise<string[]>
  now?: () => number
}

export const errorMessage = (err: unknown): string =>
  err instanceof Error ? err.message : String(err)

export const fail = (code: string, message: string): TriadGuardResult<never> => ({
  ok: false,
  code,
  message
})

export type ProvisionedEntry = {
  id: string
  agent: string
  worktreeId: string
  branch?: string
  sessionId?: string
}

export type TriadRollbackTarget = {
  worktreeId: string
  sessionId?: string
}

export type TriadRollbackError = {
  stage: 'stop' | 'remove'
  target: string
  code: string
  message: string
}

export type TriadRollbackReport = { ok: boolean; errors: TriadRollbackError[] }

export async function rollbackTriadProvisionedCompetitors(
  adapter: TriadOrchestrationAdapter,
  targets: readonly TriadRollbackTarget[]
): Promise<TriadRollbackReport> {
  const errors: TriadRollbackError[] = []
  const seenSessions = new Set<string>()
  const seenWorktrees = new Set<string>()
  for (let i = targets.length - 1; i >= 0; i--) {
    const sid = targets[i].sessionId?.trim()
    if (!sid || seenSessions.has(sid)) {
      continue
    }
    seenSessions.add(sid)
    try {
      const stopped = await adapter.stopSession(sid)
      if (!stopped.ok) {
        errors.push({ stage: 'stop', target: sid, code: stopped.code, message: stopped.message })
      }
    } catch (err) {
      const code = 'session_stop_failed'
      errors.push({ stage: 'stop', target: sid, code, message: errorMessage(err) })
    }
  }
  for (let i = targets.length - 1; i >= 0; i--) {
    const wt = targets[i].worktreeId.trim()
    if (!wt || seenWorktrees.has(wt)) {
      continue
    }
    seenWorktrees.add(wt)
    try {
      const removed = await adapter.removeWorktree(wt)
      if (!removed.ok) {
        errors.push({ stage: 'remove', target: wt, code: removed.code, message: removed.message })
      }
    } catch (err) {
      const code = 'worktree_remove_failed'
      errors.push({ stage: 'remove', target: wt, code, message: errorMessage(err) })
    }
  }
  return { ok: errors.length === 0, errors }
}

export async function provisionTriadCompetitors(
  adapter: TriadOrchestrationAdapter,
  runId: string,
  projectId: string,
  specs: TriadStartArenaInput['competitors']
): Promise<TriadGuardResult<{ entries: ProvisionedEntry[]; targets: TriadRollbackTarget[] }>> {
  const entries: ProvisionedEntry[] = []
  const targets: TriadRollbackTarget[] = []
  const seenIds = new Set<string>()
  const seenWts = new Set<string>()
  const abort = async (err: TriadGuardResult<never>) => {
    await rollbackTriadProvisionedCompetitors(adapter, targets)
    return err
  }
  for (let i = 0; i < specs.length; i++) {
    const slot = i + 1
    const agent = specs[i].agent.trim()
    let res: TriadGuardResult<TriadProvisionWorktreeResult>
    try {
      res = await adapter.provisionWorktree({
        projectId,
        name: `triad-arena-${runId.slice(0, 8)}-${slot}`,
        competitorId: `${runId}-slot-${slot}`,
        slot,
        agent
      })
    } catch (err) {
      return abort(fail('worktree_provision_failed', errorMessage(err)))
    }
    if (!res.ok) {
      return abort(res)
    }
    const id = res.value.competitorId.trim()
    const wt = res.value.worktreeId.trim()
    const sid = res.value.sessionId?.trim()
    if (wt || sid) {
      targets.push({ worktreeId: wt, ...(sid ? { sessionId: sid } : {}) })
    }
    if (!id || !wt) {
      return abort(fail('invalid_provision_result', 'Provisioned competitor/worktree id is empty.'))
    }
    if (seenIds.has(id) || seenWts.has(wt)) {
      const code = seenIds.has(id) ? 'duplicate_competitor_id' : 'duplicate_worktree_slot'
      return abort(fail(code, `Duplicate arena identifier: ${seenIds.has(id) ? id : wt}.`))
    }
    seenIds.add(id)
    seenWts.add(wt)
    const { branch } = res.value
    entries.push({
      id,
      agent,
      worktreeId: wt,
      ...(branch !== undefined ? { branch } : {}),
      ...(sid ? { sessionId: sid } : {})
    })
  }
  return { ok: true, value: { entries, targets } }
}

export async function stopActiveTriadSessions(
  adapter: TriadOrchestrationAdapter,
  run: TriadRunRecord,
  options: { excludeCompetitorId?: string } = {}
): Promise<TriadGuardResult> {
  const losers = (run.competitors ?? []).filter((c) => c.id !== options.excludeCompetitorId)
  for (const item of [...(run.stages ?? []), ...losers]) {
    const sid = item.status === 'running' ? item.sessionId?.trim() : undefined
    if (!sid) {
      continue
    }
    try {
      const stopped = await adapter.stopSession(sid)
      if (!stopped.ok) {
        return stopped
      }
    } catch (err) {
      return { ok: false, code: 'session_stop_failed', message: errorMessage(err) }
    }
  }
  return { ok: true }
}

export type TriadRuntimeSurface = Pick<
  OrcaRuntimeService,
  'createManagedWorktree' | 'removeManagedWorktree' | 'activateManagedWorktree'
>

export type TriadSessionHostSurface = {
  close: (sessionId: string, reason: 'user-close') => Promise<unknown>
}

export type TriadRuntimeAdapterDeps = {
  getRuntime: () => TriadRuntimeSurface | null
  getSessionHost: () => TriadSessionHostSurface | null
  listInstalledAgents: (runtime: TriadRuntimeSurface) => Promise<unknown>
  now?: () => number
}

function runtimeUnavailable(): TriadGuardResult<never> {
  return {
    ok: false,
    code: 'runtime_unavailable',
    message: 'Orca runtime is not ready.'
  }
}

function extractAgentNames(raw: unknown): string[] {
  const candidates = Array.isArray(raw)
    ? raw
    : raw !== null && typeof raw === 'object' && 'agents' in raw && Array.isArray(raw.agents)
      ? raw.agents
      : []
  const agents: string[] = []
  for (const entry of candidates) {
    if (typeof entry === 'string' && entry.trim().length > 0) {
      agents.push(entry.trim())
    }
  }
  return agents
}

export function createTriadRuntimeAdapter(
  deps: TriadRuntimeAdapterDeps
): TriadOrchestrationAdapter {
  return {
    async provisionWorktree(
      input: TriadProvisionWorktreeInput
    ): Promise<TriadGuardResult<TriadProvisionWorktreeResult>> {
      const runtime = deps.getRuntime()
      if (!runtime) {
        return runtimeUnavailable()
      }
      try {
        const result = await runtime.createManagedWorktree({
          repoSelector: `id:${input.projectId}`,
          name: input.name,
          nameWasGenerated: true,
          wslUserAct: true
        })
        return {
          ok: true,
          value: {
            competitorId: input.competitorId,
            worktreeId: result.worktree.id,
            ...(result.worktree.branch !== undefined ? { branch: result.worktree.branch } : {})
          }
        }
      } catch (error) {
        return fail('worktree_provision_failed', errorMessage(error))
      }
    },

    async removeWorktree(worktreeId: string): Promise<TriadGuardResult> {
      const runtime = deps.getRuntime()
      if (!runtime) {
        return runtimeUnavailable()
      }
      try {
        await runtime.removeManagedWorktree(`id:${worktreeId}`, {
          force: true,
          waitForBackgroundRemoval: true
        })
        return { ok: true }
      } catch (error) {
        return fail('worktree_remove_failed', errorMessage(error))
      }
    },

    async stopSession(sessionId: string): Promise<TriadGuardResult> {
      const host = deps.getSessionHost()
      if (!host) {
        return runtimeUnavailable()
      }
      try {
        await host.close(sessionId, 'user-close')
        return { ok: true }
      } catch (error) {
        return fail('session_stop_failed', errorMessage(error))
      }
    },

    async openInOrca(worktreeId: string): Promise<TriadGuardResult> {
      const runtime = deps.getRuntime()
      if (!runtime) {
        return runtimeUnavailable()
      }
      try {
        await runtime.activateManagedWorktree(`id:${worktreeId}`, {
          notifyClients: true,
          navigation: 'host',
          reader: undefined
        })
        return { ok: true }
      } catch (error) {
        return fail('open_in_orca_failed', errorMessage(error))
      }
    },

    async detectAgents(): Promise<string[]> {
      const runtime = deps.getRuntime()
      if (!runtime) {
        return []
      }
      const raw = await deps.listInstalledAgents(runtime)
      return extractAgentNames(raw)
    },

    now: deps.now
  }
}
