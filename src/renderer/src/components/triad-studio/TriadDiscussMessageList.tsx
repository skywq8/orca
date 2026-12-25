import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import CommentMarkdown from '@/components/comment-markdown/CommentMarkdown'
import { useClipboardTextCopyFeedback } from '@/hooks/clipboard/use-clipboard-text-copy-feedback'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { TriadThreadMessage } from '../../../../shared/triad-studio/triad-mention-contract'
import { copySafeText, formatTriadFlowGoalFromMessage } from './triad-discuss-message-format'

const MUTED = 'text-2xs text-triad-text-3'
const ROW = 'space-y-1.5 rounded-lg border p-2.5'
const AGENT_ROW = cn(ROW, 'border-triad-border bg-triad-panel-field')
const USER_ROW = cn(ROW, 'ml-auto max-w-[90%] border-triad-beam/50 bg-triad-surface/90')
const SYSTEM_ROW = cn(ROW, 'border-triad-border border-dashed bg-triad-surface/80')
const STREAM_ROW = cn(ROW, 'border-triad-beam/50 bg-triad-panel-field')
const ACTION_BAR = 'flex flex-wrap items-center gap-1.5'
const BADGE_BAR = 'flex flex-wrap items-center gap-1.5'

export type ActOptions = {
  on: () => void
  d?: boolean
  v?: 'default' | 'outline' | 'ghost' | 'destructive' | 'secondary'
  s?: 'xs' | 'sm'
  cur?: boolean
  cancel?: boolean
}

type ActProps = { p: ActOptions; children?: React.ReactNode }

export function Act({ p, children }: ActProps): React.JSX.Element {
  const { on, d, v, s, cur, cancel } = p
  return (
    <Button
      type="button"
      size={s ?? 'sm'}
      variant={v ?? 'default'}
      disabled={d}
      aria-current={cur ? 'true' : undefined}
      data-dialog-cancel={cancel ? '' : undefined}
      onClick={on}
    >
      {children}
    </Button>
  )
}

type CopyButtonProps = { text: string }

function CopyButton({ text }: CopyButtonProps): React.JSX.Element {
  const t = useTranslate()
  const { canCopy, copyText, status } = useClipboardTextCopyFeedback(text)
  const label =
    status === 'copied' ? t('triad.discuss.copied', 'Copied') : t('triad.discuss.copy', 'Copy')
  return (
    <Button
      type="button"
      size="xs-compact"
      variant="ghost-muted"
      disabled={!canCopy}
      onClick={() => void copyText()}
    >
      {label}
    </Button>
  )
}

type PromoteButtonProps = { content: string; onPromoteToFlow: (goal: string) => void }

function PromoteButton({ content, onPromoteToFlow }: PromoteButtonProps): React.JSX.Element {
  const t = useTranslate()
  const goal = formatTriadFlowGoalFromMessage(content)
  return (
    <Button
      type="button"
      size="xs-compact"
      variant="outline"
      disabled={goal.length === 0}
      onClick={() => onPromoteToFlow(goal)}
    >
      {t('triad.discuss.promoteToFlow', 'Send to Flow')}
    </Button>
  )
}

type MessageRowProps = {
  message: TriadThreadMessage
  locale: string
  onPromoteToFlow?: (goal: string) => void
}

function MessageRow({ message, locale, onPromoteToFlow }: MessageRowProps): React.JSX.Element {
  const isUser = message.role === 'user'
  const isAgent = message.role === 'agent'
  const rowClass = isUser ? USER_ROW : isAgent ? AGENT_ROW : SYSTEM_ROW
  return (
    <li className={rowClass} data-triad-discuss-role={message.role}>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-2xs font-medium text-triad-text-1">{message.author}</span>
        <span className={MUTED}>{new Date(message.createdAt).toLocaleString(locale)}</span>
      </div>
      {isAgent ? (
        <CommentMarkdown
          content={message.content}
          variant="compact"
          singleTildeStrikethrough={false}
          className="text-xs text-triad-text-1"
        />
      ) : (
        <p className="text-xs break-words whitespace-pre-wrap text-triad-text-1">
          {message.content}
        </p>
      )}
      {message.mentions.length > 0 || message.dispatches.length > 0 ? (
        <div className={BADGE_BAR}>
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
      <div className={ACTION_BAR}>
        <CopyButton text={copySafeText(message.content)} />
        {isAgent && onPromoteToFlow ? (
          <PromoteButton content={message.content} onPromoteToFlow={onPromoteToFlow} />
        ) : null}
      </div>
    </li>
  )
}

type LiveDeltaRowProps = {
  liveDelta: string
  onPromoteToFlow?: (goal: string) => void
}

function LiveDeltaRow({ liveDelta, onPromoteToFlow }: LiveDeltaRowProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <li className={STREAM_ROW} data-triad-discuss-stream="">
      <span className="text-2xs font-medium text-triad-text-1">
        {t('triad.discuss.liveReply', 'Live reply')}
      </span>
      <CommentMarkdown
        content={liveDelta}
        growing={true}
        variant="compact"
        singleTildeStrikethrough={false}
        className="text-xs text-triad-text-1"
      />
      <div className={ACTION_BAR}>
        <CopyButton text={copySafeText(liveDelta)} />
        {onPromoteToFlow ? (
          <PromoteButton content={liveDelta} onPromoteToFlow={onPromoteToFlow} />
        ) : null}
      </div>
    </li>
  )
}

type TriadDiscussMessageListProps = {
  messages: readonly TriadThreadMessage[]
  liveDelta?: string
  locale: string
  onPromoteToFlow?: (goal: string) => void
}

export function TriadDiscussMessageList({
  messages,
  liveDelta,
  locale,
  onPromoteToFlow
}: TriadDiscussMessageListProps): React.JSX.Element {
  const t = useTranslate()
  if (messages.length === 0 && !liveDelta) {
    return (
      <p className={MUTED}>{t('triad.discuss.emptyMessages', 'No messages in this thread yet.')}</p>
    )
  }
  return (
    <ul className="space-y-2">
      {messages.map((message) => (
        <MessageRow
          key={message.id}
          message={message}
          locale={locale}
          onPromoteToFlow={onPromoteToFlow}
        />
      ))}
      {liveDelta ? <LiveDeltaRow liveDelta={liveDelta} onPromoteToFlow={onPromoteToFlow} /> : null}
    </ul>
  )
}
