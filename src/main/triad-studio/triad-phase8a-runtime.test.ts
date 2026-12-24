import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { IpcMainInvokeEvent } from 'electron'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentLaunchSurfaceFactory } from '../agent-launch/agent-launch-surface-factories'
import type { IpcHandleListener, IpcHandleRegistrar } from '../ipc/lazy-ipc-handle-group'
import type {
  TriadDagLoopEdge,
  TriadDagNodeRuntimeState,
  TriadDagTemplate
} from '../../shared/triad-studio/triad-dag-contract'
import type { TriadDeliveryResolution } from '../../shared/triad-studio/triad-delivery-outcome'
import { TRIAD_PHASE2_IPC_CHANNELS } from '../../shared/triad-studio/triad-phase2-channels'
import type { TriadRoleMap } from '../../shared/triad-studio/triad-types'
import { createTriadConfigStore } from './triad-config-store'
import { executeTriadDagStep, reworkTriadDagNode } from './triad-dag-engine'
import { createTriadDagStore } from './triad-dag-store'
import {
  buildTriadLaunchOptions,
  normalizeDetectedAgents,
  resolveNodeModelOptions
} from './triad-launch-options'
import { createTriadOrchestrationFacade } from './triad-orchestration-facade'
import { deliverTriadInitialTurn, type TriadDeliveryRuntime } from './triad-dual-channel-delivery'
import {
  registerTriadPhase2IpcHandlers,
  type TriadPhase2IpcHandlerDeps
} from './triad-phase2-ipc-handlers'
import type { TriadOrchestrationAdapter } from './triad-runtime-adapter'
import { createTriadThreadStore } from './triad-thread-store'

const tempDirs: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      await rm(dir, { recursive: true, force: true })
    }
  }
})

const ROLES: TriadRoleMap = {
  coordinator: { agent: 'claude', enabled: true },
  executor: { agent: 'codex', enabled: true },
  advisor: { agent: 'antigravity', enabled: false }
}

const JOURNALED: TriadDeliveryResolution = {
  status: 'journaled',
  source: 'structured-turn',
  retryable: false,
  neverResend: true,
  requiresManualAction: false,
  messageId: 'msg-1'
}

const NOT_DELIVERED: TriadDeliveryResolution = {
  status: 'not-delivered',
  source: 'launch',
  retryable: true,
  neverResend: false,
  requiresManualAction: false
}

type StructuredArgs = Parameters<AgentLaunchSurfaceFactory['createStructuredSession']>[0]
type TerminalArgs = Parameters<AgentLaunchSurfaceFactory['createTerminalAgent']>[0]

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the injected trusted-sender predicate ignores the event object.
const IPC_EVENT = {} as IpcMainInvokeEvent

function extendedTemplate(): TriadDagTemplate {
  return {
    version: 1,
    id: 'extended-template',
    name: 'Extended template',
    maxConcurrency: 2,
    nodes: [
      {
        id: 'plan',
        label: 'Plan',
        kind: 'agent',
        agent: 'coordinator',
        model: 'claude-sonnet-4-6',
        reasoningEffort: 'high',
        roleLabel: '协调者',
        position: { x: 12, y: 34 },
        dependsOn: [],
        maxRetries: 1,
        worktreePolicy: 'shared'
      },
      {
        id: 'build',
        label: 'Build',
        kind: 'agent',
        agent: 'executor',
        model: 'gpt-5.4-codex',
        reasoningEffort: 'medium',
        roleLabel: '执行者',
        position: { x: 120, y: 240 },
        dependsOn: ['plan'],
        worktreePolicy: 'isolated'
      }
    ],
    loopEdges: [
      {
        id: 'build-to-plan',
        fromNodeId: 'build',
        toNodeId: 'plan',
        condition: 'on-failure',
        maxIterations: 2
      }
    ]
  }
}

describe('triad-dag-store extended template persistence', () => {
  it('round-trips roleLabel, position, worktreePolicy, and loopEdges', async () => {
    const dir = await makeTempDir('triad-phase8a-store-')
    const store = createTriadDagStore(join(dir, 'templates.json'))
    const template = extendedTemplate()
    const saved = await store.saveTemplate(template)
    expect(saved).toEqual(template)
    const loaded = await store.loadTemplates()
    expect(loaded.ok).toBe(true)
    expect(loaded.warnings).toEqual([])
    expect(loaded.templates).toContainEqual(template)
  })

  it('rejects a malformed persisted loop edge on write and read', async () => {
    const dir = await makeTempDir('triad-phase8a-dirty-loop-')
    const template = extendedTemplate()
    const edge = template.loopEdges?.[0]
    expect(edge).toBeDefined()
    if (!edge) {
      return
    }
    const dirty: TriadDagTemplate = {
      ...template,
      loopEdges: [{ ...edge, id: 'bad-loop', maxIterations: 0 }]
    }
    const store = createTriadDagStore(join(dir, 'templates.json'))
    await expect(store.saveTemplate(dirty)).rejects.toThrow('dag_invalid_loop_max_iterations')
    const file = join(dir, 'dirty.json')
    await writeFile(file, JSON.stringify([dirty]), 'utf8')
    const loaded = await createTriadDagStore(file).loadTemplates()
    expect(loaded.ok).toBe(false)
    expect(loaded.warnings.length).toBeGreaterThan(0)
  })
})

describe('reworkTriadDagNode validation and retry decoupling', () => {
  it('rejects a dirty template before applying rework', () => {
    const template = extendedTemplate()
    const edge = template.loopEdges?.[0]
    expect(edge).toBeDefined()
    if (!edge) {
      return
    }
    const result = reworkTriadDagNode({
      template: {
        ...template,
        loopEdges: [{ ...edge, maxIterations: Number.NaN }]
      },
      edgeId: edge.id,
      states: [
        { nodeId: 'plan', status: 'completed', attemptCount: 1 },
        { nodeId: 'build', status: 'completed', attemptCount: 1 }
      ],
      loopCounts: {}
    })
    expect(result).toMatchObject({ ok: false, code: 'dag_invalid_loop_max_iterations' })
  })

  it('still retries once with unique operation ids after attemptCount was raised by rework', async () => {
    const template = extendedTemplate()
    const edge: TriadDagLoopEdge = {
      id: 'build-to-plan',
      fromNodeId: 'build',
      toNodeId: 'plan',
      condition: 'on-failure',
      maxIterations: 2
    }
    const states: TriadDagNodeRuntimeState[] = [
      { nodeId: 'plan', status: 'completed', attemptCount: 1 },
      { nodeId: 'build', status: 'completed', attemptCount: 1 }
    ]
    const reworked = reworkTriadDagNode({
      template,
      edgeId: edge.id,
      states,
      loopCounts: {}
    })
    expect(reworked.ok).toBe(true)
    if (!reworked.ok) {
      return
    }
    expect(reworked.value.loopCounts).toEqual({ 'build-to-plan': 1 })
    expect(reworked.value.resetNodeIds).toEqual(['plan', 'build'])
    expect(reworked.value.states).toEqual([
      { nodeId: 'plan', status: 'pending', attemptCount: 2 },
      { nodeId: 'build', status: 'pending', attemptCount: 2 }
    ])
    const attempts: { attemptCount: number; operationId: string }[] = []
    const result = await executeTriadDagStep({
      template,
      runId: 'run-rework',
      roles: ROLES,
      states: reworked.value.states,
      runner: async (execution) => {
        attempts.push({
          attemptCount: execution.attemptCount,
          operationId: execution.operationId
        })
        return attempts.length === 1 ? NOT_DELIVERED : JOURNALED
      }
    })
    expect(result.ok).toBe(true)
    expect(attempts).toEqual([
      { attemptCount: 2, operationId: 'run-rework:plan:2' },
      { attemptCount: 3, operationId: 'run-rework:plan:3' }
    ])
    expect(new Set(attempts.map((item) => item.operationId)).size).toBe(2)
    expect(result.states.find((state) => state.nodeId === 'plan')).toMatchObject({
      status: 'completed',
      attemptCount: 4
    })
  })
})

describe('Triad launch model options', () => {
  it('builds trimmed launch options and resolves node overrides before role fallback', () => {
    expect(
      buildTriadLaunchOptions({ model: '  gpt-5.4-codex  ', reasoningEffort: ' high ' })
    ).toEqual({
      model: 'gpt-5.4-codex',
      effort: 'high'
    })
    expect(buildTriadLaunchOptions({ model: '   ', reasoningEffort: '\t' })).toBeUndefined()
    const roles: TriadRoleMap = {
      coordinator: {
        agent: 'claude',
        model: 'role-model',
        reasoningEffort: 'low',
        enabled: true
      },
      executor: { agent: 'codex', model: ' ', reasoningEffort: 'medium', enabled: true },
      advisor: { agent: 'antigravity', enabled: false }
    }
    expect(resolveNodeModelOptions({ agent: ' coordinator ' }, roles)).toEqual({
      model: 'role-model',
      effort: 'low'
    })
    expect(
      resolveNodeModelOptions(
        { agent: 'executor', model: ' node-model ', reasoningEffort: ' xhigh ' },
        roles
      )
    ).toEqual({ model: 'node-model', effort: 'xhigh' })
    expect(resolveNodeModelOptions({ agent: 'executor', model: 'node-model' }, roles)).toEqual({
      model: 'node-model',
      effort: 'medium'
    })
    expect(resolveNodeModelOptions({ agent: 'custom-cli' }, roles)).toBeUndefined()
    expect(resolveNodeModelOptions({ agent: 'advisor' }, roles)).toBeUndefined()
    expect(normalizeDetectedAgents([' claude ', 'codex', 'claude', '', '  ', 'codex '])).toEqual([
      'claude',
      'codex'
    ])
  })
})

describe('deliverTriadInitialTurn launchOptions forwarding', () => {
  it('passes launchOptions to the structured surface without empty options', async () => {
    const calls: StructuredArgs[] = []
    const surfaces: AgentLaunchSurfaceFactory = {
      createStructuredSession: async (args) => {
        calls.push(args)
        return {
          sessionId: 'sess-1',
          handle: 'h-1',
          fence: 1,
          ...(args.firstMessage
            ? { firstMessage: { clientMessageId: args.firstMessage.clientMessageId } }
            : {})
        }
      },
      createTerminalAgent: async () => {
        throw new Error('terminal surface must not be called')
      }
    }
    const runtime: TriadDeliveryRuntime = {
      getStructuredAgentSessionCreateSupport: async () => ({ supported: true })
    }
    const launchOptions = { model: 'claude-sonnet-4-6', effort: 'high' }
    const result = await deliverTriadInitialTurn({
      runtime,
      worktreeId: 'wt-1',
      agent: 'claude',
      promptText: 'hello',
      operationId: 'op-1',
      attemptCount: 0,
      surfaces,
      launchOptions
    })
    expect(result.status).toBe('journaled')
    expect(calls).toHaveLength(1)
    expect(calls[0]?.options).toEqual(launchOptions)
    await deliverTriadInitialTurn({
      runtime,
      worktreeId: 'wt-1',
      agent: 'claude',
      promptText: 'hello',
      operationId: 'op-2',
      attemptCount: 0,
      surfaces
    })
    expect(calls[1]?.options).toBeUndefined()
  })

  it('passes launchOptions to the terminal surface', async () => {
    const calls: TerminalArgs[] = []
    const surfaces: AgentLaunchSurfaceFactory = {
      createStructuredSession: async () => {
        throw new Error('structured surface must not be called')
      },
      createTerminalAgent: async (args) => {
        calls.push(args)
        return { handle: 'term-1' }
      },
      deliverTerminalPrompt: async () => true
    }
    const runtime: TriadDeliveryRuntime = {
      getStructuredAgentSessionCreateSupport: async () => {
        throw new Error('a pure TUI agent must not read structured support')
      }
    }
    const launchOptions = { model: 'qwen3-coder', effort: 'medium' }
    const result = await deliverTriadInitialTurn({
      runtime,
      worktreeId: 'wt-1',
      agent: 'trae',
      promptText: 'hello',
      operationId: 'op-terminal',
      attemptCount: 0,
      surfaces,
      launchOptions
    })
    expect(result.status).toBe('handed-to-terminal')
    expect(calls).toHaveLength(1)
    expect(calls[0]?.options).toEqual(launchOptions)
  })
})

function snapshotAdapter(detectAgents: () => Promise<string[]>): TriadOrchestrationAdapter {
  return {
    provisionWorktree: async () => ({
      ok: false,
      code: 'not_used',
      message: 'Not used by snapshot tests.'
    }),
    removeWorktree: async () => ({ ok: true }),
    stopSession: async () => ({ ok: true }),
    openInOrca: async () => ({ ok: true }),
    detectAgents,
    now: () => 1000
  }
}

describe('triad-orchestration-facade detectedAgents snapshot', () => {
  it('normalizes detected agents and degrades to an empty list when detection rejects', async () => {
    const dir = await makeTempDir('triad-phase8a-facade-')
    const configStore = createTriadConfigStore(join(dir, 'config.json'))
    const facade = createTriadOrchestrationFacade({
      configStore,
      adapter: snapshotAdapter(async () => [' claude ', 'codex', 'claude', '', 'codex ']),
      emitEvent: () => {}
    })
    expect((await facade.getSnapshot()).detectedAgents).toEqual(['claude', 'codex'])
    const failingFacade = createTriadOrchestrationFacade({
      configStore,
      adapter: snapshotAdapter(async () => {
        throw new Error('detection failed')
      }),
      emitEvent: () => {}
    })
    const snapshot = await failingFacade.getSnapshot()
    expect(snapshot.detectedAgents).toEqual([])
  })
})

describe('registerTriadPhase2IpcHandlers extended saveDagTemplate payloads', () => {
  it('accepts roleLabel, position, and loopEdges and persists the validated template', async () => {
    const dir = await makeTempDir('triad-phase8a-ipc-')
    const dagStore = createTriadDagStore(join(dir, 'templates.json'))
    const handlers = new Map<string, IpcHandleListener>()
    const ipc: IpcHandleRegistrar = {
      handle: (channel, listener) => {
        handlers.set(channel, listener)
      }
    }
    const deps: TriadPhase2IpcHandlerDeps = {
      dagStore,
      threadStore: createTriadThreadStore(join(dir, 'threads')),
      getRoles: async () => ROLES,
      runDagNode: async () => JOURNALED,
      deliverMentionTarget: async () => JOURNALED,
      isTrustedSender: () => true
    }
    registerTriadPhase2IpcHandlers(ipc, deps)
    const listener = handlers.get(TRIAD_PHASE2_IPC_CHANNELS.saveDagTemplate)
    expect(listener).toBeDefined()
    if (!listener) {
      return
    }
    const template = extendedTemplate()
    const result = await listener(IPC_EVENT, template)
    expect(result).toMatchObject({ ok: true, value: template })
    const loaded = await dagStore.loadTemplates()
    expect(loaded.ok).toBe(true)
    expect(loaded.templates).toContainEqual(template)
  })
})
