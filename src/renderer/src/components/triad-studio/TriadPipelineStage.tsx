import { CircleSlash, ShieldCheck } from 'lucide-react'
import { useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import type { Translate } from '@/i18n/use-translate'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useTriadStudioStore } from '@/store/triad-studio/triad-studio-store'
import type {
  TriadPipelineStageRecord,
  TriadRole,
  TriadRoleMap,
  TriadRunRecord,
  TriadRunStatus,
  TriadStageStatus
} from '../../../../shared/triad-studio/triad-types'
import { formatRoleSummary } from './triad-studio-selectors'

const ROLE_ORDER: readonly TriadRole[] = ['coordinator', 'executor', 'advisor']

function roleLabel(t: Translate, role: TriadRole): string {
  const labels: Record<TriadRole, string> = {
    coordinator: t('triad.role.coordinator', 'Coordinator'),
    executor: t('triad.role.executor', 'Executor'),
    advisor: t('triad.role.advisor', 'Advisor')
  }
  return labels[role]
}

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

function stageBorderClass(status: TriadStageStatus): string {
  const tones: Record<TriadStageStatus, string> = {
    pending: 'border-triad-border',
    running: 'border-triad-beam',
    awaiting_gate: 'border-triad-beam',
    completed: 'border-triad-signal',
    failed: 'border-triad-ember',
    cancelled: 'border-triad-border'
  }
  return tones[status]
}

type TriadStageCardProps = {
  stage: TriadPipelineStageRecord
  busy: boolean
  onApprove: (role: TriadRole) => void
}

function TriadStageCard({ stage, busy, onApprove }: TriadStageCardProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <article
      className={cn(
        'flex min-w-0 flex-col gap-2 rounded-lg border triad-panel-frost bg-triad-surface/90 p-3',
        stageBorderClass(stage.status)
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold text-triad-text-1">{roleLabel(t, stage.role)}</h3>
        <span className="text-2xs text-triad-text-2">{statusLabel(t, stage.status)}</span>
      </div>
      <div className="text-2xs text-triad-text-2">
        <span className="font-mono">{stage.agent}</span>
        {stage.worktreeId ? (
          <span className="ml-1.5 font-mono text-triad-text-3">{stage.worktreeId}</span>
        ) : null}
      </div>
      {stage.summary ? <p className="text-2xs text-triad-text-2">{stage.summary}</p> : null}
      {stage.error ? (
        <p role="alert" className="text-2xs break-words text-triad-danger">
          {stage.error}
        </p>
      ) : null}
      {stage.status === 'awaiting_gate' ? (
        <Button
          type="button"
          size="sm"
          className="mt-1 w-full"
          disabled={busy}
          onClick={() => onApprove(stage.role)}
        >
          <ShieldCheck aria-hidden="true" />
          {t('triad.pipeline.approve', 'Approve gate')}
        </Button>
      ) : null}
    </article>
  )
}

export type TriadPipelineStageProps = {
  run: TriadRunRecord | null
  roles: TriadRoleMap | null
  onSwitchView?: (view: string) => void
}

export function TriadPipelineStage({
  run,
  roles,
  onSwitchView
}: TriadPipelineStageProps): React.JSX.Element {
  const t = useTranslate()
  const unassigned = t('triad.role.unassigned', 'not assigned')
  const approveGate = useTriadStudioStore((state) => state.approveGate)
  const cancelRun = useTriadStudioStore((state) => state.cancelRun)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const describe = (code: string, message: string): string => `${code}: ${message}`

  const handleApprove = async (role: TriadRole): Promise<void> => {
    if (!run || busy) {
      return
    }
    setBusy(true)
    setError(null)
    try {
      const result = await approveGate({ runId: run.id, role })
      if (!result.ok) {
        setError(describe(result.code, result.message))
      }
      setBusy(false)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
      setBusy(false)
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
        setError(describe(result.code, result.message))
      }
      setBusy(false)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
      setBusy(false)
    }
  }

  if (!run) {
    return (
      <section className="space-y-4">
        <div className="space-y-4 rounded-lg border border-triad-border triad-panel-frost bg-triad-surface/90 p-4">
          <div className="space-y-1">
            <h3 className="text-sm font-medium text-triad-text-1">
              {t('triad.pipeline.emptyTitle', 'No pipeline run selected')}
            </h3>
            <p className="mx-auto mt-1 max-w-md text-xs text-triad-text-2">
              {t(
                'triad.pipeline.emptyBody',
                'Pick a run or start a pipeline from the left panel to see its coordinator, executor, and advisor stages.'
              )}
            </p>
            <p className="mx-auto mt-2 max-w-md text-2xs text-triad-text-3">
              {t(
                'triad.pipeline.emptyGuide',
                'Start a pipeline to create coordinator, executor and advisor stages.'
              )}
            </p>
          </div>
          <ul
            aria-label={t('triad.pipeline.rolesHeading', 'Configured roles')}
            className="grid gap-2 sm:grid-cols-3"
          >
            {ROLE_ORDER.map((role) => (
              <li
                key={role}
                className="min-w-0 rounded-md border border-triad-border bg-triad-panel-field p-2.5"
              >
                <p className="text-2xs font-medium text-triad-text-1">{roleLabel(t, role)}</p>
                <p className="mt-1 font-mono text-2xs break-words text-triad-text-2">
                  {roles
                    ? formatRoleSummary(role, roles[role], unassigned, roleLabel(t, role))
                    : `${roleLabel(t, role)} · ${unassigned}`}
                </p>
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              disabled={!onSwitchView}
              onClick={() => onSwitchView?.('dag')}
            >
              {t('triad.pipeline.openDag', 'Open DAG workbench')}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!onSwitchView}
              onClick={() => onSwitchView?.('discuss')}
            >
              {t('triad.pipeline.openDiscuss', 'Open Discuss')}
            </Button>
          </div>
        </div>
      </section>
    )
  }

  const terminal = isTerminalStatus(run.status)

  return (
    <section className="space-y-4">
      <header className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-triad-border triad-panel-frost bg-triad-surface/85 p-3">
        <div className="min-w-0 space-y-1">
          <div className="flex items-center gap-2">
            <Badge variant="compactOutline">{t('triad.run.modePipeline', 'Pipeline')}</Badge>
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
          <CircleSlash aria-hidden="true" />
          {t('triad.run.cancel', 'Cancel run')}
        </Button>
      </header>
      {run.mode === 'pipeline' ? (
        <div className="grid gap-3 lg:grid-cols-3">
          {ROLE_ORDER.map((role) => {
            const stage = (run.stages ?? []).find((item) => item.role === role)
            if (!stage) {
              return (
                <article
                  key={role}
                  className="rounded-lg border border-dashed border-triad-border triad-panel-frost bg-triad-surface/90 p-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-xs font-semibold text-triad-text-1">
                      {roleLabel(t, role)}
                    </h3>
                    <span className="text-2xs text-triad-text-3">
                      {t('triad.status.pending', 'Pending')}
                    </span>
                  </div>
                  {roles ? (
                    <p className="mt-2 truncate font-mono text-2xs text-triad-text-3">
                      {formatRoleSummary(role, roles[role], unassigned, roleLabel(t, role))}
                    </p>
                  ) : null}
                </article>
              )
            }
            return (
              <TriadStageCard
                key={role}
                stage={stage}
                busy={busy}
                onApprove={(targetRole) => {
                  void handleApprove(targetRole)
                }}
              />
            )
          })}
        </div>
      ) : (
        <p className="text-xs text-triad-text-2">
          {t(
            'triad.pipeline.notPipeline',
            'This run is an arena run; open the Arena view to inspect it.'
          )}
        </p>
      )}
      {error ? (
        <p role="alert" className="text-2xs break-words text-triad-danger">
          {error}
        </p>
      ) : null}
    </section>
  )
}
