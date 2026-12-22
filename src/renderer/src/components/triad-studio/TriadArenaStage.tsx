import { FolderOpen, ShieldAlert, Trophy } from 'lucide-react'
import { useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import type { Translate } from '@/i18n/use-translate'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useTriadStudioStore } from '@/store/triad-studio/triad-studio-store'
import type {
  TriadArenaCompetitorRecord,
  TriadRunRecord,
  TriadRunStatus,
  TriadStageStatus
} from '../../../../shared/triad-studio/triad-types'
import { TriadCleanupSecurityDialog } from './TriadCleanupSecurityDialog'

function statusLabel(t: Translate, status: TriadRunStatus | TriadStageStatus): string {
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

function isTerminalStatus(status: TriadRunStatus): boolean {
  return status === 'completed' || status === 'failed' || status === 'cancelled'
}

const ERROR_CLASS = 'text-2xs break-words text-triad-danger'

function describeFailure(code: string, message: string): string {
  return `${code}: ${message}`
}

type TriadCompetitorCardProps = {
  competitor: TriadArenaCompetitorRecord
  isWinner: boolean
  pickDisabled: boolean
  onOpen: (competitor: TriadArenaCompetitorRecord) => void
  onPick: (competitor: TriadArenaCompetitorRecord) => void
}

function TriadCompetitorCard(props: TriadCompetitorCardProps): React.JSX.Element {
  const { competitor, isWinner, pickDisabled, onOpen, onPick } = props
  const t = useTranslate()
  return (
    <article
      className={cn(
        'flex min-w-0 flex-col gap-2 rounded-lg border triad-panel-frost bg-triad-surface/90 p-3',
        isWinner ? 'border-triad-signal' : 'border-triad-border'
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <span className="text-xs font-semibold text-triad-text-1">
          {t('triad.arena.slot', 'Slot {{slot}}', { slot: competitor.slot })}
        </span>
        <div className="flex items-center gap-1">
          {isWinner ? <Badge variant="success">{t('triad.arena.winner', 'Winner')}</Badge> : null}
          {competitor.cleanupEligible ? (
            <Badge variant="compactOutline">
              {t('triad.arena.cleanupEligible', 'Cleanup ready')}
            </Badge>
          ) : null}
        </div>
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-1 text-2xs text-triad-text-2">
        <dt className="text-triad-text-3">{t('triad.arena.agent', 'Agent')}</dt>
        <dd className="truncate font-mono">{competitor.agent}</dd>
        <dt className="text-triad-text-3">{t('triad.arena.branch', 'Branch')}</dt>
        <dd className="truncate font-mono">{competitor.branch ?? '-'}</dd>
        <dt className="text-triad-text-3">{t('triad.arena.worktree', 'Worktree')}</dt>
        <dd className="truncate font-mono" title={competitor.worktreeId}>
          {competitor.worktreeId}
        </dd>
        <dt className="text-triad-text-3">{t('triad.arena.status', 'Status')}</dt>
        <dd>{statusLabel(t, competitor.status)}</dd>
      </dl>
      {competitor.summary ? (
        <p className="text-2xs text-triad-text-2">{competitor.summary}</p>
      ) : null}
      {competitor.error ? (
        <p role="alert" className={ERROR_CLASS}>
          {competitor.error}
        </p>
      ) : null}
      <div className="mt-auto flex flex-wrap gap-1.5">
        <Button type="button" variant="outline" size="xs" onClick={() => onOpen(competitor)}>
          <FolderOpen aria-hidden="true" />
          {t('triad.arena.openInOrca', 'Open in Orca')}
        </Button>
        <Button
          type="button"
          variant="secondary"
          size="xs"
          disabled={pickDisabled}
          onClick={() => onPick(competitor)}
        >
          <Trophy aria-hidden="true" />
          {t('triad.arena.pickWinner', 'Pick winner')}
        </Button>
      </div>
    </article>
  )
}

export type TriadArenaStageProps = { run: TriadRunRecord | null }

export function TriadArenaStage({ run }: TriadArenaStageProps): React.JSX.Element {
  const t = useTranslate()
  const selectArenaWinner = useTriadStudioStore((state) => state.selectArenaWinner)
  const cancelRun = useTriadStudioStore((state) => state.cancelRun)
  const openInOrca = useTriadStudioStore((state) => state.openInOrca)
  const cleanupArenaWorktrees = useTriadStudioStore((state) => state.cleanupArenaWorktrees)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [cleanupOpen, setCleanupOpen] = useState(false)
  const [cleanupBusy, setCleanupBusy] = useState(false)
  const [cleanupError, setCleanupError] = useState<string | null>(null)
  const [removedIds, setRemovedIds] = useState<readonly string[]>([])

  const handlePick = async (competitor: TriadArenaCompetitorRecord): Promise<void> => {
    if (!run || busy) {
      return
    }
    setBusy(true)
    setError(null)
    try {
      const result = await selectArenaWinner({ runId: run.id, competitorId: competitor.id })
      if (!result.ok) {
        setError(describeFailure(result.code, result.message))
      }
      setBusy(false)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
      setBusy(false)
    }
  }

  const handleOpen = async (competitor: TriadArenaCompetitorRecord): Promise<void> => {
    setError(null)
    try {
      const result = await openInOrca({ worktreeId: competitor.worktreeId })
      if (!result.ok) {
        setError(describeFailure(result.code, result.message))
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    }
  }

  const handleCancel = async (): Promise<void> => {
    if (!run || busy) {
      return
    }
    setBusy(true)
    setError(null)
    try {
      const result = await cancelRun(run.id)
      if (!result.ok) {
        setError(describeFailure(result.code, result.message))
      }
      setBusy(false)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
      setBusy(false)
    }
  }

  const handleConfirmCleanup = async (worktreeIds: string[]): Promise<void> => {
    if (!run || cleanupBusy) {
      return
    }
    setCleanupBusy(true)
    setCleanupError(null)
    setRemovedIds([])
    try {
      const result = await cleanupArenaWorktrees({
        runId: run.id,
        worktreeIds,
        confirmedBySecurityDialog: true
      })
      setRemovedIds(result.removedWorktreeIds ?? [])
      if (!result.ok) {
        setCleanupError(describeFailure(result.code, result.message))
      }
      setCleanupOpen(false)
      setCleanupBusy(false)
    } catch (caught) {
      setCleanupError(caught instanceof Error ? caught.message : String(caught))
      setCleanupOpen(false)
      setCleanupBusy(false)
    }
  }

  if (!run) {
    return (
      <section className="rounded-lg border border-dashed border-triad-border triad-panel-frost bg-triad-surface/90 p-6 text-center">
        <h3 className="text-sm font-medium text-triad-text-1">
          {t('triad.arena.emptyTitle', 'No arena run selected')}
        </h3>
        <p className="mx-auto mt-1 max-w-md text-xs text-triad-text-2">
          {t(
            'triad.arena.emptyBody',
            'Pick an arena run or start one from the left panel to compare competing worktrees.'
          )}
        </p>
      </section>
    )
  }

  const competitors = run.competitors ?? []
  const terminal = isTerminalStatus(run.status)
  const cleanupCandidates = competitors.filter((competitor) => competitor.cleanupEligible)
  const canCleanup = Boolean(run.winnerCompetitorId) && cleanupCandidates.length > 0

  return (
    <section className="space-y-4">
      <header className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-triad-border triad-panel-frost bg-triad-surface/85 p-3">
        <div className="min-w-0 space-y-1">
          <div className="flex items-center gap-2">
            <Badge variant="compactOutline">{t('triad.run.modeArena', 'Arena')}</Badge>
            <span className="text-xs text-triad-text-2">{statusLabel(t, run.status)}</span>
          </div>
          <p className="text-sm break-words text-triad-text-1">{run.prompt}</p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy || terminal}
          onClick={() => {
            void handleCancel()
          }}
        >
          {t('triad.run.cancel', 'Cancel run')}
        </Button>
      </header>
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {competitors.map((competitor) => (
          <TriadCompetitorCard
            key={competitor.id}
            competitor={competitor}
            isWinner={run.winnerCompetitorId === competitor.id}
            pickDisabled={
              terminal ||
              busy ||
              competitor.status === 'failed' ||
              competitor.status === 'cancelled'
            }
            onOpen={(target) => {
              void handleOpen(target)
            }}
            onPick={(target) => {
              void handlePick(target)
            }}
          />
        ))}
      </div>
      {canCleanup ? (
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <Button
            type="button"
            variant="destructive"
            size="sm"
            disabled={busy || cleanupBusy}
            onClick={() => {
              setCleanupError(null)
              setCleanupOpen(true)
            }}
          >
            <ShieldAlert aria-hidden="true" />
            {t('triad.arena.cleanupLosers', 'Clean up losing worktrees')}
          </Button>
        </div>
      ) : null}
      {removedIds.length > 0 ? (
        <div
          role="status"
          className="rounded-md border border-triad-border triad-panel-frost bg-triad-surface/90 p-2.5 text-2xs text-triad-text-2"
        >
          <p className="font-medium text-triad-text-1">
            {t('triad.arena.removedTitle', 'Removed worktrees')}
          </p>
          <ul className="mt-1 space-y-0.5 font-mono">
            {removedIds.map((worktreeId) => (
              <li key={worktreeId} className="break-all">
                {worktreeId}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {cleanupError ? (
        <p role="alert" className="text-2xs break-words text-triad-danger">
          {cleanupError}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-2xs break-words text-triad-danger">
          {error}
        </p>
      ) : null}
      <TriadCleanupSecurityDialog
        key={cleanupOpen ? 'open' : 'closed'}
        open={cleanupOpen}
        onOpenChange={setCleanupOpen}
        runId={run.id}
        worktreeIds={cleanupCandidates.map((competitor) => competitor.worktreeId)}
        submitting={cleanupBusy}
        error={cleanupError}
        onConfirm={handleConfirmCleanup}
      />
    </section>
  )
}
