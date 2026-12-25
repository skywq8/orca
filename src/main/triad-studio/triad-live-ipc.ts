import type { IpcHandleListener, IpcHandleRegistrar } from '../ipc/lazy-ipc-handle-group'
import { errorMessage } from '../../shared/errors/error-message'
import { assertTriadTrustedSender } from '../../shared/triad-studio/triad-ipc-guard'
import {
  TRIAD_MARK_MANUAL_NODE_COMPLETED_CHANNEL,
  type TriadMarkManualNodeCompletedInput
} from '../../shared/triad-studio/triad-live-bridge-contract'
import type { TriadGuardResult } from '../../shared/triad-studio/triad-types'
import { getExistingTriadPhase2DefaultRuntime } from './triad-phase2-default-runtime'

type TriadLiveIpcEvent = Parameters<IpcHandleListener>[0]

const CHANNEL = TRIAD_MARK_MANUAL_NODE_COMPLETED_CHANNEL

const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v)

const isNonEmptyString = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0

const isOptionalString = (v: unknown): v is string | undefined =>
  v === undefined || typeof v === 'string'

function parseInput(raw: unknown): TriadMarkManualNodeCompletedInput | null {
  if (!isRecord(raw) || !isNonEmptyString(raw.runId) || !isNonEmptyString(raw.nodeId)) {
    return null
  }
  if (
    !isOptionalString(raw.summary) ||
    !isOptionalString(raw.operationId) ||
    !isOptionalString(raw.worktreeId)
  ) {
    return null
  }
  return {
    runId: raw.runId,
    nodeId: raw.nodeId,
    ...(raw.summary === undefined ? {} : { summary: raw.summary }),
    ...(raw.operationId === undefined ? {} : { operationId: raw.operationId }),
    ...(raw.worktreeId === undefined ? {} : { worktreeId: raw.worktreeId })
  }
}

export async function registerDefaultTriadLiveIpcHandlers(ipc: IpcHandleRegistrar): Promise<void> {
  const { isFullTrustRendererSender } =
    await import('../ipc/renderer-requests/main-renderer-sender-trust')
  ipc.handle(CHANNEL, async (event: TriadLiveIpcEvent, raw: unknown): Promise<TriadGuardResult> => {
    assertTriadTrustedSender(isFullTrustRendererSender(event.sender), CHANNEL)
    const input = parseInput(raw)
    if (input === null) {
      return {
        ok: false,
        code: 'invalid_payload',
        message: 'Invalid markManualNodeCompleted payload.'
      }
    }
    try {
      const runtime = await getExistingTriadPhase2DefaultRuntime()
      if (runtime === null) {
        return { ok: false, code: 'runtime_unavailable', message: 'No active Triad runtime.' }
      }
      if (!runtime.liveBus.markManualNodeCompleted(input)) {
        return {
          ok: false,
          code: 'live_event_rejected',
          message: 'Manual completion frame was rejected.'
        }
      }
      return { ok: true }
    } catch (error) {
      const message = errorMessage(error)
      return { ok: false, code: 'triad_ipc_error', message }
    }
  })
}
