import { useEffect, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import * as DialogUI from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useTriadPhase2Store } from '@/store/triad-studio/triad-phase2-store'
import { createNonSecureContextUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import type {
  TriadDiscussionThread,
  TriadThreadMessage
} from '../../../../shared/triad-studio/triad-mention-contract'
import type { TriadSendThreadMentionPayload } from '../../../../shared/triad-studio/triad-phase2-channels'
import type { TriadProjectOption } from './triad-studio-selectors'
// Why alias: relative sibling scanning would protect this helper's copy with the delete dialog.
import { TriadDiscussMentionBar } from '@/components/triad-studio/TriadDiscussMentionBar'

const CARD = 'rounded-lg border border-triad-border triad-panel-frost bg-triad-surface/85'
const ALERT = 'rounded-md border border-triad-border p-2.5 text-2xs break-words text-triad-text-2'
const ERR = cn(ALERT, 'border-triad-ember/60 bg-triad-surface/95 text-triad-danger')
const WARN = cn(ALERT, 'border-triad-ember/60 bg-triad-surface/95')
const MUTED = 'text-2xs text-triad-text-3'
const H3 = 'text-xs font-medium text-triad-text-1'
const FEEDBACK = 'text-2xs break-words text-triad-text-2'
const MSG = 'space-y-1.5 rounded-md border border-triad-border bg-triad-panel-field p-2.5'
const STREAM = cn(MSG, 'max-h-32 overflow-auto font-mono text-2xs whitespace-pre-wrap')

type ActOptions = {
  on: () => void
  d?: boolean
  v?: 'default' | 'outline' | 'ghost' | 'destructive'
  s?: 'xs' | 'sm'
}
type ActProps = { p: ActOptions; children?: React.ReactNode }

function Act({ p, children }: ActProps): React.JSX.Element {
  const { on, d, v, s } = p
  return (
    <Button size={s ?? 'sm'} variant={v ?? 'default'} disabled={d} onClick={on}>
      {children}
    </Button>
  )
}

type FieldProps = { v: string; l: string; d: boolean; set: (v: string) => void }

function Field({ v, l, d, set }: FieldProps): React.JSX.Element {
  return (
    <Input
      value={v}
      disabled={d}
      aria-label={l}
      placeholder={l}
      onChange={(event) => set(event.target.value)}
    />
  )
}

type MessageRowProps = { message: TriadThreadMessage; locale: string }

function MessageRow({ message, locale }: MessageRowProps): React.JSX.Element {
  return (
    <li className={MSG}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-2xs font-medium text-triad-text-1">{message.author}</span>
        <span className={MUTED}>{new Date(message.createdAt).toLocaleString(locale)}</span>
      </div>
      <p className="text-xs break-words whitespace-pre-wrap text-triad-text-1">{message.content}</p>
      {message.mentions.length > 0 || message.dispatches.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {message.mentions.map((mention) => (
            <Badge key={mention} variant="compactOutline">{`@${mention}`}</Badge>
          ))}
          {message.dispatches.map((dispatch) => (
            <Badge key={dispatch.operationId} variant="compactOutline">
              {`@${dispatch.targetAgent} ${dispatch.status}`}
            </Badge>
          ))}
        </div>
      ) : null}
    </li>
  )
}

type DeleteDialogProps = {
  open: boolean
  submitting: boolean
  error: string | null
  onOpenChange: (open: boolean) => void
  onConfirm: (confirmed: boolean) => void
} & { confirmed: boolean; onConfirmedChange: (checked: boolean) => void }

function DeleteThreadDialog(props: DeleteDialogProps): React.JSX.Element {
  const { open, submitting, error, onOpenChange, onConfirm, confirmed, onConfirmedChange } = props
  const t = useTranslate()
  const checkboxId = 'triad-discuss-delete-confirm'
  const desc = t(
    'triad.discuss.deleteDescription',
    'Deletes this thread and its messages permanently.'
  )
  const confirm = t('triad.discuss.deleteConfirmCheckbox', 'I understand this cannot be undone.')
  return (
    <DialogUI.Dialog open={open} onOpenChange={onOpenChange}>
      <DialogUI.DialogContent
        surface="security"
        initialFocus="cancel"
        busy={submitting}
        size="compact"
        showCloseButton={false}
      >
        <DialogUI.DialogHeader>
          <DialogUI.DialogTitle>
            {t('triad.discuss.deleteTitle', 'Delete discussion thread?')}
          </DialogUI.DialogTitle>
          <DialogUI.DialogDescription>{desc}</DialogUI.DialogDescription>
        </DialogUI.DialogHeader>
        <label htmlFor={checkboxId} className="flex items-start gap-2 text-xs text-triad-text-2">
          <Checkbox
            id={checkboxId}
            checked={confirmed}
            disabled={submitting}
            onCheckedChange={(checked) => onConfirmedChange(checked === true)}
          />
          <span>{confirm}</span>
        </label>
        {error ? (
          <p role="alert" className="text-2xs break-words text-triad-danger">
            {error}
          </p>
        ) : null}
        <DialogUI.DialogFooter>
          <Button
            type="button"
            variant="ghost"
            data-dialog-cancel=""
            disabled={submitting}
            onClick={() => onOpenChange(false)}
          >
            {t('triad.discuss.cancel', 'Cancel')}
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={!confirmed || submitting}
            onClick={() => onConfirm(confirmed)}
          >
            {t('triad.discuss.deleteConfirm', 'Delete thread')}
          </Button>
        </DialogUI.DialogFooter>
      </DialogUI.DialogContent>
    </DialogUI.Dialog>
  )
}

type Props = {
  selectedProject: TriadProjectOption | null
  detectedAgents: readonly string[]
}

export function TriadDiscussView({ selectedProject, detectedAgents }: Props): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const threads = useTriadPhase2Store((s) => s.threads)
  const archiveHint = useTriadPhase2Store((s) => s.archiveHint)
  const threadsOk = useTriadPhase2Store((s) => s.threadsOk)
  const threadsWarning = useTriadPhase2Store((s) => s.threadsWarning)
  const messages = useTriadPhase2Store((s) => s.messages)
  const threadDeltas = useTriadPhase2Store((s) => s.threadDeltas)
  const error = useTriadPhase2Store((s) => s.error)
  const loadThreads = useTriadPhase2Store((s) => s.loadThreads)
  const createThread = useTriadPhase2Store((s) => s.createThread)
  const readMessages = useTriadPhase2Store((s) => s.readMessages)
  const sendMention = useTriadPhase2Store((s) => s.sendMention)
  const deleteThread = useTriadPhase2Store((s) => s.deleteThread)
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null)
  const [newId, setNewId] = useState('')
  const [newTitle, setNewTitle] = useState('')
  const [content, setContent] = useState('')
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<string | null>(null)
  const [persistError, setPersistError] = useState<string | null>(null)
  const [lastDispatch, setLastDispatch] = useState<TriadSendThreadMentionPayload | null>(null)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deleteConfirmed, setDeleteConfirmed] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const setDeleteDialogOpen = (next: boolean): void => {
    setDeleteError(null)
    setDeleteConfirmed(false)
    setDeleteOpen(next)
  }
  const insertMention = (agent: string): void => setContent((c) => `${c.trimEnd()} @${agent} `)

  const projectId = selectedProject?.id ?? null
  useEffect(() => {
    if (projectId !== null) {
      void loadThreads(projectId)
    }
  }, [projectId, loadThreads])

  const projectThreads = threads.filter((item) => item.projectId === projectId)
  const thread: TriadDiscussionThread | null =
    projectThreads.find((item) => item.id === selectedThreadId) ?? projectThreads[0] ?? null
  const threadId = thread?.id ?? null
  useEffect(() => {
    if (threadId !== null) {
      void readMessages(threadId)
    }
  }, [threadId, readMessages])

  const selectThread = (id: string): void => {
    setSelectedThreadId(id)
    setFeedback(null)
    setPersistError(null)
    setLastDispatch(null)
  }

  const handleCreate = async (): Promise<void> => {
    if (selectedProject === null || busy) {
      return
    }
    const id = newId.trim()
    const title = newTitle.trim()
    if (id.length === 0 || title.length === 0) {
      setFeedback(t('triad.discuss.createInvalid', 'Enter both a thread id and a title.'))
      return
    }
    setBusy(true)
    setFeedback(null)
    const result = await createThread({ id, projectId: selectedProject.id, title })
    setBusy(false)
    if (!result.ok) {
      setFeedback(`${result.code}: ${result.message}`)
      return
    }
    setNewId('')
    setNewTitle('')
    setSelectedThreadId(result.value.id)
  }

  const handleSend = async (): Promise<void> => {
    if (thread === null || busy) {
      return
    }
    const text = content.trim()
    if (text.length === 0) {
      return
    }
    setBusy(true)
    setFeedback(null)
    setPersistError(null)
    setLastDispatch(null)
    const payload = await sendMention({
      threadId: thread.id,
      messageId: `msg-${createNonSecureContextUuid()}`,
      content: text,
      knownAgents: [...detectedAgents]
    })
    setBusy(false)
    setLastDispatch(payload)
    if (payload.persistenceError) {
      setPersistError(payload.persistenceError)
    }
    if (payload.message !== null) {
      setContent('')
    }
  }

  const handleDeleteConfirm = async (confirmed: boolean): Promise<void> => {
    if (thread === null || confirmed !== true || busy) {
      return
    }
    setBusy(true)
    setDeleteError(null)
    const result = await deleteThread({
      threadId: thread.id,
      projectId: thread.projectId,
      confirmedBySecurityDialog: confirmed
    })
    setBusy(false)
    if (!result.ok) {
      setDeleteError(`${result.code}: ${result.message}`)
      return
    }
    setDeleteDialogOpen(false)
    setSelectedThreadId(null)
  }

  const idLabel = t('triad.discuss.threadId', 'Thread id')
  const titleLabel = t('triad.discuss.threadTitle', 'Thread title')
  const createLabel = t('triad.discuss.create', 'Create thread')
  const deleteLabel = t('triad.discuss.delete', 'Delete thread')
  const sendLabel = t('triad.discuss.send', 'Send')
  const messageLabel = t('triad.discuss.message', 'Message with @agent mentions')
  const emptyMessagesLabel = t('triad.discuss.emptyMessages', 'No messages in this thread yet.')
  const noProjectLabel = t('triad.discuss.noProject', 'Select a project to open threads.')
  const warningText =
    threadsWarning ?? t('triad.discuss.threadsWarning', 'Some thread data could not be loaded.')
  const canSend = content.trim().length > 0 && !busy
  const persistText =
    persistError === null
      ? null
      : t('triad.discuss.persistenceError', 'Message not saved: {{message}}', {
          message: persistError
        })
  const archiveText =
    archiveHint?.shouldSuggestArchive === true
      ? t(
          'triad.discuss.archiveHint',
          '{{count}} threads (soft limit {{limit}}). Consider archiving old ones.',
          { count: archiveHint.count, limit: archiveHint.softLimit }
        )
      : null
  const visibleMessages = threadId === null ? [] : messages.filter((m) => m.threadId === threadId)
  const liveDelta = threadId === null ? undefined : threadDeltas[threadId]
  const mentionProps = { detectedAgents, draft: content, disabled: busy, onInsert: insertMention }

  return (
    <section className="space-y-3" data-triad-discuss-view="">
      {selectedProject === null ? (
        <p className={cn(CARD, 'border-dashed p-5 text-center text-xs text-triad-text-2')}>
          {noProjectLabel}
        </p>
      ) : (
        <>
          {error ? <p className={ERR}>{error}</p> : null}
          {threadsOk ? null : <p className={WARN}>{warningText}</p>}
          {archiveText ? <p className={WARN}>{archiveText}</p> : null}
          <div className={cn(CARD, 'space-y-2 p-2.5')}>
            <h3 className={H3}>{t('triad.discuss.threadsHeading', 'Threads')}</h3>
            {projectThreads.length > 0 ? (
              <ul className="space-y-1.5">
                {projectThreads.map((item) => (
                  <li key={item.id}>
                    <Act p={{ s: 'xs', d: busy, on: () => selectThread(item.id) }}>
                      {item.title}
                    </Act>
                  </li>
                ))}
              </ul>
            ) : (
              <p className={MUTED}>{t('triad.discuss.noThreads', 'No discussion threads yet.')}</p>
            )}
          </div>
          <div className={cn(CARD, 'space-y-2 p-2.5')}>
            <h3 className={H3}>{t('triad.discuss.createHeading', 'New thread')}</h3>
            <div className="grid gap-2 sm:grid-cols-2">
              <Field v={newId} l={idLabel} d={busy} set={setNewId} />
              <Field v={newTitle} l={titleLabel} d={busy} set={setNewTitle} />
            </div>
            <Act p={{ s: 'xs', d: busy, on: () => void handleCreate() }}>{createLabel}</Act>
          </div>
          {thread === null ? null : (
            <div className={cn(CARD, 'space-y-3 p-3')}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h3 className={H3}>{thread.title}</h3>
                  <p className={MUTED}>{thread.id}</p>
                </div>
                <Act
                  p={{ s: 'xs', v: 'destructive', d: busy, on: () => setDeleteDialogOpen(true) }}
                >
                  {deleteLabel}
                </Act>
              </div>
              {visibleMessages.length === 0 ? (
                <p className={MUTED}>{emptyMessagesLabel}</p>
              ) : (
                <ul className="space-y-1.5">
                  {visibleMessages.map((message) => (
                    <MessageRow key={message.id} message={message} locale={intlLocale} />
                  ))}
                </ul>
              )}
              {liveDelta ? <pre className={STREAM}>{liveDelta}</pre> : null}
              <div className="space-y-2">
                <TriadDiscussMentionBar {...mentionProps} />
                <Textarea
                  rows={3}
                  value={content}
                  disabled={busy}
                  aria-label={messageLabel}
                  placeholder={messageLabel}
                  onChange={(event) => setContent(event.target.value)}
                />
                <Act p={{ s: 'xs', d: !canSend, on: () => void handleSend() }}>{sendLabel}</Act>
              </div>
              {persistText ? <p className={ERR}>{persistText}</p> : null}
              {lastDispatch && lastDispatch.message === null ? (
                <div className={cn(ALERT, 'space-y-1.5')}>
                  <p>{t('triad.discuss.dispatchResult', 'Dispatch receipts')}</p>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {lastDispatch.dispatches.map((dispatch) => (
                      <Badge key={dispatch.operationId} variant="compactOutline">
                        {`@${dispatch.targetAgent} ${dispatch.status}`}
                      </Badge>
                    ))}
                  </div>
                </div>
              ) : null}
            </div>
          )}
          {feedback ? <p className={FEEDBACK}>{feedback}</p> : null}
          <DeleteThreadDialog
            open={deleteOpen}
            submitting={busy}
            error={deleteError}
            confirmed={deleteConfirmed}
            onConfirmedChange={setDeleteConfirmed}
            onOpenChange={setDeleteDialogOpen}
            onConfirm={(confirmed) => void handleDeleteConfirm(confirmed)}
          />
        </>
      )}
    </section>
  )
}
