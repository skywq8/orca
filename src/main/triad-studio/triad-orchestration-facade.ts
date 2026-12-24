import { randomUUID } from 'node:crypto'
import {
  createDefaultTriadConfig,
  parseTriadPersistedConfig
} from '../../shared/triad-studio/triad-config-codec'
import {
  validateTriadCleanupWorktreeInput,
  validateTriadStartArenaInput
} from '../../shared/triad-studio/triad-ipc-guard'
import {
  approvePipelineDecisionGate,
  cancelTriadRun,
  createArenaRun,
  createPipelineRun,
  selectArenaWinner
} from '../../shared/triad-studio/triad-orchestration-state'
import type {
  TriadApproveGateInput,
  TriadCleanupArenaWorktreesInput,
  TriadCleanupArenaWorktreesResult,
  TriadConfigDiagnostics,
  TriadEventFrame,
  TriadGuardResult,
  TriadOpenInOrcaInput,
  TriadPersistedConfig,
  TriadRunRecord,
  TriadSelectArenaWinnerInput,
  TriadSnapshot,
  TriadStartArenaInput,
  TriadStartPipelineInput
} from '../../shared/triad-studio/triad-types'
import type { TriadConfigStore } from './triad-config-store'
import { normalizeDetectedAgents } from './triad-launch-options'
import {
  errorMessage,
  fail,
  provisionTriadCompetitors,
  rollbackTriadProvisionedCompetitors,
  stopActiveTriadSessions,
  type TriadOrchestrationAdapter,
  type TriadProvisionWorktreeInput,
  type TriadProvisionWorktreeResult
} from './triad-runtime-adapter'

export type { TriadOrchestrationAdapter, TriadProvisionWorktreeInput, TriadProvisionWorktreeResult }

const withRun = async <T>(
  getRun: (id: string) => Promise<TriadGuardResult<TriadRunRecord>>,
  id: string,
  fn: (run: TriadRunRecord) => TriadGuardResult<T> | Promise<TriadGuardResult<T>>
): Promise<TriadGuardResult<T>> => {
  const found = await getRun(id)
  return found.ok ? fn(found.value) : found
}

export type TriadOrchestrationFacade = ReturnType<typeof createTriadOrchestrationFacade>

export function createTriadOrchestrationFacade(options: {
  configStore: TriadConfigStore
  adapter: TriadOrchestrationAdapter
  emitEvent: (frame: TriadEventFrame) => void
}) {
  const { configStore, adapter, emitEvent } = options
  const now = (): number => adapter.now?.() ?? Date.now()
  let seq = 0
  let loaded = false
  let config: TriadPersistedConfig = createDefaultTriadConfig()
  let diagnostics: TriadConfigDiagnostics = { loadFailed: false, warnings: [] }
  const runs = new Map<string, TriadRunRecord>()
  let activeRunId: string | null = null
  let loadingPromise: Promise<void> | null = null
  let cachedAgents: { at: number; agents: string[] } | null = null
  let detectPromise: Promise<string[]> | null = null
  const activeCleanups = new Set<string>()

  const load = async (): Promise<void> => {
    if (loaded && !diagnostics.loadFailed) {
      return
    }
    if (!loadingPromise) {
      loadingPromise = (async () => {
        try {
          const loadedConfig = await configStore.load()
          config = loadedConfig.config
          diagnostics = { loadFailed: !loadedConfig.ok, warnings: [...loadedConfig.warnings] }
          loaded = true
        } finally {
          loadingPromise = null
        }
      })()
    }
    await loadingPromise
  }
  const upsert = (run: TriadRunRecord): TriadGuardResult<TriadRunRecord> => {
    runs.set(run.id, run)
    activeRunId = run.id
    seq += 1
    emitEvent({ kind: 'run-upserted', seq, timestamp: run.updatedAt, run })
    return { ok: true, value: run }
  }
  const getRun = async (id: string): Promise<TriadGuardResult<TriadRunRecord>> => {
    await load()
    const current = runs.get(id)
    return current ? { ok: true, value: current } : fail('run_not_found', `Run ${id} not found.`)
  }

  return {
    async getSnapshot(): Promise<TriadSnapshot> {
      await load()
      if (cachedAgents === null || now() - cachedAgents.at >= 10_000) {
        detectPromise ??= adapter.detectAgents().finally(() => (detectPromise = null))
        const agents = await detectPromise.catch(() => null)
        cachedAgents = agents === null ? null : { at: now(), agents }
      }
      return {
        seq,
        config,
        runs: Array.from(runs.values()),
        activeRunId,
        detectedAgents: normalizeDetectedAgents(cachedAgents === null ? [] : cachedAgents.agents),
        configDiagnostics: { ...diagnostics, warnings: [...diagnostics.warnings] }
      }
    },
    async saveConfig(
      nextConfig: TriadPersistedConfig
    ): Promise<TriadGuardResult<TriadPersistedConfig>> {
      await load()
      const parsed = parseTriadPersistedConfig(nextConfig)
      if (!parsed.ok) {
        return fail('invalid_config', parsed.warnings.join('; ') || 'Invalid Triad config.')
      }
      if (diagnostics.loadFailed) {
        const warnings = diagnostics.warnings.join('; ')
        return fail('config_load_failed', warnings || 'Triad config could not be loaded.')
      }
      try {
        config = await configStore.save(parsed.config)
        diagnostics = { loadFailed: false, warnings: [...parsed.warnings] }
        seq += 1
        emitEvent({
          kind: 'config-updated',
          seq,
          timestamp: now(),
          config,
          configDiagnostics: { loadFailed: false, warnings: [...parsed.warnings] }
        })
        return { ok: true, value: config }
      } catch (err) {
        return fail('config_save_failed', errorMessage(err))
      }
    },
    async startPipeline(input: TriadStartPipelineInput): Promise<TriadGuardResult<TriadRunRecord>> {
      await load()
      const projectId = input.projectId.trim()
      const prompt = input.prompt.trim()
      if (!projectId) {
        return fail('empty_project_id', 'Pipeline project id must not be empty.')
      }
      if (!prompt) {
        return fail('empty_prompt', 'Pipeline prompt must not be empty.')
      }
      try {
        return upsert(
          createPipelineRun({
            id: randomUUID(),
            projectId,
            workspaceKind: input.workspaceKind,
            prompt,
            flowMode: input.flowMode ?? config.flowMode,
            roles: {
              coordinator: input.rolesOverride?.coordinator ?? config.roles.coordinator,
              executor: input.rolesOverride?.executor ?? config.roles.executor,
              advisor: input.rolesOverride?.advisor ?? config.roles.advisor
            },
            now: now()
          })
        )
      } catch (err) {
        return fail('pipeline_create_failed', errorMessage(err))
      }
    },
    async approveGate(input: TriadApproveGateInput): Promise<TriadGuardResult<TriadRunRecord>> {
      return withRun(getRun, input.runId, (run) => {
        const next = approvePipelineDecisionGate(run, input.role, now())
        return next.ok ? upsert(next.run) : next
      })
    },
    async startArena(input: TriadStartArenaInput): Promise<TriadGuardResult<TriadRunRecord>> {
      await load()
      const check = validateTriadStartArenaInput(input)
      if (!check.ok) {
        return check
      }
      const runId = randomUUID()
      const projectId = input.projectId.trim()
      const prov = await provisionTriadCompetitors(adapter, runId, projectId, input.competitors)
      if (!prov.ok) {
        return prov
      }
      const next = createArenaRun({
        id: runId,
        projectId,
        workspaceKind: input.workspaceKind,
        prompt: input.prompt.trim(),
        competitors: prov.value.entries,
        now: now()
      })
      if (!next.ok) {
        const report = await rollbackTriadProvisionedCompetitors(adapter, prov.value.targets)
        if (report.ok) {
          return next
        }
        const details = report.errors
          .map((error) => `${error.stage} ${error.target}: ${error.code} (${error.message})`)
          .join('; ')
        return { ...next, message: `${next.message} Rollback failures: ${details}` }
      }
      return upsert(next.run)
    },
    async selectArenaWinner(
      input: TriadSelectArenaWinnerInput
    ): Promise<TriadGuardResult<TriadRunRecord>> {
      return withRun(getRun, input.runId, async (run) => {
        if (run.mode === 'arena' && run.status === 'completed') {
          return fail('run_already_completed', `Arena run ${run.id} is already completed.`)
        }
        const id = input.competitorId
        const next = selectArenaWinner(run, id, now())
        if (!next.ok) {
          return next
        }
        const stopped = await stopActiveTriadSessions(adapter, run, { excludeCompetitorId: id })
        return stopped.ok ? upsert(next.run) : stopped
      })
    },
    async cleanupArenaWorktrees(
      input: TriadCleanupArenaWorktreesInput
    ): Promise<TriadCleanupArenaWorktreesResult> {
      const runId = input.runId.trim()
      if (activeCleanups.has(runId)) {
        return fail(
          'cleanup_already_running',
          `Worktree cleanup is already running for run ${runId}.`
        )
      }
      activeCleanups.add(runId)
      try {
        await load()
        const run = runs.get(runId)
        if (!run) {
          return fail('run_not_found', `Run ${runId} not found.`)
        }
        const check = validateTriadCleanupWorktreeInput({ ...input, runId }, run)
        if (!check.ok) {
          return check
        }
        const removedIds: string[] = []
        const clearCleanupEligible = (): void => {
          if (!run.competitors || removedIds.length === 0) {
            return
          }
          const removedSet = new Set(removedIds)
          const competitors = run.competitors.map((c) =>
            removedSet.has(c.worktreeId.trim()) ? { ...c, cleanupEligible: false } : c
          )
          upsert({ ...run, competitors, updatedAt: now() })
        }
        for (const worktreeId of check.value.worktreeIds) {
          let res: TriadGuardResult
          try {
            res = await adapter.removeWorktree(worktreeId)
          } catch (err) {
            res = fail('worktree_remove_failed', errorMessage(err))
          }
          if (!res.ok) {
            clearCleanupEligible()
            return { ...res, removedWorktreeIds: [...removedIds] }
          }
          removedIds.push(worktreeId)
        }
        clearCleanupEligible()
        return { ok: true, removedWorktreeIds: removedIds }
      } finally {
        activeCleanups.delete(runId)
      }
    },
    async cancelRun(runId: string): Promise<TriadGuardResult<TriadRunRecord>> {
      return withRun(getRun, runId, async (run) => {
        const next = cancelTriadRun(run, now())
        if (!next.ok) {
          return next
        }
        const stopped = await stopActiveTriadSessions(adapter, run)
        return stopped.ok ? upsert(next.run) : stopped
      })
    },
    async openInOrca(input: TriadOpenInOrcaInput): Promise<TriadGuardResult> {
      await load()
      const worktreeId = input.worktreeId.trim()
      if (!worktreeId) {
        return fail('empty_worktree_id', 'Worktree id must not be empty.')
      }
      return adapter.openInOrca(worktreeId)
    }
  }
}
