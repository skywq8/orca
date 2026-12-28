import { useEffect, useRef, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Checkbox } from '@/components/ui/checkbox'
import * as DialogUI from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useTriadPhase2Store } from '@/store/triad-studio/triad-phase2-store'
import { createNonSecureContextUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import { appendMentionToDraft } from '../../../../shared/triad-studio/triad-mention-contract'
import type { TriadSendThreadMentionPayload } from '../../../../shared/triad-studio/triad-phase2-channels'
import { buildTriadThreadId } from './triad-discuss-message-format'
import { TriadDiscussMentionBar } from './TriadDiscussMentionBar'
import { Act, TriadDiscussMessageList } from './TriadDiscussMessageList'
import type { TriadProjectOption } from './triad-studio-selectors'

const CARD = 'rounded-lg border border-triad-border triad-panel-frost bg-triad-surface/85'
const ALERT = 'rounded-md border border-triad-border p-2.5 text-2xs break-words text-triad-text-2'
const ERR = cn(ALERT, 'border-triad-ember/60 bg-triad-surface/95 text-triad-danger')
const WARN = cn(ALERT, 'border-triad-ember/60 bg-triad-surface/95')
const MUTED = 'text-2xs text-triad-text-3'
const H3 = 'text-xs font-medium text-triad-text-1'
const FEEDBACK = 'text-2xs break-words text-triad-text-2'

type DeleteDialogProps = {
  open: boolean
  submitting: boolean
  error: string | null
  confirmed: boolean
  onOpenChange: (open: boolean) => void
  onConfirm: (confirmed: boolean) => void
  onConfirmedChange: (checked: boolean) => void
}

function DeleteThreadDialog(props: DeleteDialogProps): React.JSX.Element {
  const { open, submitting, error, onOpenChange, onConfirm, confirmed, onConfirmedChange } = props
  const t = useTranslate()
  const checkboxId = 'triad-discuss-delete-confirm'
  const title = t('triad.discuss.deleteTitle', 'Delete discussion thread?')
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
          <DialogUI.DialogTitle>{title}</DialogUI.DialogTitle>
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
        {error ? <p className={ERR}>{error}</p> : null}
        <DialogUI.DialogFooter>
          <Act p={{ v: 'ghost', cancel: true, d: submitting, on: () => onOpenChange(false) }}>
            {t('triad.discuss.cancel', 'Cancel')}
          </Act>
          <Act
            p={{ v: 'destructive', d: !confirmed || submitting, on: () => onConfirm(confirmed) }}
          >
            {t('triad.discuss.deleteConfirm', 'Delete thread')}
          </Act>
        </DialogUI.DialogFooter>
      </DialogUI.DialogContent>
    </DialogUI.Dialog>
  )
}

type Props = {
  selectedProject: TriadProjectOption | null
  detectedAgents: readonly string[]
  onPromoteToFlow?: (goal: string) => void
  focusTitleSignal?: number | undefined
}

export function TriadDiscussView(props: Props): React.JSX.Element {
  const { selectedProject, detectedAgents, onPromoteToFlow, focusTitleSignal } = props
  const t = useTranslate()
  const locale = useIntlLocale()
  const titleInputRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (focusTitleSignal === undefined || focusTitleSignal <= 0) {
      return
    }
    titleInputRef.current?.focus()
  }, [focusTitleSignal])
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
  const insertMention = (agent: string): void => setContent((c) => appendMentionToDraft(c, agent))

  const projectId = selectedProject?.id ?? null
  const projectThreads = threads.filter((item) => item.projectId === projectId)
  const thread =
    projectThreads.find((item) => item.id === selectedThreadId) ?? projectThreads[0] ?? null
  const threadId = thread?.id ?? null
  useEffect(() => {
    if (projectId !== null) {
      void loadThreads(projectId)
    }
  }, [projectId, loadThreads])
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
    const title = newTitle.trim()
    if (title.length === 0) {
      setFeedback(t('triad.discuss.createInvalid', 'Enter a title to create a thread.'))
      return
    }
    setBusy(true)
    setFeedback(null)
    const result = await createThread({
      id: buildTriadThreadId(title),
      projectId: selectedProject.id,
      title
    })
    setBusy(false)
    if (!result.ok) {
      setFeedback(`${result.code}: ${result.message}`)
      return
    }
    setNewTitle('')
    setSelectedThreadId(result.value.id)
  }

  const handleSend = async (): Promise<void> => {
    const text = content.trim()
    if (thread === null || busy || text.length === 0) {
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
    setContent(payload.message === null ? content : '')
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

  const warningText =
    threadsWarning ?? t('triad.discuss.threadsWarning', 'Some thread data could not be loaded.')
  const canCreate = !busy && newTitle.trim().length > 0
  const canSend = content.trim().length > 0 && !busy
  const archiveText =
    archiveHint?.shouldSuggestArchive === true
      ? t(
          'triad.discuss.archiveHint',
          '{{count}} threads (soft limit {{limit}}). Consider archiving old ones.',
          { count: archiveHint.count, limit: archiveHint.softLimit }
        )
      : null
  const createLabel = t('triad.discuss.create', 'Create thread')
  const deleteLabel = t('triad.discuss.delete', 'Delete thread')
  const sendLabel = t('triad.discuss.send', 'Send')
  const messageLabel = t('triad.discuss.message', 'Message with @agent mentions')
  const sendHintLabel = t('triad.discuss.sendHint', 'Ctrl/Cmd+Enter to send')
  const noThreadsLabel = t('triad.discuss.noThreads', 'No discussion threads yet.')
  const persistText =
    persistError === null
      ? null
      : t('triad.discuss.persistenceError', 'Message not saved: {{message}}', {
          message: persistError
        })
  const shown = threadId === null ? [] : messages.filter((m) => m.threadId === threadId)
  const liveDelta = threadId === null ? undefined : threadDeltas[threadId]
  const mentionProps = { detectedAgents, draft: content, disabled: busy, onInsert: insertMention }
  const listProps = { messages: shown, liveDelta, locale, onPromoteToFlow }
  const openDelete = (): void => setDeleteDialogOpen(true)

  return (
    <section className="space-y-3" data-triad-discuss-view="">
      {selectedProject === null ? (
        <p className={cn(CARD, 'border-dashed p-5 text-center text-xs text-triad-text-2')}>
          {t('triad.discuss.noProject', 'Select a project to open threads.')}
        </p>
      ) : (
        <>
          {error ? <p className={ERR}>{error}</p> : null}
          {threadsOk ? null : <p className={WARN}>{warningText}</p>}
          {archiveText ? <p className={WARN}>{archiveText}</p> : null}
          <div className={cn(CARD, 'space-y-2 p-2.5')}>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className={H3}>{t('triad.discuss.threadsHeading', 'Threads')}</h3>
              <div className="min-w-36 flex-1 sm:max-w-60">
                <Input
                  ref={titleInputRef}
                  value={newTitle}
                  disabled={busy}
                  aria-label={t('triad.discuss.threadTitle', 'Thread title')}
                  placeholder={t('triad.discuss.createTitlePlaceholder', 'New thread title')}
                  onChange={(event) => setNewTitle(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault()
                      void handleCreate()
                    }
                  }}
                />
              </div>
              <Act p={{ s: 'xs', d: !canCreate, on: () => void handleCreate() }}>{createLabel}</Act>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {projectThreads.length > 0 ? (
                projectThreads.map((item) => {
                  const active = item.id === threadId
                  return (
                    <Act
                      key={item.id}
                      p={{
                        s: 'xs',
                        v: active ? 'secondary' : 'ghost',
                        cur: active,
                        d: busy,
                        on: () => selectThread(item.id)
                      }}
                    >
                      {item.title}
                    </Act>
                  )
                })
              ) : (
                <p className={MUTED}>{noThreadsLabel}</p>
              )}
            </div>
          </div>
          {thread === null ? (
            <div
              className={cn(
                CARD,
                'flex flex-col items-center justify-center gap-2 border-dashed px-6 py-12 text-center'
              )}
            >
              <p className="text-xs font-medium text-triad-text-1">{noThreadsLabel}</p>
              <p className={MUTED}>{messageLabel}</p>
            </div>
          ) : (
            <div className={cn(CARD, 'space-y-3 p-3')}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <h3 className={H3}>{thread.title}</h3>
                </div>
                <Act p={{ s: 'xs', v: 'destructive', d: busy, on: openDelete }}>{deleteLabel}</Act>
              </div>
              <TriadDiscussMessageList {...listProps} />
              <div className="space-y-2">
                <TriadDiscussMentionBar {...mentionProps} />
                <Textarea
                  rows={3}
                  value={content}
                  disabled={busy}
                  aria-label={messageLabel}
                  placeholder={messageLabel}
                  onChange={(event) => setContent(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                      event.preventDefault()
                      void handleSend()
                    }
                  }}
                />
                <div className="flex flex-wrap items-center gap-2">
                  <Act p={{ s: 'xs', d: !canSend, on: () => void handleSend() }}>{sendLabel}</Act>
                  <span className={MUTED}>{sendHintLabel}</span>
                </div>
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
