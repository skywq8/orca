import { translate } from '@/i18n/i18n'
import type { DagRunGuardResult } from '../../../../../shared/triad-studio/triad-dag-run-history'
import type { TriadDagRunPreloadApi } from '../../../../../shared/triad-studio/triad-dag-run-channels'

function desktopOnlyMessage(): string {
  return translate('triad.web.desktopOnly', 'Triad Mode requires the Orca desktop app.')
}

export function createWebTriadDagRunApi(): TriadDagRunPreloadApi {
  const failure = (): DagRunGuardResult<never> => ({
    ok: false,
    code: 'desktop_only',
    message: desktopOnlyMessage()
  })
  return {
    listDagRuns: () => Promise.resolve({ ok: false, runs: [], warnings: [desktopOnlyMessage()] }),
    saveDagRun: () => Promise.resolve(failure()),
    deleteDagRun: () => Promise.resolve(failure()),
    getWorktreeDiffSummary: (input) =>
      Promise.resolve({
        worktreeId: input.worktreeId.trim(),
        available: false,
        fileCount: 0,
        added: 0,
        removed: 0,
        error: desktopOnlyMessage()
      })
  }
}
