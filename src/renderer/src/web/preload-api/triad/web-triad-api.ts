import { translate } from '@/i18n/i18n'
import { createDefaultTriadConfig } from '../../../../../shared/triad-studio/triad-config-codec'
import type { TriadPreloadApi } from '../../../../../shared/triad-studio/triad-types'

function desktopOnlyError() {
  return {
    ok: false as const,
    code: 'desktop_only',
    message: translate('triad.web.desktopOnly', 'Triad Mode requires the Orca desktop app.')
  }
}

export function createWebTriadApi(): TriadPreloadApi {
  return {
    getCapabilities: () => Promise.resolve({ supported: false, reason: 'desktop-only' }),
    getSnapshot: () =>
      Promise.resolve({
        seq: 0,
        config: createDefaultTriadConfig(),
        runs: [],
        activeRunId: null,
        configDiagnostics: { loadFailed: false, warnings: [] }
      }),
    saveConfig: () => Promise.resolve(desktopOnlyError()),
    startPipeline: () => Promise.resolve(desktopOnlyError()),
    approveGate: () => Promise.resolve(desktopOnlyError()),
    startArena: () => Promise.resolve(desktopOnlyError()),
    selectArenaWinner: () => Promise.resolve(desktopOnlyError()),
    cleanupArenaWorktrees: () => Promise.resolve(desktopOnlyError()),
    cancelRun: () => Promise.resolve(desktopOnlyError()),
    openInOrca: () => Promise.resolve(desktopOnlyError()),
    onEvent: () => () => {}
  }
}
