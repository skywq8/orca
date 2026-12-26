import { translate } from '@/i18n/i18n'
import type { TriadGroupsPreloadApi } from '../../../../../shared/triad-studio/triad-group-preload-types'
import type { TriadGuardResult } from '../../../../../shared/triad-studio/triad-types'

function desktopOnlyMessage(): string {
  return translate('triad.web.desktopOnly', 'Triad Mode requires the Orca desktop app.')
}

export function createWebTriadGroupsApi(): TriadGroupsPreloadApi {
  const failure = (): TriadGuardResult<never> => ({
    ok: false,
    code: 'desktop_only',
    message: desktopOnlyMessage()
  })
  return {
    listGroups: () => Promise.resolve({ ok: false, groups: [], warnings: [desktopOnlyMessage()] }),
    saveGroup: () => Promise.resolve(failure()),
    deleteGroup: () => Promise.resolve(failure()),
    startGroup: () => Promise.resolve(failure()),
    cancelGroup: () => Promise.resolve(failure()),
    auditGroupScope: () => Promise.resolve(failure()),
    listGroupDiffs: () => Promise.resolve({ ok: false, diffs: {}, error: desktopOnlyMessage() })
  }
}
