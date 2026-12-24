import { translate } from '@/i18n/i18n'
import type { TriadPlaybookMetaPreloadApi } from '../../../../../shared/triad-studio/triad-playbook-channels'

function desktopOnlyMessage(): string {
  return translate('triad.web.desktopOnly', 'Triad Mode requires the Orca desktop app.')
}

export function createWebTriadPlaybookMetaApi(): TriadPlaybookMetaPreloadApi {
  const failure = () => ({
    ok: false as const,
    code: 'desktop_only',
    message: desktopOnlyMessage()
  })
  return {
    listPlaybookMeta: () =>
      Promise.resolve({ ok: false, meta: {}, warnings: [desktopOnlyMessage()] }),
    savePlaybookMeta: () => Promise.resolve(failure()),
    deletePlaybookMeta: () => Promise.resolve(failure())
  }
}
