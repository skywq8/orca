import { errorMessage } from '../../shared/errors/error-message'
import { TRIAD_LIVE_EVENT_CHANNEL } from '../../shared/triad-studio/triad-live-events'
import { mainProcessState } from '../startup/main-process-state'
import { sendToAllFullWindows } from '../window/app-window-routing'
import {
  getStructuredAgentSessionHost,
  onStructuredAgentSessionHostChanged
} from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { HostLaunchContext } from '../runtime/rpc/methods/agent-launch/agent-launch-host-context'
import { agentLaunchSurfaceFactory } from '../runtime/rpc/methods/agent-launch/agent-launch-surfaces'
import { listInstalledWorkspaceAgents } from '../runtime/rpc/methods/preflight/installed-agents'
import type { TriadDagNodeRunner } from './triad-dag-engine'
import { createTriadLiveSessionBridge, type TriadLiveSessionBridge } from './triad-live-event-bus'
import { createTriadLiveRuntime } from './triad-live-runtime'
import type { TriadMentionDeliverToTarget } from './triad-mention-dispatcher'
import {
  collectTriadThreadProjectIds,
  resolveTriadProjectWorktreeTarget
} from './triad-project-worktree-target'
import { createTriadRuntimeAdapter } from './triad-runtime-adapter'
import type { TriadThreadStore } from './triad-thread-store'
import type { TriadRoleMap } from '../../shared/triad-studio/triad-types'

export type TriadPhase2DefaultRuntime = {
  runDagNode: TriadDagNodeRunner
  deliverMentionTarget: TriadMentionDeliverToTarget
  liveBus: TriadLiveSessionBridge
}

type TriadPhase2DefaultRuntimeInput = {
  threadStore: TriadThreadStore
  getRoles?: () => Promise<TriadRoleMap>
}

async function readLatestAssistantText(sessionId: string): Promise<string | null> {
  const host = getStructuredAgentSessionHost()
  if (host === null) {
    return null
  }
  try {
    const page = await host.reads.agentReadPage(sessionId, 10)
    for (const entry of page.entries.toReversed()) {
      if (entry.kind === 'message' && entry.role === 'assistant' && entry.text.trim().length > 0) {
        return entry.text
      }
    }
  } catch (error) {
    console.warn('[triad-live] readLatestAssistantText failed:', errorMessage(error))
    return null
  }
  return null
}

function createSurfaceFactory(operationId: string) {
  const runtime = mainProcessState.core.runtime
  if (runtime === null) {
    return null
  }
  const context: HostLaunchContext = { runtime }
  return agentLaunchSurfaceFactory(context, operationId, 'triad-studio')
}

async function resolveWorktreeTarget(hint: { projectId?: string }) {
  const runtime = mainProcessState.core.runtime
  if (runtime === null) {
    return null
  }
  const listed = await runtime.listManagedWorktrees(undefined, Number.MAX_SAFE_INTEGER)
  return resolveTriadProjectWorktreeTarget({
    hintProjectId: hint.projectId,
    worktrees: listed.worktrees,
    repos: runtime.listRepos(),
    folderWorkspaces: runtime.listFolderWorkspaces()
  })
}

async function resolveThreadProjectId(
  threadStore: TriadThreadStore,
  threadId: string
): Promise<string | null> {
  const runtime = mainProcessState.core.runtime
  if (runtime === null) {
    return null
  }
  const projectIds = collectTriadThreadProjectIds(
    runtime.listRepos(),
    runtime.listFolderWorkspaces()
  )
  for (const projectId of projectIds) {
    const listed = await threadStore.listThreads(projectId).catch(() => null)
    if (listed === null || !listed.ok) {
      continue
    }
    const match = listed.threads.find((thread) => thread.id === threadId)
    if (match !== undefined) {
      return match.projectId
    }
  }
  return null
}

async function buildDefaultRuntime(
  input: TriadPhase2DefaultRuntimeInput
): Promise<TriadPhase2DefaultRuntime> {
  const { threadStore, getRoles } = input
  const liveBus = createTriadLiveSessionBridge({
    getHost: () => getStructuredAgentSessionHost(),
    onHostChanged: onStructuredAgentSessionHostChanged,
    emit: (frame) => {
      sendToAllFullWindows(TRIAD_LIVE_EVENT_CHANNEL, frame)
    },
    readLatestAssistantText,
    threadStore
  })
  const adapter = createTriadRuntimeAdapter({
    getRuntime: () => mainProcessState.core.runtime,
    getSessionHost: () => getStructuredAgentSessionHost(),
    listInstalledAgents: async () => {
      const runtime = mainProcessState.core.runtime
      return runtime === null ? [] : listInstalledWorkspaceAgents(runtime, {})
    }
  })
  const runtime = createTriadLiveRuntime({
    getDeliveryRuntime: () => mainProcessState.core.runtime,
    getFollowUpHost: () => getStructuredAgentSessionHost(),
    adapter,
    createSurfaceFactory,
    resolveWorktreeTarget,
    resolveThreadProjectId: (threadId) => resolveThreadProjectId(threadStore, threadId),
    getTemplateForRun: (runId) => liveBus.getRunTemplate(runId),
    ...(getRoles === undefined ? {} : { getRoles }),
    liveBus,
    threadStore
  })
  liveBus.start()
  return {
    runDagNode: runtime.runDagNode,
    deliverMentionTarget: runtime.deliverMentionTarget,
    liveBus
  }
}

let defaultRuntime: Promise<TriadPhase2DefaultRuntime> | null = null

export function getExistingTriadPhase2DefaultRuntime(): Promise<TriadPhase2DefaultRuntime> | null {
  return defaultRuntime
}

export async function createTriadPhase2DefaultRuntime(
  input: TriadPhase2DefaultRuntimeInput
): Promise<TriadPhase2DefaultRuntime> {
  defaultRuntime ??= buildDefaultRuntime(input)
  return defaultRuntime
}
