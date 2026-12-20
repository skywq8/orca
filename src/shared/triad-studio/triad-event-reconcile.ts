import type { TriadEventFrame, TriadRunRecord, TriadSnapshot } from './triad-types'

export type TriadReconcileResult = { snapshot: TriadSnapshot; needsResync: boolean }

function upsertRun(runs: readonly TriadRunRecord[], nextRun: TriadRunRecord): TriadRunRecord[] {
  const index = runs.findIndex((item) => item.id === nextRun.id)
  return index === -1 ? [...runs, nextRun] : runs.map((item, i) => (i === index ? nextRun : item))
}

export function reconcileSnapshotWithEvent(
  snapshot: TriadSnapshot,
  frame: TriadEventFrame
): TriadReconcileResult {
  if (frame.seq <= snapshot.seq) {
    return { snapshot, needsResync: false }
  }
  if (frame.seq > snapshot.seq + 1) {
    return { snapshot, needsResync: true }
  }
  if (frame.kind === 'config-updated') {
    return {
      snapshot: {
        ...snapshot,
        seq: frame.seq,
        config: frame.config,
        configDiagnostics: frame.configDiagnostics
          ? {
              loadFailed: frame.configDiagnostics.loadFailed,
              warnings: [...frame.configDiagnostics.warnings]
            }
          : { loadFailed: false, warnings: [] }
      },
      needsResync: false
    }
  }
  if (frame.kind === 'run-upserted') {
    return {
      snapshot: {
        ...snapshot,
        seq: frame.seq,
        runs: upsertRun(snapshot.runs, frame.run),
        activeRunId: snapshot.activeRunId ?? frame.run.id
      },
      needsResync: false
    }
  }
  const target = snapshot.runs.find((item) => item.id === frame.runId)
  if (frame.kind === 'stage-updated') {
    if (!target?.stages?.some((stage) => stage.role === frame.stage.role)) {
      return { snapshot, needsResync: true }
    }
    const stages = target.stages.map((stage) =>
      stage.role === frame.stage.role ? frame.stage : stage
    )
    return {
      snapshot: {
        ...snapshot,
        seq: frame.seq,
        runs: upsertRun(snapshot.runs, {
          ...target,
          status: frame.runStatus,
          updatedAt: frame.timestamp,
          stages
        })
      },
      needsResync: false
    }
  }
  if (!target?.competitors?.some((competitor) => competitor.id === frame.competitor.id)) {
    return { snapshot, needsResync: true }
  }
  const competitors = target.competitors.map((competitor) =>
    competitor.id === frame.competitor.id ? frame.competitor : competitor
  )
  return {
    snapshot: {
      ...snapshot,
      seq: frame.seq,
      runs: upsertRun(snapshot.runs, {
        ...target,
        status: frame.runStatus,
        updatedAt: frame.timestamp,
        competitors
      })
    },
    needsResync: false
  }
}
