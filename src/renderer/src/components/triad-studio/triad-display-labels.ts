import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import type { Translate } from '@/i18n/use-translate'
import type { TriadStageStatus } from '../../../../shared/triad-studio/triad-types'

export const LazyContinuationDialog = lazyWithRetry(
  () =>
    import('@/components/agent-session-continuation/AgentSessionContinuationDialog').then((m) => ({
      default: m.AgentSessionContinuationDialog
    })),
  { reloadKey: 'triad-continuation-dialog' }
)

export function triadStatusLabel(t: Translate, status: TriadStageStatus): string {
  switch (status) {
    case 'pending':
      return t('triad.status.pending', 'Pending')
    case 'running':
      return t('triad.status.running', 'Running')
    case 'awaiting_gate':
      return t('triad.status.awaitingGate', 'Awaiting approval')
    case 'completed':
      return t('triad.status.completed', 'Completed')
    case 'failed':
      return t('triad.status.failed', 'Failed')
    case 'cancelled':
      return t('triad.status.cancelled', 'Cancelled')
  }
}

export function stripMarkdownPreview(raw: string): string {
  return raw
    .replaceAll('```', '')
    .replace(/^\s*#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}

export function localizeBuiltinNodeLabel(t: Translate, rawLabel: string): string {
  switch (rawLabel.trim()) {
    case 'Planner':
      return t('triad.presets.plannerLabel', 'Planner')
    case 'Executor':
      return t('triad.presets.executorLabel', 'Executor')
    case 'Red Team':
      return t('triad.presets.redteamLabel', 'Red Team')
    case 'Auditor':
      return t('triad.presets.auditorLabel', 'Auditor')
    default:
      return rawLabel
  }
}
