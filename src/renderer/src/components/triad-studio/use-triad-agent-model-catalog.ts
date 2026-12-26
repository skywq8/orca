import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { AgentSessionModelCatalogResult } from '../../../../shared/agent-session/agent-session-wire'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { AGENT_SESSION_MODEL_EFFORT_DISCOVERY_CAPABILITY } from '../../../../shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { usesModelSpecificAcpEfforts } from '../../../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { readModelMenuCatalog } from '@/runtime/native-chat/model-catalogs/model-menu-catalog-read'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import {
  hostModelCatalogAgentGeneration,
  readHostModelCatalogSnapshot,
  subscribeHostModelCatalogForgotten
} from '@/runtime/native-chat/model-catalogs/host-model-catalog-snapshots'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { useAppStore } from '@/store'
import {
  agentPickerListsCliModels,
  readAgentPickerCliModelCatalog
} from '@/components/agent/agent-launch-picker-cli-model-catalog'
import { resolveWorktreeModelDiscoveryRuntime } from '@/components/native-chat/session/options/catalog/native-chat-session-option-discovery'

const SNAPSHOT_LAUNCH = { newLaunch: true, seedsModel: true }

async function fetchTriadCatalog(
  target: RuntimeClientTarget,
  agent: TuiAgent,
  selectedModel: string | undefined,
  signal: AbortSignal
): Promise<AgentSessionModelCatalogResult | undefined> {
  if (signal.aborted) {
    return undefined
  }
  if (target.kind === 'local' && agentPickerListsCliModels({ agent })) {
    const runtime = resolveWorktreeModelDiscoveryRuntime(useAppStore.getState(), null)
    if (runtime) {
      return readAgentPickerCliModelCatalog(agent, runtime)
    }
  }
  const scope = {
    target,
    agent,
    ...(selectedModel ? { selectedModel } : {})
  }
  const read = (wait: boolean): Promise<AgentSessionModelCatalogResult | undefined> =>
    agent === 'antigravity'
      ? callStructuredAgentSession<AgentSessionModelCatalogResult>(
          target,
          'agentSession.modelCatalog',
          {
            agent,
            ...(selectedModel ? { selectedModel } : {}),
            ...(wait ? { waitForListing: true } : {})
          },
          { signal }
        )
      : readModelMenuCatalog(scope, wait, signal)
  let answer = await read(false)
  let waits = 0
  while (
    answer !== undefined &&
    (answer.listingInProgress === true || answer.waitExpired === true) &&
    !signal.aborted &&
    waits < 3
  ) {
    waits += 1
    answer = await read(true)
  }
  return answer
}

export function useTriadAgentModelCatalog(
  agent: TuiAgent,
  selectedModel?: string
): { catalog: AgentSessionModelCatalogResult | undefined } {
  const target = structuredAgentSessionTargetForHost(LOCAL_EXECUTION_HOST_ID)
  const targetKey =
    target?.kind === 'local'
      ? 'local'
      : target?.kind === 'environment'
        ? `environment:${target.environmentId}`
        : null
  const generation = useSyncExternalStore(subscribeHostModelCatalogForgotten, () =>
    target ? hostModelCatalogAgentGeneration(target, agent) : 0
  )
  const canDiscoverEfforts =
    useStructuredAgentSessionHostCapabilityState(
      target && usesModelSpecificAcpEfforts(agent) ? target : null,
      AGENT_SESSION_MODEL_EFFORT_DISCOVERY_CAPABILITY
    ) === 'supported'
  const baseModel = canDiscoverEfforts && selectedModel ? selectedModel : undefined
  const key = `${agent}\u0000${baseModel ?? ''}\u0000${generation}`
  const [answer, setAnswer] = useState<{
    key: string
    catalog: AgentSessionModelCatalogResult
  } | null>(null)
  const attemptedRef = useRef<Set<string>>(new Set())
  useEffect(() => {
    const readTarget = structuredAgentSessionTargetForHost(LOCAL_EXECUTION_HOST_ID)
    if (!readTarget || !targetKey) {
      return
    }
    attemptedRef.current = new Set()
    const controller = new AbortController()
    void fetchTriadCatalog(readTarget, agent, baseModel, controller.signal)
      .then((catalog) => {
        if (!controller.signal.aborted && catalog && catalog.origin !== 'unknown') {
          setAnswer({ key, catalog })
        }
      })
      .catch(() => undefined)
    return () => controller.abort()
  }, [agent, baseModel, targetKey, key])
  const snapshot = target ? readHostModelCatalogSnapshot(target, agent, SNAPSHOT_LAUNCH) : undefined
  const catalog = answer?.key === key ? answer.catalog : snapshot
  const demandedModel =
    canDiscoverEfforts &&
    selectedModel &&
    catalog &&
    catalog.origin !== 'unknown' &&
    catalog.listingInProgress !== true &&
    catalog.waitExpired !== true &&
    catalog.models.some((model) => model.id === selectedModel && model.effortsKnown === false)
      ? selectedModel
      : undefined
  useEffect(() => {
    const readTarget = structuredAgentSessionTargetForHost(LOCAL_EXECUTION_HOST_ID)
    if (
      !readTarget ||
      !targetKey ||
      !demandedModel ||
      (readTarget.kind === 'local' && agentPickerListsCliModels({ agent }))
    ) {
      return
    }
    const attemptKey = `${key}\u0000${demandedModel}`
    if (attemptedRef.current.has(attemptKey)) {
      return
    }
    const controller = new AbortController()
    const run = async (): Promise<void> => {
      let waits = 0
      let next = await callStructuredAgentSession<AgentSessionModelCatalogResult>(
        readTarget,
        'agentSession.modelCatalog',
        { agent, selectedModel: demandedModel },
        { signal: controller.signal }
      )
      while (next.waitExpired === true || next.listingInProgress === true) {
        if (controller.signal.aborted || waits >= 3) {
          return
        }
        waits += 1
        next = await callStructuredAgentSession<AgentSessionModelCatalogResult>(
          readTarget,
          'agentSession.modelCatalog',
          { agent, selectedModel: demandedModel, waitForListing: true },
          { signal: controller.signal }
        )
      }
      if (!controller.signal.aborted && next.origin !== 'unknown') {
        attemptedRef.current.add(attemptKey)
        setAnswer({ key, catalog: next })
      }
    }
    void run().catch(() => {
      if (!controller.signal.aborted) {
        attemptedRef.current.add(attemptKey)
      }
    })
    return () => controller.abort()
  }, [agent, demandedModel, key, targetKey])
  return { catalog }
}
