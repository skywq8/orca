import { create } from 'zustand'
import { translate } from '@/i18n/i18n'
import { errorMessage } from '../../../../shared/errors/error-message'
import type * as ch from '../../../../shared/triad-studio/triad-autonomy-channels'

type Api = ch.TriadAutonomyPreloadApi
type Snapshot = ch.TriadAutonomyStatusSnapshot
type BusyKey = 'startingByProjectId' | 'pausingByProjectId' | 'refreshingByProjectId'
type SetState = (fn: (s: TriadAutonomyStoreState) => Partial<TriadAutonomyStoreState>) => void

export type TriadAutonomyControlInput = {
  goal: string
  starting: boolean
  pausing: boolean
  snapshot: Snapshot | undefined
}
export type TriadAutonomyControlState = {
  isActive: boolean
  displayStatus: Snapshot['status']
  pausePending: boolean
  startDisabled: boolean
  pauseDisabled: boolean
}
export type TriadAutonomyStoreState = {
  snapshotsByProjectId: Record<string, Snapshot>
  startingByProjectId: Record<string, boolean>
  pausingByProjectId: Record<string, boolean>
  refreshingByProjectId: Record<string, boolean>
  errorByProjectId: Record<string, string | null>
  refreshStatus: (
    pid: string,
    opts?: { preserveError?: boolean; skipIfBusy?: boolean }
  ) => Promise<Snapshot | null>
  startAutonomy: (input: ch.TriadStartAutonomyInput) => Promise<Snapshot | null>
  pauseAutonomy: (pid: string) => Promise<Snapshot | null>
  clearError: (pid?: string) => void
}

type ActionCfg = {
  key: BusyKey
  pid: string
  preserveError?: boolean
  onStart?: (seq: number) => void
  onFinish?: (seq: number) => void
  isStale?: (seq: number) => boolean
  syncOnFail?: boolean
  request: (api: Api) => ReturnType<Api['getAutonomyStatus']>
}

let requestSeq = 0
const startSeq = new Map<string, number>()
const finishSeq = new Map<string, number>()
const appliedSeq = new Map<string, number>()

export function deriveTriadAutonomyControlState(
  input: TriadAutonomyControlInput
): TriadAutonomyControlState {
  const running = input.snapshot?.status === 'running'
  const isActive = input.starting || running
  const pausePending = running && input.snapshot?.pauseRequested === true
  return {
    isActive,
    displayStatus: input.starting ? 'running' : (input.snapshot?.status ?? 'idle'),
    pausePending,
    startDisabled: isActive || input.goal.trim().length === 0,
    pauseDisabled: input.pausing || !isActive || pausePending
  }
}

const getApi = (): Api | null =>
  typeof window === 'undefined' ? null : (window.api?.triadAutonomy ?? null)
const claimSeq = (pid: string, seq: number): boolean => {
  const minSeq = Math.max(startSeq.get(pid) ?? 0, finishSeq.get(pid) ?? 0, appliedSeq.get(pid) ?? 0)
  if (seq < minSeq) {
    return true
  }
  appliedSeq.set(pid, seq)
  return false
}

async function syncFailedSnapshot(api: Api, pid: string, set: SetState): Promise<void> {
  if (typeof api.getAutonomyStatus !== 'function') {
    return
  }
  const seq = ++requestSeq
  try {
    const res = await api.getAutonomyStatus({ projectId: pid })
    if (res.ok && !claimSeq(pid, seq)) {
      set((s) => ({ snapshotsByProjectId: { ...s.snapshotsByProjectId, [pid]: res.value } }))
    }
  } catch {
    // Primary start failure is already recorded.
  }
}

async function runAction(set: SetState, cfg: ActionCfg): Promise<Snapshot | null> {
  const { key, pid, preserveError } = cfg
  if (pid.length === 0) {
    return null
  }
  const api = getApi()
  const patchErr = (s: TriadAutonomyStoreState, err: string | null) =>
    preserveError ? {} : { errorByProjectId: { ...s.errorByProjectId, [pid]: err } }
  if (!api) {
    const desk = translate('triad.web.desktopOnly', 'Triad Mode requires the Orca desktop app.')
    set((s) => patchErr(s, desk))
    return null
  }
  const seq = ++requestSeq
  cfg.onStart?.(seq)
  set((s) => ({ [key]: { ...s[key], [pid]: true }, ...patchErr(s, null) }))
  const fail = async (msg: string): Promise<null> => {
    set((s) => ({ [key]: { ...s[key], [pid]: false }, ...patchErr(s, msg) }))
    if (cfg.syncOnFail) {
      await syncFailedSnapshot(api, pid, set)
    }
    return null
  }
  try {
    const res = await cfg.request(api)
    cfg.onFinish?.(++requestSeq)
    if (!res.ok) {
      return await fail(`${res.code}: ${res.message}`)
    }
    const stale = cfg.isStale?.(seq) ?? false
    set((s) => ({
      [key]: { ...s[key], [pid]: false },
      ...(stale
        ? {}
        : {
            snapshotsByProjectId: { ...s.snapshotsByProjectId, [pid]: res.value },
            ...patchErr(s, null)
          })
    }))
    return res.value
  } catch (caught) {
    cfg.onFinish?.(++requestSeq)
    return await fail(errorMessage(caught))
  }
}

export const useTriadAutonomyStore = create<TriadAutonomyStoreState>((set, get) => ({
  snapshotsByProjectId: {},
  startingByProjectId: {},
  pausingByProjectId: {},
  refreshingByProjectId: {},
  errorByProjectId: {},
  refreshStatus: (pid, opts) => {
    if (opts?.skipIfBusy && get().refreshingByProjectId[pid]) {
      return Promise.resolve(null)
    }
    return runAction(set, {
      key: 'refreshingByProjectId',
      pid,
      preserveError: opts?.preserveError,
      isStale: (seq) => claimSeq(pid, seq),
      request: (api) => api.getAutonomyStatus({ projectId: pid })
    })
  },
  startAutonomy: (input) =>
    runAction(set, {
      key: 'startingByProjectId',
      pid: input.projectId,
      onStart: (seq) => startSeq.set(input.projectId, seq),
      onFinish: (seq) => finishSeq.set(input.projectId, seq),
      syncOnFail: true,
      request: (api) => api.startAutonomy(input)
    }),
  pauseAutonomy: (pid) =>
    runAction(set, {
      key: 'pausingByProjectId',
      pid,
      isStale: (seq) => claimSeq(pid, seq),
      request: (api) => api.pauseAutonomy({ projectId: pid })
    }),
  clearError: (pid) =>
    set((s) => ({
      errorByProjectId: pid === undefined ? {} : { ...s.errorByProjectId, [pid]: null }
    }))
}))
