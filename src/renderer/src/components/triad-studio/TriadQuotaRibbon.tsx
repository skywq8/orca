import { Loader2, RefreshCw } from 'lucide-react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { TRIAD_DEFAULT_AGENT_PRIORITY } from '../../../../shared/triad-studio/triad-channels'
import type {
  TriadQuotaBadgeStatus,
  TriadQuotaSummary
} from '../../../../shared/triad-studio/triad-types'
import { buildTriadQuotaSummaries } from './triad-studio-selectors'

const RING_RADIUS = 7
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS

function providerLabel(provider: string): string {
  switch (provider) {
    case 'antigravity':
      return 'Antigravity'
    case 'claude':
      return 'Claude'
    case 'codex':
      return 'Codex'
    case 'dsh':
      return 'DSH'
    default:
      return provider
  }
}

function providerShortCode(provider: string): string {
  switch (provider) {
    case 'antigravity':
      return 'AG'
    case 'claude':
      return 'CL'
    case 'codex':
      return 'CX'
    case 'dsh':
      return 'DS'
    default:
      return provider.slice(0, 2).toUpperCase()
  }
}

function ringToneClass(status: TriadQuotaBadgeStatus): string {
  switch (status) {
    case 'ok':
      return 'stroke-triad-beam'
    case 'fetching':
      return 'stroke-triad-signal'
    case 'error':
      return 'stroke-triad-ember'
    case 'unavailable':
    case 'not-configured':
      return 'stroke-triad-quota-track'
  }
}

function compactQuotaMark(summary: TriadQuotaSummary): string {
  if (summary.usedPercent !== null) {
    return `${summary.usedPercent}%`
  }
  switch (summary.status) {
    case 'fetching':
      return '···'
    case 'error':
      return '!'
    case 'ok':
    case 'unavailable':
    case 'not-configured':
      return '—'
  }
}

export function TriadQuotaRibbon({ className }: { className?: string }): React.JSX.Element {
  const t = useTranslate()
  const rateLimits = useAppStoreKey('rateLimits')
  const [refreshing, setRefreshing] = useState(false)
  const summaries = buildTriadQuotaSummaries(rateLimits, TRIAD_DEFAULT_AGENT_PRIORITY)

  const handleRefresh = (): void => {
    if (refreshing) {
      return
    }
    setRefreshing(true)
    void appStoreActions.refreshRateLimits().finally(() => setRefreshing(false))
  }

  return (
    <div className={cn('flex items-center gap-1.5', className)} data-triad-quota-ribbon="">
      <ul
        className="flex items-center gap-1.5"
        aria-label={t('triad.quota.label', 'Provider quota')}
      >
        {summaries.map((summary) => (
          <li key={summary.provider}>
            <Tooltip>
              <TooltipTrigger asChild>
                <div
                  className="flex items-center gap-1 rounded-full border border-triad-border bg-triad-raised px-1.5 py-0.5 text-2xs text-triad-text-2 tabular-nums"
                  data-triad-quota-provider={summary.provider}
                  aria-label={t('triad.quota.itemAria', '{{provider}} quota: {{detail}}', {
                    provider: providerLabel(summary.provider),
                    detail: summary.detail
                  })}
                >
                  <span className="text-2xs font-medium text-triad-text-3" aria-hidden="true">
                    {providerShortCode(summary.provider)}
                  </span>
                  <svg
                    viewBox="0 0 18 18"
                    className="size-4 shrink-0 -rotate-90"
                    aria-hidden="true"
                  >
                    <circle
                      cx="9"
                      cy="9"
                      r={RING_RADIUS}
                      fill="none"
                      strokeWidth="2"
                      className="stroke-triad-quota-track"
                    />
                    {summary.usedPercent === null ? null : (
                      <circle
                        cx="9"
                        cy="9"
                        r={RING_RADIUS}
                        fill="none"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeDasharray={RING_CIRCUMFERENCE}
                        strokeDashoffset={RING_CIRCUMFERENCE * (1 - summary.usedPercent / 100)}
                        className={ringToneClass(summary.status)}
                      />
                    )}
                  </svg>
                  <span className="leading-none">{compactQuotaMark(summary)}</span>
                </div>
              </TooltipTrigger>
              <TooltipContent side="bottom" sideOffset={6}>
                <div className="max-w-64 space-y-0.5">
                  <div className="font-medium">{providerLabel(summary.provider)}</div>
                  <div className="text-2xs opacity-80">{summary.detail}</div>
                  {summary.prepaidBalanceText ? (
                    <div className="text-2xs opacity-80">{summary.prepaidBalanceText}</div>
                  ) : null}
                </div>
              </TooltipContent>
            </Tooltip>
          </li>
        ))}
      </ul>
      <Button
        type="button"
        size="icon-xs"
        variant="ghost"
        onClick={handleRefresh}
        disabled={refreshing}
        aria-label={t('triad.quota.refresh', 'Refresh quota')}
      >
        {refreshing ? (
          <Loader2 className="size-3 animate-spin" aria-hidden="true" />
        ) : (
          <RefreshCw className="size-3" aria-hidden="true" />
        )}
      </Button>
    </div>
  )
}
