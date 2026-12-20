import { Loader2 } from 'lucide-react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'

export type TriadCleanupSecurityDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  runId: string
  worktreeIds: readonly string[]
  submitting: boolean
  error: string | null
  onConfirm: (worktreeIds: string[]) => void | Promise<void>
}

export function TriadCleanupSecurityDialog(
  props: TriadCleanupSecurityDialogProps
): React.JSX.Element {
  const { open, onOpenChange, runId, worktreeIds, submitting, error, onConfirm } = props
  const t = useTranslate()
  const [confirmed, setConfirmed] = useState(false)
  const checkboxId = 'triad-cleanup-confirm-checkbox'

  const handleSubmit = (): void => {
    void onConfirm([...worktreeIds])
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!submitting) {
          onOpenChange(next)
        }
      }}
    >
      <DialogContent
        surface="security"
        initialFocus="cancel"
        busy={submitting}
        size="compact"
        showCloseButton={false}
      >
        <DialogHeader>
          <DialogTitle>{t('triad.cleanup.title', 'Delete losing worktrees?')}</DialogTitle>
          <DialogDescription>
            {t(
              'triad.cleanup.description',
              'This permanently deletes the selected losing worktrees from disk. This cannot be undone.'
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5 rounded-md border border-triad-border bg-triad-panel-field p-2.5 text-2xs text-triad-text-2">
          <p>{t('triad.cleanup.runId', 'Run: {{runId}}', { runId })}</p>
          <ul className="space-y-0.5 font-mono">
            {worktreeIds.map((worktreeId) => (
              <li key={worktreeId} className="break-all">
                {worktreeId}
              </li>
            ))}
          </ul>
        </div>
        <label htmlFor={checkboxId} className="flex items-start gap-2 text-xs text-triad-text-2">
          <Checkbox
            id={checkboxId}
            checked={confirmed}
            disabled={submitting}
            onCheckedChange={(checked) => setConfirmed(checked === true)}
          />
          <span>
            {t(
              'triad.cleanup.confirmCheckbox',
              'I understand these worktrees will be permanently deleted.'
            )}
          </span>
        </label>
        {error ? (
          <p role="alert" className="text-2xs break-words text-triad-danger">
            {error}
          </p>
        ) : null}
        <DialogFooter>
          <Button
            type="button"
            variant="ghost"
            data-dialog-cancel=""
            disabled={submitting}
            onClick={() => onOpenChange(false)}
          >
            {t('triad.cleanup.cancel', 'Cancel')}
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={!confirmed || submitting}
            onClick={handleSubmit}
          >
            {submitting ? <Loader2 aria-hidden="true" className="size-3 animate-spin" /> : null}
            {t('triad.cleanup.confirm', 'Delete worktrees')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
