import { describe, expect, it } from 'vitest'
import { createDefaultTriadConfig } from './triad-config-codec'
import {
  approvePipelineDecisionGate,
  cancelTriadRun,
  completePipelineStage,
  createArenaRun,
  createPipelineRun,
  reconcileSnapshotWithEvent,
  selectArenaWinner
} from './triad-orchestration-state'
import type { TriadRoleMap, TriadRunRecord, TriadSnapshot } from './triad-types'

const THREE_ROLES: TriadRoleMap = {
  coordinator: { agent: 'antigravity', enabled: true },
  executor: { agent: 'claude', enabled: true },
  advisor: { agent: 'codex', enabled: true }
}

describe('triad-orchestration-state', () => {
  it('throws when creating a pipeline run with zero enabled roles', () => {
    expect(() =>
      createPipelineRun({
        id: 'pipe-empty',
        projectId: 'proj-1',
        workspaceKind: 'git',
        prompt: 'noop',
        flowMode: 'semi-auto',
        roles: {
          coordinator: { agent: '', enabled: false },
          executor: { agent: 'claude', enabled: false },
          advisor: { agent: '   ', enabled: true }
        },
        now: 100
      })
    ).toThrow('at least one enabled role')
  })

  it('pauses on awaiting_gate in semi-auto mode and rejects invalid gate approvals', () => {
    const initial = createPipelineRun({
      id: 'pipe-1',
      projectId: 'proj-1',
      workspaceKind: 'git',
      prompt: 'ship feature',
      flowMode: 'semi-auto',
      roles: THREE_ROLES,
      now: 100
    })
    expect(initial.stages?.map((s) => s.status)).toEqual(['running', 'pending', 'pending'])

    const rejectedEarly = approvePipelineDecisionGate(initial, 'executor', 110)
    expect(rejectedEarly).toMatchObject({ ok: false, code: 'invalid_gate_state' })

    const afterCoord = completePipelineStage(initial, 'coordinator', 'completed', {
      now: 200,
      summary: 'plan ready'
    })
    expect(afterCoord.ok).toBe(true)
    if (!afterCoord.ok) {
      return
    }
    expect(afterCoord.run.status).toBe('awaiting_gate')
    expect(afterCoord.run.stages?.map((s) => s.status)).toEqual([
      'completed',
      'awaiting_gate',
      'pending'
    ])

    const approved = approvePipelineDecisionGate(afterCoord.run, 'executor', 250)
    expect(approved.ok).toBe(true)
    if (!approved.ok) {
      return
    }
    expect(approved.run.status).toBe('running')
    expect(approved.run.stages?.map((s) => s.status)).toEqual(['completed', 'running', 'pending'])
  })

  it('advances automatically to completion in full-auto mode', () => {
    const initial = createPipelineRun({
      id: 'pipe-auto',
      projectId: 'proj-1',
      workspaceKind: 'git',
      prompt: 'auto ship',
      flowMode: 'full-auto',
      roles: THREE_ROLES,
      now: 100
    })

    const step1 = completePipelineStage(initial, 'coordinator', 'completed', { now: 200 })
    expect(step1.ok).toBe(true)
    if (!step1.ok) {
      return
    }
    expect(step1.run.status).toBe('running')
    expect(step1.run.stages?.[1].status).toBe('running')

    const step2 = completePipelineStage(step1.run, 'executor', 'completed', { now: 300 })
    expect(step2.ok).toBe(true)
    if (!step2.ok) {
      return
    }
    expect(step2.run.status).toBe('running')
    expect(step2.run.stages?.[2].status).toBe('running')

    const step3 = completePipelineStage(step2.run, 'advisor', 'completed', { now: 400 })
    expect(step3.ok).toBe(true)
    if (!step3.ok) {
      return
    }
    expect(step3.run.status).toBe('completed')
    expect(step3.run.stages?.map((s) => s.status)).toEqual(['completed', 'completed', 'completed'])
  })

  it('cancels downstream stages and fails run when an active stage fails', () => {
    const initial = createPipelineRun({
      id: 'pipe-fail',
      projectId: 'proj-1',
      workspaceKind: 'git',
      prompt: 'fail test',
      flowMode: 'full-auto',
      roles: THREE_ROLES,
      now: 100
    })

    const afterCoord = completePipelineStage(initial, 'coordinator', 'completed', { now: 200 })
    expect(afterCoord.ok).toBe(true)
    if (!afterCoord.ok) {
      return
    }

    const afterExecFail = completePipelineStage(afterCoord.run, 'executor', 'failed', {
      now: 300,
      error: 'tests red'
    })
    expect(afterExecFail.ok).toBe(true)
    if (!afterExecFail.ok) {
      return
    }
    expect(afterExecFail.run.status).toBe('failed')
    expect(afterExecFail.run.stages?.map((s) => s.status)).toEqual([
      'completed',
      'failed',
      'cancelled'
    ])
  })

  it('cancels active pipeline/arena runs and rejects cancelling terminal runs', () => {
    const pipeline = createPipelineRun({
      id: 'pipe-cancel',
      projectId: 'proj-1',
      workspaceKind: 'git',
      prompt: 'cancel me',
      flowMode: 'semi-auto',
      roles: THREE_ROLES,
      now: 100
    })
    const gated = completePipelineStage(pipeline, 'coordinator', 'completed', { now: 150 })
    expect(gated.ok).toBe(true)
    if (!gated.ok) {
      return
    }
    const cancelledPipe = cancelTriadRun(gated.run, 200)
    expect(cancelledPipe.ok).toBe(true)
    if (!cancelledPipe.ok) {
      return
    }
    expect(cancelledPipe.run.status).toBe('cancelled')
    expect(cancelledPipe.run.stages?.map((s) => s.status)).toEqual([
      'completed',
      'cancelled',
      'cancelled'
    ])
    expect(cancelTriadRun(cancelledPipe.run, 210)).toMatchObject({
      ok: false,
      code: 'run_already_terminal'
    })

    const arena = createArenaRun({
      id: 'arena-cancel',
      projectId: 'proj-1',
      workspaceKind: 'git',
      prompt: 'race',
      competitors: [
        { id: 'c1', agent: 'claude', worktreeId: 'wt-1' },
        { id: 'c2', agent: 'codex', worktreeId: 'wt-2' }
      ],
      now: 100
    })
    expect(arena.ok).toBe(true)
    if (!arena.ok) {
      return
    }
    const cancelledArena = cancelTriadRun(arena.run, 300)
    expect(cancelledArena.ok).toBe(true)
    if (!cancelledArena.ok) {
      return
    }
    expect(cancelledArena.run.status).toBe('cancelled')
    expect(cancelledArena.run.competitors?.map((c) => c.status)).toEqual(['cancelled', 'cancelled'])
    expect(selectArenaWinner(cancelledArena.run, 'c1', 310)).toMatchObject({
      ok: false,
      code: 'run_not_selectable'
    })
  })

  it('enforces unique arena slots, blocks failed/cancelled winners, and marks losers eligible', () => {
    const duplicate = createArenaRun({
      id: 'arena-dup',
      projectId: 'proj-1',
      workspaceKind: 'git',
      prompt: 'race',
      competitors: [
        { id: 'c1', agent: 'claude', worktreeId: 'wt-same' },
        { id: 'c2', agent: 'codex', worktreeId: 'wt-same' }
      ],
      now: 100
    })
    expect(duplicate).toMatchObject({ ok: false, code: 'duplicate_worktree_slot' })

    const created = createArenaRun({
      id: 'arena-1',
      projectId: 'proj-1',
      workspaceKind: 'git',
      prompt: 'race',
      competitors: [
        { id: 'c1', agent: 'antigravity', worktreeId: 'wt-1', branch: 'triad/arena-1/1' },
        { id: 'c2', agent: 'claude', worktreeId: 'wt-2', branch: 'triad/arena-1/2' },
        { id: 'c3', agent: 'codex', worktreeId: 'wt-3', branch: 'triad/arena-1/3' }
      ],
      now: 100
    })
    expect(created.ok).toBe(true)
    if (!created.ok) {
      return
    }
    expect(created.run.competitors?.map((c) => c.slot)).toEqual([1, 2, 3])

    expect(selectArenaWinner(created.run, 'missing-id', 200)).toMatchObject({
      ok: false,
      code: 'competitor_not_found'
    })

    const failedCompRun: TriadRunRecord = {
      ...created.run,
      competitors: created.run.competitors?.map((c) =>
        c.id === 'c1' ? { ...c, status: 'failed' } : c
      )
    }
    expect(selectArenaWinner(failedCompRun, 'c1', 200)).toMatchObject({
      ok: false,
      code: 'competitor_not_selectable'
    })

    const decided = selectArenaWinner(created.run, 'c2', 200)
    expect(decided.ok).toBe(true)
    if (!decided.ok) {
      return
    }
    expect(decided.run.winnerCompetitorId).toBe('c2')
    expect(decided.run.status).toBe('completed')
    expect(decided.run.competitors?.map((c) => [c.id, c.cleanupEligible])).toEqual([
      ['c1', true],
      ['c2', false],
      ['c3', true]
    ])
  })

  it('reconciles all event kinds, syncs runStatus, and flags unknown targets without advancing seq', () => {
    const baseRun = createPipelineRun({
      id: 'pipe-seq',
      projectId: 'proj-1',
      workspaceKind: 'git',
      prompt: 'seq test',
      flowMode: 'semi-auto',
      roles: THREE_ROLES,
      now: 100
    })
    const snapshot: TriadSnapshot = {
      seq: 1,
      config: createDefaultTriadConfig(),
      runs: [baseRun],
      activeRunId: baseRun.id,
      configDiagnostics: { loadFailed: false, warnings: [] }
    }

    const stale = reconcileSnapshotWithEvent(snapshot, {
      kind: 'stage-updated',
      seq: 1,
      timestamp: 150,
      runId: baseRun.id,
      runStatus: 'awaiting_gate',
      stage: { role: 'coordinator', agent: 'antigravity', status: 'completed' }
    })
    expect(stale.needsResync).toBe(false)
    expect(stale.snapshot).toBe(snapshot)

    const gap = reconcileSnapshotWithEvent(snapshot, {
      kind: 'stage-updated',
      seq: 3,
      timestamp: 300,
      runId: baseRun.id,
      runStatus: 'awaiting_gate',
      stage: { role: 'coordinator', agent: 'antigravity', status: 'completed' }
    })
    expect(gap.needsResync).toBe(true)
    expect(gap.snapshot.seq).toBe(1)

    const unknownRole = reconcileSnapshotWithEvent(snapshot, {
      kind: 'stage-updated',
      seq: 2,
      timestamp: 200,
      runId: baseRun.id,
      runStatus: 'running',
      stage: { role: 'executor', agent: 'claude', status: 'running' }
    })
    const runWithoutAdvisor: TriadSnapshot = {
      ...snapshot,
      runs: [{ ...baseRun, stages: baseRun.stages?.slice(0, 2) }]
    }
    const missingRole = reconcileSnapshotWithEvent(runWithoutAdvisor, {
      kind: 'stage-updated',
      seq: 2,
      timestamp: 200,
      runId: baseRun.id,
      runStatus: 'running',
      stage: { role: 'advisor', agent: 'codex', status: 'running' }
    })
    expect(unknownRole.needsResync).toBe(false)
    expect(missingRole.needsResync).toBe(true)
    expect(missingRole.snapshot.seq).toBe(1)

    const updatedStage = reconcileSnapshotWithEvent(snapshot, {
      kind: 'stage-updated',
      seq: 2,
      timestamp: 200,
      runId: baseRun.id,
      runStatus: 'awaiting_gate',
      stage: { role: 'coordinator', agent: 'antigravity', status: 'completed', summary: 'done' }
    })
    expect(updatedStage.needsResync).toBe(false)
    expect(updatedStage.snapshot.seq).toBe(2)
    expect(updatedStage.snapshot.runs[0].status).toBe('awaiting_gate')
    expect(updatedStage.snapshot.runs[0].stages?.[0].summary).toBe('done')

    const nextConfig = { ...createDefaultTriadConfig(), confirmedByUser: true }
    const withConfig = reconcileSnapshotWithEvent(updatedStage.snapshot, {
      kind: 'config-updated',
      seq: 3,
      timestamp: 210,
      config: nextConfig
    })
    expect(withConfig.needsResync).toBe(false)
    expect(withConfig.snapshot.seq).toBe(3)
    expect(withConfig.snapshot.config.confirmedByUser).toBe(true)

    const arena = createArenaRun({
      id: 'arena-evt',
      projectId: 'proj-1',
      workspaceKind: 'git',
      prompt: 'evt',
      competitors: [
        { id: 'c1', agent: 'claude', worktreeId: 'wt-1' },
        { id: 'c2', agent: 'codex', worktreeId: 'wt-2' }
      ],
      now: 220
    })
    if (!arena.ok) {
      return
    }
    const withArena = reconcileSnapshotWithEvent(withConfig.snapshot, {
      kind: 'run-upserted',
      seq: 4,
      timestamp: 220,
      run: arena.run
    })
    expect(withArena.needsResync).toBe(false)
    expect(withArena.snapshot.seq).toBe(4)
    expect(withArena.snapshot.runs).toHaveLength(2)

    const unknownCompetitor = reconcileSnapshotWithEvent(withArena.snapshot, {
      kind: 'competitor-updated',
      seq: 5,
      timestamp: 230,
      runId: 'arena-evt',
      runStatus: 'completed',
      competitor: {
        id: 'missing',
        slot: 3,
        agent: 'dsh',
        worktreeId: 'wt-x',
        status: 'completed',
        cleanupEligible: false
      }
    })
    expect(unknownCompetitor.needsResync).toBe(true)
    expect(unknownCompetitor.snapshot.seq).toBe(4)

    const updatedComp = reconcileSnapshotWithEvent(withArena.snapshot, {
      kind: 'competitor-updated',
      seq: 5,
      timestamp: 240,
      runId: 'arena-evt',
      runStatus: 'completed',
      competitor: {
        id: 'c1',
        slot: 1,
        agent: 'claude',
        worktreeId: 'wt-1',
        status: 'completed',
        cleanupEligible: false,
        summary: 'winner diff'
      }
    })
    expect(updatedComp.needsResync).toBe(false)
    expect(updatedComp.snapshot.seq).toBe(5)
    expect(updatedComp.snapshot.runs[1].status).toBe('completed')
    expect(updatedComp.snapshot.runs[1].competitors?.[0].summary).toBe('winner diff')
  })

  it('preserves config diagnostics through event reconciliation', () => {
    const baseRun = createPipelineRun({
      id: 'pipe-diagnostics',
      projectId: 'proj-1',
      workspaceKind: 'git',
      prompt: 'diagnostics test',
      flowMode: 'semi-auto',
      roles: THREE_ROLES,
      now: 100
    })
    const diagnostics = { loadFailed: true, warnings: ['roles.coordinator.agent: unknown agent'] }
    const snapshot: TriadSnapshot = {
      seq: 1,
      config: createDefaultTriadConfig(),
      runs: [baseRun],
      activeRunId: baseRun.id,
      configDiagnostics: diagnostics
    }
    const reconciled = reconcileSnapshotWithEvent(snapshot, {
      kind: 'stage-updated',
      seq: 2,
      timestamp: 200,
      runId: baseRun.id,
      runStatus: 'awaiting_gate',
      stage: { role: 'coordinator', agent: 'antigravity', status: 'completed' }
    })
    expect(reconciled.needsResync).toBe(false)
    expect(reconciled.snapshot.configDiagnostics).toEqual(diagnostics)
  })

  it('carries provisioned session ids into arena competitors without inventing one', () => {
    const created = createArenaRun({
      id: 'arena-sessions',
      projectId: 'proj-1',
      workspaceKind: 'git',
      prompt: 'race',
      competitors: [
        { id: 'c1', agent: 'claude', worktreeId: 'wt-1', sessionId: 'sess-real-1' },
        { id: 'c2', agent: 'codex', worktreeId: 'wt-2', sessionId: '   ' },
        { id: 'c3', agent: 'antigravity', worktreeId: 'wt-3' }
      ],
      now: 100
    })
    expect(created.ok).toBe(true)
    if (!created.ok) {
      return
    }
    const competitors = created.run.competitors ?? []
    expect(competitors[0].sessionId).toBe('sess-real-1')
    expect('sessionId' in competitors[1]).toBe(false)
    expect('sessionId' in competitors[2]).toBe(false)
  })

  it('resets stale config diagnostics on config-updated and copies explicit diagnostics', () => {
    const baseRun = createPipelineRun({
      id: 'pipe-config-diag',
      projectId: 'proj-1',
      workspaceKind: 'git',
      prompt: 'diag sync',
      flowMode: 'semi-auto',
      roles: THREE_ROLES,
      now: 100
    })
    const staleSnapshot: TriadSnapshot = {
      seq: 1,
      config: createDefaultTriadConfig(),
      runs: [baseRun],
      activeRunId: baseRun.id,
      configDiagnostics: { loadFailed: true, warnings: ['stale warning'] }
    }

    const cleared = reconcileSnapshotWithEvent(staleSnapshot, {
      kind: 'config-updated',
      seq: 2,
      timestamp: 200,
      config: { ...createDefaultTriadConfig(), confirmedByUser: true }
    })
    expect(cleared.needsResync).toBe(false)
    expect(cleared.snapshot.seq).toBe(2)
    expect(cleared.snapshot.configDiagnostics).toEqual({ loadFailed: false, warnings: [] })

    const incomingWarnings = ['roles.advisor.agent: reset']
    const updated = reconcileSnapshotWithEvent(cleared.snapshot, {
      kind: 'config-updated',
      seq: 3,
      timestamp: 300,
      config: createDefaultTriadConfig(),
      configDiagnostics: { loadFailed: false, warnings: incomingWarnings }
    })
    incomingWarnings.push('mutated later')
    expect(updated.needsResync).toBe(false)
    expect(updated.snapshot.seq).toBe(3)
    expect(updated.snapshot.configDiagnostics).toEqual({
      loadFailed: false,
      warnings: ['roles.advisor.agent: reset']
    })
  })

  it('rejects empty or whitespace-duplicate arena ids and stores trimmed values', () => {
    expect(
      createArenaRun({
        id: 'arena-empty-id',
        projectId: 'proj-1',
        workspaceKind: 'git',
        prompt: 'race',
        competitors: [
          { id: '   ', agent: 'claude', worktreeId: 'wt-1' },
          { id: 'c2', agent: 'codex', worktreeId: 'wt-2' }
        ],
        now: 100
      })
    ).toMatchObject({ ok: false, code: 'empty_competitor_id' })

    expect(
      createArenaRun({
        id: 'arena-empty-wt',
        projectId: 'proj-1',
        workspaceKind: 'git',
        prompt: 'race',
        competitors: [
          { id: 'c1', agent: 'claude', worktreeId: '  ' },
          { id: 'c2', agent: 'codex', worktreeId: 'wt-2' }
        ],
        now: 100
      })
    ).toMatchObject({ ok: false, code: 'empty_worktree_id' })

    expect(
      createArenaRun({
        id: 'arena-dup-id-trim',
        projectId: 'proj-1',
        workspaceKind: 'git',
        prompt: 'race',
        competitors: [
          { id: ' c1 ', agent: 'claude', worktreeId: 'wt-1' },
          { id: 'c1', agent: 'codex', worktreeId: 'wt-2' }
        ],
        now: 100
      })
    ).toMatchObject({ ok: false, code: 'duplicate_competitor_id' })

    expect(
      createArenaRun({
        id: 'arena-dup-wt-trim',
        projectId: 'proj-1',
        workspaceKind: 'git',
        prompt: 'race',
        competitors: [
          { id: 'c1', agent: 'claude', worktreeId: ' wt-1 ' },
          { id: 'c2', agent: 'codex', worktreeId: 'wt-1' }
        ],
        now: 100
      })
    ).toMatchObject({ ok: false, code: 'duplicate_worktree_slot' })

    const trimmed = createArenaRun({
      id: 'arena-trimmed',
      projectId: 'proj-1',
      workspaceKind: 'git',
      prompt: 'race',
      competitors: [
        { id: ' c1 ', agent: 'claude', worktreeId: ' wt-1 ' },
        { id: ' c2 ', agent: 'codex', worktreeId: ' wt-2 ' }
      ],
      now: 100
    })
    expect(trimmed.ok).toBe(true)
    if (!trimmed.ok) {
      return
    }
    expect(trimmed.run.competitors?.map((c) => [c.id, c.worktreeId])).toEqual([
      ['c1', 'wt-1'],
      ['c2', 'wt-2']
    ])
  })
})
