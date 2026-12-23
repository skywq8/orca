import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'

const WARN = 'text-2xs break-words text-triad-danger'
const MENTION_PATTERN = /@([A-Za-z0-9][A-Za-z0-9_-]*)/g
const MENTION_LEFT_BLOCKER = /[A-Za-z0-9._%+-]/

function collectUnknownMentions(draft: string, detectedAgents: readonly string[]): string[] {
  const known = new Set(detectedAgents.map((agent) => agent.toLowerCase()))
  const seen = new Set<string>()
  const unknown: string[] = []
  for (const match of draft.matchAll(MENTION_PATTERN)) {
    const token = match[1]
    if (token === undefined) {
      continue
    }
    const atIndex = match.index ?? 0
    if (atIndex > 0) {
      const previous = draft[atIndex - 1]
      if (previous !== undefined && MENTION_LEFT_BLOCKER.test(previous)) {
        continue
      }
    }
    const key = token.toLowerCase()
    if (known.has(key) || seen.has(key)) {
      continue
    }
    seen.add(key)
    unknown.push(token)
  }
  return unknown
}

type TriadDiscussMentionBarProps = {
  detectedAgents: readonly string[]
  draft: string
  disabled: boolean
  onInsert: (agent: string) => void
}

export function TriadDiscussMentionBar({
  detectedAgents,
  draft,
  disabled,
  onInsert
}: TriadDiscussMentionBarProps): React.JSX.Element | null {
  const t = useTranslate()
  const unknown = collectUnknownMentions(draft, detectedAgents)
  if (detectedAgents.length === 0 && unknown.length === 0) {
    return null
  }
  return (
    <div className="space-y-1">
      {detectedAgents.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1">
          <span className="text-2xs text-triad-text-2">
            {t('triad.discuss.mentionHint', 'Insert @agent')}
          </span>
          {detectedAgents.map((agent) => (
            <Button
              key={agent}
              type="button"
              size="xs"
              variant="outline"
              disabled={disabled}
              onClick={() => onInsert(agent)}
            >
              {`@${agent}`}
            </Button>
          ))}
        </div>
      ) : null}
      {unknown.length > 0 ? (
        <p className={WARN} role="status">
          {t('triad.discuss.unknownMentions', "Not detected and won't be dispatched: {{agents}}", {
            agents: unknown.join(', ')
          })}
        </p>
      ) : null}
    </div>
  )
}
