import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { useClipboardTextCopyFeedback } from '@/hooks/clipboard/use-clipboard-text-copy-feedback'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { useTriadStudioStore } from '@/store/triad-studio/triad-studio-store'
import { errorMessage } from '../../../../shared/errors/error-message'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { TriadRunClosureSummary } from './triad-run-closure'

const CARD = 'space-y-2 rounded-md border border-triad-border bg-triad-panel-field p-2.5'
const HEAD = 'flex flex-wrap items-center justify-between gap-2'
const MUTED = 'text-2xs text-triad-text-2'
const ERROR = 'text-2xs break-words text-triad-danger'

export type TriadRunClosureBannerProps = {
  summary: TriadRunClosureSummary | null
  onReset: () => void
  onOpenCompanion?: (tab: 'artifacts' | 'source-control') => void
}

export function TriadRunClosureBanner(props: TriadRunClosureBannerProps): React.JSX.Element | null {
  const { summary, onReset, onOpenCompanion } = props
  const t = useTranslate()
  const [openError, setOpenError] = useState<string | null>(null)
  const report = summary?.markdownReport ?? ''
  const { canCopy, copyText, status } = useClipboardTextCopyFeedback(report)
  const openTarget = async (worktreeId: string): Promise<void> => {
    setOpenError(null)
    const parsed = parseWorkspaceKey(worktreeId)
    if (parsed?.type === 'folder') {
      const activated = appStoreActions.setActiveFolderWorkspace(parsed.folderWorkspaceId)
      if (!activated) {
        setOpenError(t('triad.closure.openFailed', 'Could not open the workspace in Orca.'))
        return
      }
      useTriadStudioStore.getState().setTriadModeOpen(false)
      return
    }
    const api = window.api?.triad
    if (api === undefined) {
      setOpenError(t('triad.closure.openFailed', 'Could not open the workspace in Orca.'))
      return
    }
    try {
      const targetId = parsed?.type === 'worktree' ? parsed.worktreeId : worktreeId
      const result = await api.openInOrca({ worktreeId: targetId })
      if (result.ok) {
        useTriadStudioStore.getState().setTriadModeOpen(false)
        return
      }
      setOpenError(`${result.code}: ${result.message}`)
    } catch (caught) {
      setOpenError(errorMessage(caught))
    }
  }
  if (summary === null) {
    return null
  }
  const completedText = t('triad.closure.completed', '{{completed}} / {{total}} nodes completed', {
    completed: summary.completedCount,
    total: summary.totalCount
  })
  const statsText = t('triad.closure.stats', '{{files}} files · +{{added}} / -{{removed}}', {
    files: summary.totalFiles,
    added: summary.totalAdded,
    removed: summary.totalRemoved
  })
  const reviewActions =
    summary.changedWorktrees.length > 0
      ? summary.changedWorktrees.map((item) => ({
          worktreeId: item.worktreeId,
          label: t('triad.closure.reviewWorktree', 'Review {{worktree}}', {
            worktree: item.worktreeId
          })
        }))
      : summary.primaryWorktreeId === null
        ? []
        : [
            {
              worktreeId: summary.primaryWorktreeId,
              label: t('triad.closure.openInOrca', 'Open in Orca')
            }
          ]
  const copyLabel =
    status === 'copied'
      ? t('triad.closure.copied', 'Copied')
      : t('triad.closure.copyReport', 'Copy report')
  const handleReset = (): void => {
    setOpenError(null)
    onReset()
  }
  return (
    <section className={CARD} aria-label={t('triad.closure.title', 'Run closure')}>
      <div className={HEAD}>
        <div className="space-y-0.5">
          <h3 className="text-xs font-medium text-triad-text-1">
            {t('triad.closure.title', 'Run closure')}
          </h3>
          <p className={MUTED}>{`${completedText} · ${statsText}`}</p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {onOpenCompanion === undefined ? null : (
            <>
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => onOpenCompanion('artifacts')}
              >
                {t('triad.closure.viewReport', 'View full report')}
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => onOpenCompanion('source-control')}
              >
                {t('triad.closure.viewReview', 'View code review')}
              </Button>
            </>
          )}
          {reviewActions.map((action) => (
            <Button
              key={action.worktreeId}
              type="button"
              size="xs"
              onClick={() => void openTarget(action.worktreeId)}
            >
              {action.label}
            </Button>
          ))}
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={!canCopy}
            onClick={() => void copyText()}
          >
            {copyLabel}
          </Button>
          <Button type="button" size="xs" variant="ghost" onClick={handleReset}>
            {t('triad.closure.reset', 'Start new round')}
          </Button>
        </div>
      </div>
      {summary.finalSummary ? (
        <p className="line-clamp-2 text-2xs break-words text-triad-text-1">
          {summary.finalSummary.replace(/\s+/g, ' ')}
        </p>
      ) : null}
      {openError ? (
        <p role="alert" className={ERROR}>
          {openError}
        </p>
      ) : null}
    </section>
  )
}
