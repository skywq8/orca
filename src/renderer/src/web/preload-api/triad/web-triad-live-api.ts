import { translate } from '@/i18n/i18n'
import type { TriadLivePreloadApi } from '../../../../../shared/triad-studio/triad-live-bridge-contract'

function desktopOnlyMessage(): string {
  return translate('triad.web.desktopOnly', 'Triad Mode requires the Orca desktop app.')
}

export function createWebTriadLiveApi(): TriadLivePreloadApi {
  return {
    onLiveEvent: () => () => {},
    markManualNodeCompleted: () =>
      Promise.resolve({
        ok: false as const,
        code: 'desktop_only',
        message: desktopOnlyMessage()
      })
  }
}
