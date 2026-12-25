import { useEffect, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import * as SheetUI from '@/components/ui/sheet'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useTriadDagRunStore } from '@/store/triad-studio/triad-dag-run-store'
import type {
  TriadDagRunRecord,
  TriadDagRunStatus
} from '../../../../shared/triad-studio/triad-dag-run-history'

const CARD = 'space-y-1.5 rounded-md border border-triad-border bg-triad-panel-field p-2.5'
const MUTED = 'text-2xs text-triad-text-3'
const GOAL = 'truncate text-2xs text-triad-text-2'
const ERROR = 'text-2xs break-words text-triad-danger'
const STATUS_DOT: Record<TriadDagRunStatus, string> = {
  running: 'bg-triad-beam',
  paused: 'bg-triad-ember',
  completed: 'bg-triad-signal',
  failed: 'bg-triad-ember'
}

function statusLabel(t: Translate, status: TriadDagRunStatus): string {
  const labels: Record<TriadDagRunStatus, string> = {
    running: t('triad.runHistory.status.running', 'Running'),
    paused: t('triad.runHistory.status.paused', 'Paused'),
    completed: t('triad.runHistory.status.completed', 'Completed'),
    failed: t('triad.runHistory.status.failed', 'Failed')
  }
  return labels[status]
}

const formatTime = (value: number, locale: string): string =>
  new Date(value).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' })

export type TriadDagRunHistorySheetProps = {
  open: boolean
  projectId?: string
  onOpenChange: (open: boolean) => void
  onRestoreRun: (record: TriadDagRunRecord, resume: boolean) => void
}

export function TriadDagRunHistorySheet(props: TriadDagRunHistorySheetProps): React.JSX.Element {
  const { open, projectId, onOpenChange, onRestoreRun } = props
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const runs = useTriadDagRunStore((state) => state.runs)
  const loading = useTriadDagRunStore((state) => state.loading)
  const error = useTriadDagRunStore((state) => state.error)
  const warnings = useTriadDagRunStore((state) => state.warnings)
  const loadRuns = useTriadDagRunStore((state) => state.loadRuns)
  const deleteRun = useTriadDagRunStore((state) => state.deleteRun)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  useEffect(() => {
    if (open) {
      void loadRuns(projectId)
    }
  }, [open, projectId, loadRuns])
  const restore = (record: TriadDagRunRecord, resume: boolean): void => {
    onRestoreRun(record, resume)
    onOpenChange(false)
  }
  const remove = async (runId: string): Promise<void> => {
    setDeletingId(runId)
    await deleteRun(runId)
    setDeletingId(null)
  }
  return (
    <SheetUI.Sheet open={open} onOpenChange={onOpenChange}>
      <SheetUI.SheetContent side="right" className="w-[440px] max-w-[92vw]">
        <SheetUI.SheetHeader>
          <SheetUI.SheetTitle>{t('triad.runHistory.title', 'Run history')}</SheetUI.SheetTitle>
          <SheetUI.SheetDescription>
            {t('triad.runHistory.description', 'Resume a saved run or inspect its snapshot.')}
          </SheetUI.SheetDescription>
        </SheetUI.SheetHeader>
        <div className="min-h-0 flex-1 space-y-2 overflow-y-auto border-t border-triad-border p-4 scrollbar-sleek">
          {loading ? (
            <p className={MUTED}>{t('triad.runHistory.loading', 'Loading run history…')}</p>
          ) : null}
          {error ? (
            <p role="alert" className={ERROR}>
              {error}
            </p>
          ) : null}
          {warnings.length > 0 && !error ? (
            <p role="status" className="text-2xs break-words text-triad-text-2">
              {warnings.join(' · ')}
            </p>
          ) : null}
          {!loading && runs.length === 0 ? (
            <p className={MUTED}>{t('triad.runHistory.empty', 'No saved runs yet.')}</p>
          ) : null}
          <ul className="space-y-2">
            {runs.map((record) => {
              const total = record.templateSnapshot.nodes.length
              const done = record.states.filter((state) => state.status === 'completed').length
              const name = record.templateName || record.templateSnapshot.name || record.runId
              const goal =
                record.runGoal.trim() || t('triad.runHistory.goalEmpty', 'No goal recorded.')
              const deleting = deletingId === record.runId
              const dot = cn('size-1.5 shrink-0 rounded-full', STATUS_DOT[record.status])
              return (
                <li key={record.runId} className={CARD}>
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className="min-w-0 truncate text-xs font-medium text-triad-text-1"
                      title={name}
                    >
                      {name}
                    </span>
                    <Badge variant="compactOutline" className="whitespace-nowrap">
                      <span className={dot} aria-hidden="true" />
                      {statusLabel(t, record.status)}
                    </Badge>
                  </div>
                  <p className={GOAL} title={goal}>
                    {goal}
                  </p>
                  <p className={MUTED}>
                    {`${t('triad.runHistory.completedNodes', '{{done}}/{{total}} nodes completed', { done, total })} · ${formatTime(record.updatedAt, intlLocale)}`}
                  </p>
                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                    <Button
                      type="button"
                      size="xs"
                      disabled={deleting}
                      onClick={() => restore(record, true)}
                    >
                      {t('triad.runHistory.resume', 'Resume')}
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={deleting}
                      onClick={() => restore(record, false)}
                    >
                      {t('triad.runHistory.view', 'View')}
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost-muted-destructive"
                      disabled={deleting}
                      onClick={() => void remove(record.runId)}
                    >
                      {t('triad.runHistory.delete', 'Delete')}
                    </Button>
                  </div>
                </li>
              )
            })}
          </ul>
        </div>
      </SheetUI.SheetContent>
    </SheetUI.Sheet>
  )
}
