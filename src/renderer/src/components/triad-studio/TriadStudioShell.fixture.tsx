import { createEmptyRateLimitState } from '../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import type {
  ProviderRateLimits,
  RateLimitState,
  RateLimitWindow
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { Repo } from '../../../../shared/repository/repo-types'
import { createDefaultTriadConfig } from '../../../../shared/triad-studio/triad-config-codec'
import { createDefaultTriadDagTemplate } from '../../../../shared/triad-studio/triad-dag-contract'
import type {
  TriadDiscussionThread,
  TriadThreadMessage
} from '../../../../shared/triad-studio/triad-mention-contract'
import type {
  TriadCapabilityState,
  TriadPersistedConfig,
  TriadRunRecord,
  TriadSnapshot
} from '../../../../shared/triad-studio/triad-types'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { useTriadStudioStore } from '@/store/triad-studio/triad-studio-store'
import type { AppState } from '@/store/types'
import TriadStudioShell from './TriadStudioShell'

// Why 1248: the fixture harness viewport is 1280px; this leaves room for the frame padding.
const WIDTH = 1248
const MINUTE = 60_000
const NOW = Date.UTC(2026, 11, 20, 6, 30)
const SUPPORTED: TriadCapabilityState = { supported: true }
const DETECTED: TuiAgent[] = ['antigravity', 'claude', 'codex']

const repo: Repo = {
  id: 'repo-orca',
  path: '/home/fixture/orca',
  displayName: 'orca-triad-studio',
  badgeColor: 'sky',
  addedAt: NOW - 30 * MINUTE
}

const notesFolder = makeFolderWorkspace({
  id: 'folder-notes',
  name: 'research-notes',
  folderPath: '/home/fixture/research-notes'
})

function makeConfig(overrides: Partial<TriadPersistedConfig> = {}): TriadPersistedConfig {
  return {
    ...createDefaultTriadConfig(),
    confirmedByUser: true,
    roles: {
      coordinator: {
        agent: 'claude',
        model: 'claude-sonnet-4-6',
        reasoningEffort: 'high',
        enabled: true
      },
      executor: {
        agent: 'codex',
        model: 'gpt-5.4-codex',
        reasoningEffort: 'medium',
        enabled: true
      },
      advisor: {
        agent: 'antigravity',
        model: 'gemini-3-pro',
        reasoningEffort: 'low',
        enabled: true
      }
    },
    ...overrides
  }
}

function makeSnapshot(overrides: Partial<TriadSnapshot> = {}): TriadSnapshot {
  return {
    seq: 1,
    config: makeConfig(),
    runs: [],
    activeRunId: null,
    configDiagnostics: { loadFailed: false, warnings: [] },
    detectedAgents: ['dsh', 'codebuddy', 'qoder-cn', 'claude'],
    ...overrides
  }
}

function quotaWindow(overrides: Partial<RateLimitWindow> = {}): RateLimitWindow {
  return {
    usedPercent: 42,
    windowMinutes: 300,
    resetsAt: NOW + 90 * MINUTE,
    resetDescription: 'in 1h 30m',
    ...overrides
  }
}

function provider(
  overrides: Partial<ProviderRateLimits> & Pick<ProviderRateLimits, 'provider'>
): ProviderRateLimits {
  return {
    session: null,
    weekly: null,
    updatedAt: NOW,
    error: null,
    status: 'ok',
    ...overrides
  }
}

function quotaState(): RateLimitState {
  return createEmptyRateLimitState({
    antigravity: provider({
      provider: 'antigravity',
      status: 'error',
      error: 'Rate limit request failed'
    }),
    claude: provider({
      provider: 'claude',
      status: 'ok',
      session: quotaWindow(),
      weekly: quotaWindow({ usedPercent: 18, windowMinutes: 10080, resetDescription: 'Thu 09:00' })
    }),
    codex: provider({ provider: 'codex', status: 'fetching' }),
    deepseek: provider({
      provider: 'deepseek',
      prepaidBalance: {
        available: true,
        entries: [{ currencyCode: 'USD', total: 4.2, granted: 0.2, toppedUp: 4 }]
      }
    }),
    deepseekApiKeyConfigured: true
  })
}

const GIT_STORE: Partial<AppState> = {
  repos: [repo],
  folderWorkspaces: [],
  activeRepoId: repo.id,
  detectedAgentIds: DETECTED,
  rateLimits: quotaState()
}

const FOLDER_STORE: Partial<AppState> = {
  ...GIT_STORE,
  folderWorkspaces: [notesFolder],
  activeRepoId: notesFolder.id
}

type BootOptions = {
  capabilities?: TriadCapabilityState
  snapshot?: TriadSnapshot | null
  loading?: boolean
  error?: string | null
  reject?: string
}

const EMPTY_SNAPSHOT = makeSnapshot()

function stubTriadPhase2(): void {
  const p = window.api.triadPhase2
  const d = createDefaultTriadDagTemplate
  const thread: TriadDiscussionThread = JSON.parse(
    '{"version":1,"id":"thread-quota-review","projectId":"repo-orca","title":"Quota ribbon review","archived":false,"createdAt":1797746700000,"updatedAt":1797747960000}'
  )
  const messages: TriadThreadMessage[] = JSON.parse(
    '[{"id":"msg-quota-1","threadId":"thread-quota-review","role":"user","author":"fixture-owner","content":"@claude @codex compare two layouts for the quota ribbon.","mentions":["claude","codex"],"dispatches":[{"operationId":"op-quota-claude","targetAgent":"claude","mode":"parallel","status":"journaled"},{"operationId":"op-quota-codex","targetAgent":"codex","mode":"parallel","status":"queued"}],"createdAt":1797747000000},{"id":"msg-quota-2","threadId":"thread-quota-review","role":"agent","author":"claude","content":"The compact ring keeps the sidebar readable; the wide bar loses detail.","mentions":[],"dispatches":[],"createdAt":1797747300000}]'
  )
  const hint = { shouldSuggestArchive: false, count: 1, softLimit: 50 }
  const m = messages[0] ?? null
  p.listDagTemplates = () => Promise.resolve({ ok: true, templates: [d()], warnings: [] })
  p.saveDagTemplate = (t) => Promise.resolve({ ok: true, value: t })
  p.deleteDagTemplate = () => Promise.resolve({ ok: true })
  p.runDagStep = () => Promise.resolve({ ok: true, paused: false, stalled: false, states: [] })
  p.listThreads = () => Promise.resolve({ ok: true, threads: [thread], archiveHint: hint })
  p.createThread = (i) => Promise.resolve({ ok: true, value: { ...thread, id: i.id } })
  p.readThreadMessages = () => Promise.resolve({ ok: true, value: messages })
  p.sendThreadMention = () => Promise.resolve({ mentions: [], dispatches: [], message: m })
  p.deleteThread = () => Promise.resolve({ ok: true })
}

const PLAYBOOK_META = {
  'default-triad-dag': {
    description: 'Default coordinator, executor, and advisor review workflow.',
    tags: ['review', 'starter'],
    isDefault: true,
    updatedAt: NOW
  }
}

function stubPlaybookMeta(): void {
  window.api.triadPlaybookMeta = {
    listPlaybookMeta: async () => ({ ok: true, meta: PLAYBOOK_META, warnings: [] }),
    savePlaybookMeta: async (input) => ({
      ok: true,
      value:
        input.meta === undefined
          ? PLAYBOOK_META
          : { ...PLAYBOOK_META, [input.templateId]: input.meta }
    }),
    deletePlaybookMeta: async () => ({ ok: true, value: PLAYBOOK_META })
  }
}

function boot(options: BootOptions = {}): void {
  const capabilities = options.capabilities ?? SUPPORTED
  useTriadStudioStore.setState({
    triadModeOpen: true,
    capabilities: options.loading ? null : capabilities,
    snapshot: options.loading ? null : (options.snapshot ?? EMPTY_SNAPSHOT),
    loading: options.loading ?? false,
    error: options.error ?? null
  })
  window.api.triad.onEvent = () => () => undefined
  window.api.triad.getCapabilities = options.reject
    ? () => Promise.reject(new Error(options.reject))
    : () => Promise.resolve(capabilities)
  window.api.triad.getSnapshot = () => Promise.resolve(options.snapshot ?? EMPTY_SNAPSHOT)
  window.api.rateLimits.get = async () => quotaState()
  stubTriadPhase2()
  stubPlaybookMeta()
}

function ShellFrame(): React.JSX.Element {
  return (
    <div className="relative h-[860px] w-full overflow-hidden rounded-lg">
      <TriadStudioShell />
    </div>
  )
}

const AWATING_GATE_RUN: TriadRunRecord = JSON.parse(
  '{"id":"run-pipeline-gate","mode":"pipeline","workspaceKind":"git","projectId":"repo-orca","prompt":"Ship the Triad Phase 1C multi-model console and verify every rendered state.","flowMode":"semi-auto","status":"awaiting_gate","createdAt":1797747480000,"updatedAt":1797748080000,"stages":[{"role":"coordinator","agent":"claude","status":"completed","worktreeId":"wt-pipeline-1","sessionId":"sess-pipeline-1","summary":"Scoped the change set and confirmed the shared contract.","startedAt":1797747480000,"finishedAt":1797747660000},{"role":"executor","agent":"codex","status":"awaiting_gate","worktreeId":"wt-pipeline-1","sessionId":"sess-pipeline-2","summary":"Patch ready for advisor approval before merge.","startedAt":1797747660000},{"role":"advisor","agent":"antigravity","status":"pending"}]}'
)

const ARENA_RUN: TriadRunRecord = JSON.parse(
  '{"id":"run-arena-review","mode":"arena","workspaceKind":"git","projectId":"repo-orca","prompt":"Compare three implementations of the quota ribbon and pick the most robust one.","flowMode":"semi-auto","status":"completed","createdAt":1797745800000,"updatedAt":1797747900000,"winnerCompetitorId":"arena-slot-1","competitors":[{"id":"arena-slot-1","slot":1,"agent":"claude","worktreeId":"wt-arena-claude","branch":"triad/arena-claude","status":"completed","summary":"Winner. Clearest quota ring implementation with tooltip detail.","cleanupEligible":false,"startedAt":1797745800000,"finishedAt":1797747000000},{"id":"arena-slot-2","slot":2,"agent":"codex","worktreeId":"wt-arena-codex","branch":"triad/arena-codex","status":"completed","summary":"Complete but denser layout.","cleanupEligible":true,"startedAt":1797745800000,"finishedAt":1797746880000},{"id":"arena-slot-3","slot":3,"agent":"antigravity","worktreeId":"wt-arena-antigravity","branch":"triad/arena-antigravity","status":"failed","error":"Build failed: missing token import.","cleanupEligible":true,"startedAt":1797745800000,"finishedAt":1797746400000}]}'
)

const DUPLICATED_WARNING = 'roles.advisor.agent: unknown agent "gemini-cli"; reset to empty.'

const LOAD_ERROR = 'Triad main process did not answer the snapshot request.'

const settle = (): Promise<void> =>
  new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))

function clickFirst(selector: string, text?: string): void {
  const candidates = [...document.querySelectorAll(selector)]
  const target = text ? candidates.find((node) => node.textContent?.trim() === text) : candidates[0]
  if (target instanceof HTMLElement) {
    target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
    target.click()
  }
}

export const loading = defineFixture({
  width: WIDTH,
  store: GIT_STORE,
  setup: () => {
    useTriadStudioStore.setState({
      triadModeOpen: true,
      capabilities: null,
      snapshot: null,
      loading: true,
      error: null
    })
    window.api.triad.onEvent = () => () => undefined
    window.api.triad.getCapabilities = () => new Promise<TriadCapabilityState>(() => undefined)
  },
  render: () => <ShellFrame />
})

export const desktopOnly = defineFixture({
  width: WIDTH,
  store: GIT_STORE,
  setup: () => boot({ capabilities: { supported: false, reason: 'desktop-only' }, snapshot: null }),
  render: () => <ShellFrame />
})

export const error = defineFixture({
  width: WIDTH,
  store: GIT_STORE,
  setup: () => boot({ error: LOAD_ERROR, reject: LOAD_ERROR }),
  render: () => <ShellFrame />
})

export const loadFailedNoWarnings = defineFixture({
  width: WIDTH,
  store: GIT_STORE,
  setup: () =>
    boot({
      snapshot: makeSnapshot({
        seq: 4,
        config: makeConfig({ confirmedByUser: false }),
        configDiagnostics: { loadFailed: true, warnings: [] }
      })
    }),
  render: () => <ShellFrame />
})

export const configWarningsDuplicate = defineFixture({
  width: WIDTH,
  store: GIT_STORE,
  setup: () =>
    boot({
      snapshot: makeSnapshot({
        seq: 7,
        configDiagnostics: {
          loadFailed: false,
          warnings: [DUPLICATED_WARNING, DUPLICATED_WARNING]
        }
      })
    }),
  render: () => <ShellFrame />
})

export const readyEmptyFolder = defineFixture({
  width: WIDTH,
  store: FOLDER_STORE,
  setup: () => boot({ snapshot: makeSnapshot({ seq: 2 }) }),
  interact: async () => {
    clickFirst('main [data-slot="tabs-list"] > [data-slot="tabs-trigger"]:last-child')
    await settle()
    clickFirst('aside [data-slot="tabs-list"] [data-slot="tabs-trigger"]:last-child')
    await settle()
  },
  render: () => <ShellFrame />
})

export const pipelineAwaitingGate = defineFixture({
  width: WIDTH,
  store: GIT_STORE,
  setup: () =>
    boot({
      snapshot: makeSnapshot({
        seq: 11,
        runs: [AWATING_GATE_RUN],
        activeRunId: AWATING_GATE_RUN.id
      })
    }),
  interact: async () => {
    clickFirst('main [data-slot="tabs-list"] > [data-slot="tabs-trigger"]:last-child')
    await settle()
  },
  render: () => <ShellFrame />
})

export const arenaWithSecurityDialog = defineFixture({
  width: WIDTH,
  store: GIT_STORE,
  setup: () =>
    boot({
      snapshot: makeSnapshot({
        seq: 12,
        runs: [ARENA_RUN],
        activeRunId: ARENA_RUN.id
      })
    }),
  interact: async () => {
    clickFirst('main [data-slot="tabs-list"] > [data-slot="tabs-trigger"]:last-child')
    await settle()
    clickFirst('button[data-variant="destructive"]')
    await settle()
    clickFirst('#triad-cleanup-confirm-checkbox')
    await settle()
  },
  render: () => <ShellFrame />
})

export const configDrawerUnconfirmed = defineFixture({
  width: WIDTH,
  store: GIT_STORE,
  setup: () =>
    boot({
      snapshot: makeSnapshot({ seq: 8, config: makeConfig({ confirmedByUser: false }) })
    }),
  interact: async () => {
    clickFirst('button[aria-pressed="false"]')
    await settle()
  },
  render: () => <ShellFrame />
})
