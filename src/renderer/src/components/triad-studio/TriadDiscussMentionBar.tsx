import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { extractUnknownTriadMentions } from '../../../../shared/triad-studio/triad-mention-contract'

const WARN = 'text-2xs break-words text-triad-danger'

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
  const unknown = extractUnknownTriadMentions(draft, detectedAgents)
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
