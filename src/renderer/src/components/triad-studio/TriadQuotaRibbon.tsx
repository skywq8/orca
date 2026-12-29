import { ChevronDown, Loader2, RefreshCw } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  selectTriadQuotaItems,
  type TriadQuotaRibbonItem
} from '../../../../shared/triad-studio/triad-quota-catalog'
import type { TriadQuotaBadgeStatus } from '../../../../shared/triad-studio/triad-types'

const RING_RADIUS = 7
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS
const DIRECT_REFRESH_PROVIDERS: ReadonlySet<TriadQuotaRibbonItem['provider']> = new Set([
  'antigravity',
  'claude',
  'codex',
  'deepseek',
  'zcode',
  'kimi',
  'copilot',
  'cursor',
  'grok',
  'opencode-go'
])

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

function refreshProvider(provider: TriadQuotaRibbonItem['provider']): Promise<void> {
  return DIRECT_REFRESH_PROVIDERS.has(provider)
    ? appStoreActions.refreshProviderUsage(provider)
    : appStoreActions.refreshRateLimits()
}

function ProviderRing({
  item,
  spinning
}: {
  item: TriadQuotaRibbonItem
  spinning: boolean
}): React.JSX.Element {
  if (spinning || item.status === 'fetching') {
    return <Loader2 className="size-3 shrink-0 animate-spin text-triad-signal" aria-hidden="true" />
  }
  return (
    <svg viewBox="0 0 18 18" className="size-4 shrink-0 -rotate-90" aria-hidden="true">
      <circle
        cx="9"
        cy="9"
        r={RING_RADIUS}
        fill="none"
        strokeWidth="2"
        className="stroke-triad-quota-track"
      />
      {item.usedPercent === null ? null : (
        <circle
          cx="9"
          cy="9"
          r={RING_RADIUS}
          fill="none"
          strokeWidth="2"
          strokeLinecap="round"
          strokeDasharray={RING_CIRCUMFERENCE}
          strokeDashoffset={RING_CIRCUMFERENCE * (1 - item.usedPercent / 100)}
          className={ringToneClass(item.status)}
        />
      )}
    </svg>
  )
}

function ProviderTooltip({ item }: { item: TriadQuotaRibbonItem }): React.JSX.Element {
  return (
    <div className="max-w-64 space-y-0.5">
      <div className="font-medium">{item.label}</div>
      <div className="text-2xs opacity-80">{item.detail}</div>
      {item.balanceSummaryText ? (
        <div className="text-2xs opacity-80">{item.balanceSummaryText}</div>
      ) : null}
    </div>
  )
}

export function TriadQuotaRibbon({ className }: { className?: string }): React.JSX.Element {
  const t = useTranslate()
  const rateLimits = useAppStoreKey('rateLimits')
  const [refreshing, setRefreshing] = useState(false)
  const [busyProvider, setBusyProvider] = useState<string | null>(null)
  const activeItems = selectTriadQuotaItems(rateLimits)
  const allItems = selectTriadQuotaItems(rateLimits, { showAll: true })
  const anyBusy = refreshing || busyProvider !== null

  useEffect(() => {
    void appStoreActions.fetchRateLimits()
  }, [])

  const handleRefreshAll = (): void => {
    if (anyBusy) {
      return
    }
    setRefreshing(true)
    void appStoreActions.refreshRateLimits().finally(() => setRefreshing(false))
  }

  const handleRefreshProvider = (provider: TriadQuotaRibbonItem['provider']): void => {
    if (anyBusy) {
      return
    }
    setBusyProvider(provider)
    void refreshProvider(provider).finally(() => setBusyProvider(null))
  }

  return (
    <div className={cn('flex items-center gap-1.5', className)} data-triad-quota-ribbon="">
      {activeItems.length > 0 ? (
        <ul
          className="flex items-center gap-1.5"
          aria-label={t('triad.quota.label', 'Provider quota')}
        >
          {activeItems.map((item) => (
            <li key={item.provider}>
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    onClick={() => handleRefreshProvider(item.provider)}
                    disabled={anyBusy}
                    className="flex h-6 items-center gap-1 rounded-full border border-triad-border bg-triad-raised px-1.5 text-2xs text-triad-text-2 tabular-nums transition-colors hover:border-triad-border-strong focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-60"
                    data-triad-quota-provider={item.provider}
                    aria-label={t('triad.quota.itemAria', '{{provider}} quota: {{detail}}', {
                      provider: item.label,
                      detail: item.detail
                    })}
                  >
                    <span className="text-2xs font-medium text-triad-text-3" aria-hidden="true">
                      {item.shortCode}
                    </span>
                    <ProviderRing item={item} spinning={busyProvider === item.provider} />
                    <span className="max-w-28 truncate leading-none">{item.displayText}</span>
                  </button>
                </TooltipTrigger>
                <TooltipContent side="bottom" sideOffset={6}>
                  <ProviderTooltip item={item} />
                </TooltipContent>
              </Tooltip>
            </li>
          ))}
        </ul>
      ) : null}
      <Popover>
        <PopoverTrigger asChild>
          <Button
            type="button"
            size={activeItems.length === 0 ? 'xs' : 'icon-xs'}
            variant="ghost"
            aria-label={t('triad.quota.showAll', 'All provider quotas')}
            data-triad-quota-expand=""
          >
            {activeItems.length === 0 ? t('triad.quota.shortLabel', 'Quotas') : null}
            <ChevronDown className="size-3" aria-hidden="true" />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="end"
          sideOffset={6}
          tone="panel"
          scrollable
          className="w-80"
          data-triad-quota-panel=""
        >
          <div className="border-b border-triad-border px-3 py-2 text-xs font-semibold text-triad-text-1">
            {t('triad.quota.showAll', 'All provider quotas')}
          </div>
          <div className="space-y-0.5 p-1">
            {allItems.map((item) => (
              <button
                key={item.provider}
                type="button"
                onClick={() => handleRefreshProvider(item.provider)}
                disabled={anyBusy}
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-60"
                data-triad-quota-provider={item.provider}
                aria-label={t('triad.quota.refreshProvider', 'Refresh {{provider}} quota', {
                  provider: item.label
                })}
              >
                <span
                  className="w-5 shrink-0 text-2xs font-medium text-triad-text-3"
                  aria-hidden="true"
                >
                  {item.shortCode}
                </span>
                <ProviderRing item={item} spinning={busyProvider === item.provider} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium text-triad-text-1">{item.label}</span>
                  <span className="block truncate text-2xs text-triad-text-3">{item.detail}</span>
                </span>
                <span className="shrink-0 text-triad-text-2 tabular-nums">{item.displayText}</span>
              </button>
            ))}
          </div>
        </PopoverContent>
      </Popover>
      <Button
        type="button"
        size="icon-xs"
        variant="ghost"
        onClick={handleRefreshAll}
        disabled={anyBusy}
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
