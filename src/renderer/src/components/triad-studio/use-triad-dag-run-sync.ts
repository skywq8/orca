import { useEffect, useRef, useState } from 'react'
import { useTriadDagRunStore } from '@/store/triad-studio/triad-dag-run-store'
import { useTriadPhase2Store } from '@/store/triad-studio/triad-phase2-store'
import type { TriadDagTemplate } from '../../../../shared/triad-studio/triad-dag-contract'
import {
  deriveTriadDagRunStatus,
  TRIAD_DAG_RUN_HISTORY_VERSION,
  type TriadDagRunRecord
} from '../../../../shared/triad-studio/triad-dag-run-history'
import type { TriadLoopEdgeCountMap } from '../../../../shared/triad-studio/triad-workflow-graph'

export type TriadDagRunSyncInput = {
  projectId?: string
  template: TriadDagTemplate
  runGoal: string
  runId: string | null
  loopCounts: Readonly<TriadLoopEdgeCountMap>
}

export function refreshTriadRunDiffs(nodeWorktreeIds: Readonly<Record<string, string>>): void {
  const fetchDiff = useTriadDagRunStore.getState().fetchWorktreeDiffSummary
  for (const worktreeId of new Set(Object.values(nodeWorktreeIds))) {
    if (worktreeId.trim().length > 0) {
      void fetchDiff(worktreeId.trim())
    }
  }
}

const SAVE_DEBOUNCE_MS = 400

export function useTriadDagRunSync(
  input: TriadDagRunSyncInput
): [
  Record<string, number>,
  (next?: Record<string, number>) => void,
  (restoredRunId: string) => void
] {
  const { projectId, template, runGoal, runId, loopCounts } = input
  const dagStates = useTriadPhase2Store((state) => state.dagStates)
  const nodeSummaries = useTriadPhase2Store((state) => state.nodeSummaries)
  const nodeWorktreeIds = useTriadPhase2Store((state) => state.nodeWorktreeIds)
  const nodeSessionIds = useTriadPhase2Store((state) => state.nodeSessionIds)
  const saveRun = useTriadDagRunStore((state) => state.saveRun)
  const fetchDiff = useTriadDagRunStore((state) => state.fetchWorktreeDiffSummary)
  const [durationsMs, setDurationsMs] = useState<Record<string, number>>({})
  const runningSinceRef = useRef<Record<string, number>>({})
  const createdAtRef = useRef<{ runId: string; createdAt: number } | null>(null)
  const fetchedDiffRef = useRef<Record<string, string>>({})
  const skipSaveRunIdRef = useRef<string | null>(null)
  const lastSavedSigRef = useRef<string | null>(null)

  useEffect(() => {
    const started = runningSinceRef.current
    const finished: Record<string, number> = {}
    for (const state of dagStates) {
      if (state.status === 'running') {
        started[state.nodeId] = started[state.nodeId] ?? Date.now()
        continue
      }
      const start = started[state.nodeId]
      if (start !== undefined && (state.status === 'completed' || state.status === 'failed')) {
        finished[state.nodeId] = Math.max(0, Date.now() - start)
        delete started[state.nodeId]
      } else if (state.status === 'pending' || state.status === 'cancelled') {
        delete started[state.nodeId]
      }
    }
    if (Object.keys(finished).length > 0) {
      setDurationsMs((p) => ({ ...p, ...finished }))
    }
  }, [dagStates])

  useEffect(() => {
    const trimmedRunId = runId?.trim() ?? ''
    if (trimmedRunId.length === 0 || dagStates.length === 0) {
      return
    }
    const sig = JSON.stringify([
      trimmedRunId,
      projectId?.trim() ?? '',
      template.id,
      template.name,
      template.nodes.map((node) => [node.id, node.label, node.agent ?? '', node.dependsOn]),
      runGoal.trim(),
      dagStates,
      nodeSummaries,
      nodeWorktreeIds,
      nodeSessionIds,
      loopCounts,
      durationsMs
    ])
    if (skipSaveRunIdRef.current === trimmedRunId) {
      skipSaveRunIdRef.current = null
      lastSavedSigRef.current = sig
      return
    }
    if (lastSavedSigRef.current === sig) {
      return
    }
    const timerId = window.setTimeout(() => {
      const previous = createdAtRef.current
      const existing = useTriadDagRunStore.getState().runs.find((run) => run.runId === trimmedRunId)
      const createdAt =
        previous?.runId === trimmedRunId ? previous.createdAt : (existing?.createdAt ?? Date.now())
      createdAtRef.current = { runId: trimmedRunId, createdAt }
      lastSavedSigRef.current = sig
      const record: TriadDagRunRecord = {
        version: TRIAD_DAG_RUN_HISTORY_VERSION,
        runId: trimmedRunId,
        ...(projectId?.trim() ? { projectId: projectId.trim() } : {}),
        templateId: template.id,
        templateName: template.name,
        templateSnapshot: template,
        runGoal: runGoal.trim(),
        status: deriveTriadDagRunStatus(template, dagStates),
        states: dagStates.map((state) => ({ ...state })),
        nodeSummaries: { ...nodeSummaries },
        nodeWorktreeIds: { ...nodeWorktreeIds },
        nodeSessionIds: { ...nodeSessionIds },
        loopCounts: { ...loopCounts },
        durationsMs: { ...durationsMs },
        createdAt,
        updatedAt: Date.now()
      }
      void saveRun(record)
    }, SAVE_DEBOUNCE_MS)
    return () => window.clearTimeout(timerId)
  }, [
    projectId,
    template,
    runGoal,
    runId,
    loopCounts,
    durationsMs,
    dagStates,
    nodeSummaries,
    nodeWorktreeIds,
    nodeSessionIds,
    saveRun
  ])

  useEffect(() => {
    const next: Record<string, string> = {}
    for (const state of dagStates) {
      if (state.status !== 'completed' && state.status !== 'failed') {
        continue
      }
      const worktreeId = nodeWorktreeIds[state.nodeId]?.trim()
      if (worktreeId === undefined || worktreeId.length === 0) {
        continue
      }
      const key = `${state.status}:${state.attemptCount}:${worktreeId}`
      next[state.nodeId] = key
      if (fetchedDiffRef.current[state.nodeId] !== key) {
        void fetchDiff(worktreeId)
      }
    }
    fetchedDiffRef.current = next
  }, [dagStates, nodeWorktreeIds, fetchDiff])

  const replaceDurations = (next: Record<string, number> = {}): void => {
    runningSinceRef.current = {}
    setDurationsMs(next)
  }
  const markRestored = (restoredRunId: string): void => {
    skipSaveRunIdRef.current = restoredRunId.trim()
  }
  return [durationsMs, replaceDurations, markRestored]
}
