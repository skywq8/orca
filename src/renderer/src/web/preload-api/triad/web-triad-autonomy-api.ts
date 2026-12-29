import { translate } from '@/i18n/i18n'
import type { TriadAutonomyPreloadApi } from '../../../../../shared/triad-studio/triad-autonomy-channels'
import type { TriadGuardResult } from '../../../../../shared/triad-studio/triad-types'

function desktopOnlyMessage(): string {
  return translate('triad.web.desktopOnly', 'Triad Mode requires the Orca desktop app.')
}

export function createWebTriadAutonomyApi(): TriadAutonomyPreloadApi {
  const failure = (): TriadGuardResult<never> => ({
    ok: false,
    code: 'desktop_only',
    message: desktopOnlyMessage()
  })
  return {
    startAutonomy: () => Promise.resolve(failure()),
    pauseAutonomy: () => Promise.resolve(failure()),
    getAutonomyStatus: () => Promise.resolve(failure())
  }
}
