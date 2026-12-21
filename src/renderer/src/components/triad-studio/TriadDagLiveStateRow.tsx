import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { TriadDagNodeRuntimePayload } from '../../../../shared/triad-studio/triad-phase2-channels'
import type { TriadStageStatus } from '../../../../shared/triad-studio/triad-types'

const STATE_ROW = 'space-y-1.5 rounded-md border triad-panel-frost bg-triad-surface/90 p-2.5'
const TEXT_2 = 'text-2xs text-triad-text-2'
const DANGER_TEXT = 'text-2xs break-words text-triad-danger'
const PREVIEW =
  'rounded-md border border-triad-border bg-triad-panel-field p-2 text-2xs break-words whitespace-pre-wrap text-triad-text-2'
const STREAM = cn(PREVIEW, 'max-h-32 overflow-auto font-mono')
const BORDER_TONE: Record<TriadStageStatus, string> = {
  pending: 'border-triad-border',
  running: 'border-triad-beam',
  awaiting_gate: 'border-triad-beam',
  completed: 'border-triad-signal',
  failed: 'border-triad-ember',
  cancelled: 'border-triad-border'
}

function statusLabel(t: Translate, status: TriadStageStatus): string {
  const labels: Record<TriadStageStatus, string> = {
    pending: t('triad.status.pending', 'Pending'),
    running: t('triad.status.running', 'Running'),
    awaiting_gate: t('triad.status.awaitingGate', 'Awaiting approval'),
    completed: t('triad.status.completed', 'Completed'),
    failed: t('triad.status.failed', 'Failed'),
    cancelled: t('triad.status.cancelled', 'Cancelled')
  }
  return labels[status]
}

export type TriadDagLiveStateRowProps = {
  nodeId: string
  state: TriadDagNodeRuntimePayload | undefined
  summary: string | undefined
  liveDelta: string | undefined
  worktreeId: string | undefined
  busy: boolean
  onApprove: () => void
  onMarkCompleted: () => void
  onOpenInOrca: (worktreeId: string) => void
}

export function TriadDagLiveStateRow({
  nodeId,
  state,
  summary,
  liveDelta,
  worktreeId,
  busy,
  onApprove,
  onMarkCompleted,
  onOpenInOrca
}: TriadDagLiveStateRowProps): React.JSX.Element {
  const t = useTranslate()
  const status: TriadStageStatus = state?.status ?? 'pending'
  const delivery = state?.deliveryStatus
  const handingOff = delivery === 'handed-to-terminal' && status === 'running'
  return (
    <li className={cn(STATE_ROW, BORDER_TONE[status])}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-mono text-xs break-all text-triad-text-1">{nodeId}</span>
        <div className="flex items-center gap-1.5">
          {delivery ? <Badge variant="compactOutline">{delivery}</Badge> : null}
          <span className={TEXT_2}>{statusLabel(t, status)}</span>
        </div>
      </div>
      {state?.reason ? <p className={DANGER_TEXT}>{state.reason}</p> : null}
      {summary ? <p className={PREVIEW}>{summary}</p> : null}
      {liveDelta ? <pre className={STREAM}>{liveDelta}</pre> : null}
      {status === 'awaiting_gate' ? (
        <Button size="sm" disabled={busy} onClick={onApprove}>
          {t('triad.pipeline.approve', 'Approve gate')}
        </Button>
      ) : null}
      {handingOff ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {worktreeId !== undefined ? (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => onOpenInOrca(worktreeId)}
            >
              {t('triad.arena.openInOrca', 'Open in Orca')}
            </Button>
          ) : null}
          <Button size="sm" variant="outline" disabled={busy} onClick={onMarkCompleted}>
            {t('triad.dag.markCompleted', 'Mark completed')}
          </Button>
        </div>
      ) : null}
    </li>
  )
}
