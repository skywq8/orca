import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'

const STATUS_CARD_CLS =
  'mx-auto mt-6 max-w-md rounded-lg border border-triad-border bg-triad-raised p-6'
const DIAGNOSTICS_CLS =
  'shrink-0 rounded-md border border-triad-ember/60 triad-panel-frost bg-triad-surface/95 p-3 text-xs text-triad-text-2'

type TriadShellStatusCardProps = {
  loading: boolean
  unsupported: boolean
  error: string | null
  onRetry: () => void
}

function resolveShellStatus(
  t: ReturnType<typeof useTranslate>,
  loading: boolean,
  unsupported: boolean,
  error: string | null
): [string, string | null] {
  if (loading) {
    return [t('triad.shell.loading', 'Loading Triad Studio state...'), null]
  }
  if (unsupported) {
    return [
      t('triad.shell.desktopOnlyTitle', 'Desktop Only'),
      t(
        'triad.shell.desktopOnlyBody',
        'Triad Mode requires the Orca desktop app to orchestrate local worktrees and agent sessions.'
      )
    ]
  }
  return [t('triad.shell.errorTitle', 'Failed to load Triad Studio'), error]
}

export function TriadShellStatusCard({
  loading,
  unsupported,
  error,
  onRetry
}: TriadShellStatusCardProps): React.JSX.Element {
  const t = useTranslate()
  const [statusTitle, body] = resolveShellStatus(t, loading, unsupported, error)
  return (
    <div className={STATUS_CARD_CLS}>
      <h2 className="text-sm font-semibold text-triad-text-1">{statusTitle}</h2>
      <p className="mt-2 text-xs break-words text-triad-text-2">{body}</p>
      {error && (
        <Button className="mt-4" variant="outline" size="sm" onClick={onRetry}>
          {t('triad.shell.retry', 'Retry')}
        </Button>
      )}
    </div>
  )
}

type TriadShellDiagnosticsBannerProps = {
  shellError: string | null
  snapshotError: string | null
  loadFailed: boolean
  warnings: readonly string[]
}

export function TriadShellDiagnosticsBanner({
  shellError,
  snapshotError,
  loadFailed,
  warnings
}: TriadShellDiagnosticsBannerProps): React.JSX.Element | null {
  const t = useTranslate()
  const cfgWarn = loadFailed
    ? t(
        'triad.shell.configLoadFailed',
        'The saved Triad config could not be loaded; saving is disabled until the file is fixed.'
      )
    : ''
  const diagText = [shellError, snapshotError, cfgWarn, warnings.join(' · ')]
    .filter(Boolean)
    .join(' · ')
  if (!diagText) {
    return null
  }
  return (
    <div role="alert" data-triad-config-diagnostics="" className={DIAGNOSTICS_CLS}>
      <p className="font-medium text-triad-text-1">
        {t('triad.shell.configDiagnosticsTitle', 'Triad config needs attention')}
      </p>
      <p className="mt-1">{diagText}</p>
    </div>
  )
}
