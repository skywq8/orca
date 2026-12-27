import { translate } from '@/i18n/i18n'
import type { TriadMergePreloadApi } from '../../../../../shared/triad-studio/triad-merge-contract'
import type { TriadGuardResult } from '../../../../../shared/triad-studio/triad-types'

function desktopOnlyMessage(): string {
  return translate('triad.web.desktopOnly', 'Triad Mode requires the Orca desktop app.')
}

export function createWebTriadMergeApi(): TriadMergePreloadApi {
  const failure = (): TriadGuardResult<never> => ({
    ok: false,
    code: 'desktop_only',
    message: desktopOnlyMessage()
  })
  return {
    previewBigMerge: () => Promise.resolve(failure()),
    executeBigMerge: () => Promise.resolve(failure()),
    completeBigMerge: () => Promise.resolve(failure()),
    abortBigMerge: () => Promise.resolve(failure())
  }
}
