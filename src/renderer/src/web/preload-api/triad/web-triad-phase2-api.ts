import { translate } from '@/i18n/i18n'
import { TRIAD_THREADS_PROJECT_SOFT_LIMIT } from '../../../../../shared/triad-studio/triad-mention-contract'
import type {
  TriadDagRunStepResult,
  TriadDagTemplatesListResult,
  TriadPhase2PreloadApi,
  TriadSendThreadMentionPayload,
  TriadThreadListPayload
} from '../../../../../shared/triad-studio/triad-phase2-channels'

function desktopOnlyMessage(): string {
  return translate('triad.web.desktopOnly', 'Triad Mode requires the Orca desktop app.')
}

function desktopOnlyError() {
  return {
    ok: false as const,
    code: 'desktop_only',
    message: desktopOnlyMessage()
  }
}

function emptyTemplates(): TriadDagTemplatesListResult {
  return { ok: false, templates: [], warnings: [desktopOnlyMessage()] }
}

function emptyDagStep(): TriadDagRunStepResult {
  return {
    ok: false,
    code: 'desktop_only',
    message: desktopOnlyMessage(),
    paused: false,
    stalled: false,
    states: []
  }
}

function emptyThreads(): TriadThreadListPayload {
  return {
    ok: false,
    threads: [],
    archiveHint: {
      shouldSuggestArchive: false,
      count: 0,
      softLimit: TRIAD_THREADS_PROJECT_SOFT_LIMIT
    },
    warning: desktopOnlyMessage()
  }
}

function emptyMention(): TriadSendThreadMentionPayload {
  return {
    mentions: [],
    dispatches: [],
    message: null,
    persistenceError: desktopOnlyMessage()
  }
}

export function createWebTriadPhase2Api(): TriadPhase2PreloadApi {
  return {
    listDagTemplates: () => Promise.resolve(emptyTemplates()),
    saveDagTemplate: () => Promise.resolve(desktopOnlyError()),
    deleteDagTemplate: () => Promise.resolve(desktopOnlyError()),
    runDagStep: () => Promise.resolve(emptyDagStep()),
    listThreads: () => Promise.resolve(emptyThreads()),
    createThread: () => Promise.resolve(desktopOnlyError()),
    readThreadMessages: () => Promise.resolve(desktopOnlyError()),
    sendThreadMention: () => Promise.resolve(emptyMention()),
    deleteThread: () => Promise.resolve(desktopOnlyError())
  }
}
