import { useEffect } from 'react'
import { hasCustomTitleBar } from '@/app-shell/chrome/app-window-chrome'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useTriadStudioStore } from '@/store/triad-studio/triad-studio-store'
import { TriadModeSwitch } from './TriadModeSwitch'

export default function TriadStudioShell(): React.JSX.Element {
  const t = useTranslate()
  const capabilities = useTriadStudioStore((s) => s.capabilities)
  const snapshot = useTriadStudioStore((s) => s.snapshot)
  const loading = useTriadStudioStore((s) => s.loading)
  const error = useTriadStudioStore((s) => s.error)
  const refreshSnapshot = useTriadStudioStore((s) => s.refreshSnapshot)
  const ensureSubscribed = useTriadStudioStore((s) => s.ensureSubscribed)

  useEffect(() => {
    const unsubscribe = ensureSubscribed()
    void refreshSnapshot()
    return unsubscribe
  }, [ensureSubscribed, refreshSnapshot])

  const roles = snapshot?.config.roles
  const diagnostics = snapshot?.configDiagnostics
  const activeRunCount = snapshot?.runs.length ?? 0
  const unassigned = t('triad.shell.unassigned', 'Unassigned')

  return (
    <div
      data-triad-studio-shell=""
      className="absolute inset-0 z-20 flex flex-col overflow-hidden bg-app-canvas text-foreground"
    >
      <header className="right-sidebar-header-drag flex h-(--app-header-height) min-h-(--app-header-height) shrink-0 items-center justify-between border-b border-border px-3">
        <div className="flex min-w-0 items-center gap-2 pl-[var(--mac-traffic-lights-width,0px)]">
          <div className="window-controls-leading-spacer" />
          <span className="truncate text-xs font-semibold tracking-wide text-foreground">
            {t('triad.shell.title', 'Triad Studio')}
          </span>
        </div>
        <div className="right-sidebar-header-no-drag flex shrink-0 items-center gap-2">
          <TriadModeSwitch />
          {hasCustomTitleBar ? <div className="window-controls-titlebar-spacer" /> : null}
        </div>
      </header>

      <main className="flex flex-1 min-h-0 items-center justify-center p-6">
        {loading ? (
          <div className="rounded-lg border border-border bg-card px-6 py-5 text-sm text-muted-foreground">
            {t('triad.shell.loading', 'Loading Triad Studio state...')}
          </div>
        ) : capabilities?.supported === false ? (
          <div className="max-w-md rounded-lg border border-border bg-card p-6">
            <h2 className="text-sm font-semibold text-foreground">
              {t('triad.shell.desktopOnlyTitle', 'Desktop Only')}
            </h2>
            <p className="mt-2 text-xs text-muted-foreground">
              {t(
                'triad.shell.desktopOnlyBody',
                'Triad Mode requires the Orca desktop app to orchestrate local worktrees and agent sessions.'
              )}
            </p>
          </div>
        ) : error ? (
          <div className="max-w-md rounded-lg border border-border bg-card p-6">
            <h2 className="text-sm font-semibold text-foreground">
              {t('triad.shell.errorTitle', 'Failed to load Triad Studio')}
            </h2>
            <p className="mt-2 text-xs text-muted-foreground">{error}</p>
            <Button
              size="sm"
              variant="outline"
              className="mt-4"
              onClick={() => void refreshSnapshot()}
            >
              {t('triad.shell.retry', 'Retry')}
            </Button>
          </div>
        ) : (
          <div className="w-full max-w-xl rounded-lg border border-border bg-card p-6">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-foreground">
                {t('triad.shell.readyTitle', 'Triad Mode Ready')}
              </h2>
              <span className="text-xs text-muted-foreground">
                {t('triad.shell.seq', 'seq {{value0}}', { value0: snapshot?.seq ?? 0 })}
              </span>
            </div>
            {diagnostics && (diagnostics.loadFailed || diagnostics.warnings.length > 0) ? (
              <div
                role="alert"
                data-triad-config-diagnostics=""
                className="mt-4 rounded-md border border-border bg-muted p-3 text-xs text-muted-foreground"
              >
                <div className="font-medium text-foreground">
                  {t('triad.shell.configDiagnosticsTitle', 'Triad config needs attention')}
                </div>
                {diagnostics.loadFailed ? (
                  <p className="mt-1">
                    {t(
                      'triad.shell.configLoadFailed',
                      'The saved Triad config could not be loaded; saving is disabled until the file is fixed.'
                    )}
                  </p>
                ) : null}
                {diagnostics.warnings.length > 0 ? (
                  <ul className="mt-1 list-disc space-y-1 pl-4">
                    {diagnostics.warnings.map((warning, index) => (
                      <li key={`${index}:${warning}`}>{warning}</li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ) : null}
            <div className="mt-4 grid grid-cols-3 gap-3 text-xs">
              <div className="rounded-md border border-border bg-background p-3">
                <div className="text-muted-foreground">
                  {t('triad.shell.roleCoordinator', 'Coordinator')}
                </div>
                <div className="mt-1 font-medium text-foreground">
                  {roles?.coordinator.enabled ? roles.coordinator.agent : unassigned}
                </div>
              </div>
              <div className="rounded-md border border-border bg-background p-3">
                <div className="text-muted-foreground">
                  {t('triad.shell.roleExecutor', 'Executor')}
                </div>
                <div className="mt-1 font-medium text-foreground">
                  {roles?.executor.enabled ? roles.executor.agent : unassigned}
                </div>
              </div>
              <div className="rounded-md border border-border bg-background p-3">
                <div className="text-muted-foreground">
                  {t('triad.shell.roleAdvisor', 'Advisor')}
                </div>
                <div className="mt-1 font-medium text-foreground">
                  {roles?.advisor.enabled ? roles.advisor.agent : unassigned}
                </div>
              </div>
            </div>
            <p className="mt-4 text-xs text-muted-foreground">
              {t(
                'triad.shell.summary',
                'Active runs: {{count}}. Full Triad Studio views and CDP checks ship in Plan 1C.',
                { count: activeRunCount }
              )}
            </p>
          </div>
        )}
      </main>
    </div>
  )
}
