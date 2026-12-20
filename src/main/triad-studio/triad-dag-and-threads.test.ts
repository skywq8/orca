import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createDefaultTriadDagTemplate } from '../../shared/triad-studio/triad-dag-contract'
import type { TriadDagNode, TriadDagTemplate } from '../../shared/triad-studio/triad-dag-contract'
import type { TriadDeliveryResolution } from '../../shared/triad-studio/triad-delivery-outcome'
import type { TriadThreadMessage } from '../../shared/triad-studio/triad-mention-contract'
import type { TriadRoleMap } from '../../shared/triad-studio/triad-types'
import {
  deduplicateDagRuntimeStates,
  executeTriadDagStep,
  resolveDagNodeAgent,
  runTriadDagToCompletion,
  type TriadDagNodeRunner,
  type TriadDagNodeRuntime
} from './triad-dag-engine'
import { createTriadDagStore } from './triad-dag-store'
import { dispatchTriadMentions, type TriadMentionTargetRequest } from './triad-mention-dispatcher'
import { createTriadThreadStore, isSafeTriadIdentifier } from './triad-thread-store'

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

type OkResult<T> = { ok: true; value: T } | { ok: false; code: string; message: string }

function okValue<T>(result: OkResult<T>): T {
  if (!result.ok) {
    throw new Error(`${result.code}: ${result.message}`)
  }
  return result.value
}

const roles: TriadRoleMap = {
  coordinator: { agent: 'claude', enabled: true },
  executor: { agent: 'codex', enabled: true },
  advisor: { agent: 'antigravity', enabled: false }
}

function node(id: string, extra: Partial<TriadDagNode> = {}): TriadDagNode {
  return { id, label: id, kind: 'agent', agent: 'coordinator', dependsOn: [], ...extra }
}

function templateOf(nodes: TriadDagNode[], maxConcurrency = 3): TriadDagTemplate {
  return { version: 1, id: 'template-1', name: 'Test DAG', maxConcurrency, nodes }
}

function delivered(): TriadDeliveryResolution {
  return {
    status: 'journaled',
    source: 'structured-turn',
    retryable: false,
    neverResend: true,
    requiresManualAction: false,
    messageId: 'msg-1'
  }
}

function notDelivered(): TriadDeliveryResolution {
  return {
    status: 'not-delivered',
    source: 'launch',
    retryable: true,
    neverResend: false,
    requiresManualAction: false
  }
}

function handedToTerminal(): TriadDeliveryResolution {
  return {
    status: 'handed-to-terminal',
    source: 'launch',
    retryable: false,
    neverResend: true,
    requiresManualAction: false
  }
}

function queued(): TriadDeliveryResolution {
  return {
    status: 'queued',
    source: 'structured-turn',
    retryable: false,
    neverResend: true,
    requiresManualAction: false,
    clientMessageId: 'cm-1'
  }
}

function unconfirmed(): TriadDeliveryResolution {
  return {
    status: 'unconfirmed',
    source: 'structured-turn',
    retryable: false,
    neverResend: true,
    requiresManualAction: true,
    reason: 'host blew up'
  }
}

describe('createTriadDagStore', () => {
  it('returns the default template when the store file is missing', async () => {
    const dir = await makeTempDir('triad-dag-store-')
    const store = createTriadDagStore(join(dir, 'templates.json'))
    const loaded = await store.loadTemplates()
    expect(loaded.ok).toBe(true)
    expect(loaded.templates).toEqual([createDefaultTriadDagTemplate()])
    expect(loaded.warnings).toEqual([])
  })

  it('refuses to silently overwrite corrupted JSON', async () => {
    const dir = await makeTempDir('triad-dag-store-')
    const file = join(dir, 'templates.json')
    await writeFile(file, '{not json', 'utf8')
    const store = createTriadDagStore(file)
    const loaded = await store.loadTemplates()
    expect(loaded.ok).toBe(false)
    expect(loaded.warnings[0]).toContain('failed to parse DAG templates')
    await expect(store.saveTemplate(createDefaultTriadDagTemplate())).rejects.toThrow(
      'Refusing to overwrite an unreadable DAG store'
    )
    expect(await readFile(file, 'utf8')).toBe('{not json')
  })

  it('round-trips a valid template through save, load, and delete', async () => {
    const dir = await makeTempDir('triad-dag-store-')
    const store = createTriadDagStore(join(dir, 'templates.json'))
    const custom = templateOf(
      [node('plan'), node('build', { agent: 'executor', dependsOn: ['plan'] })],
      2
    )
    await store.saveTemplate(custom)
    const loaded = await store.loadTemplates()
    expect(loaded.ok).toBe(true)
    expect(loaded.templates).toEqual([createDefaultTriadDagTemplate(), custom])
    const removed = await store.deleteTemplate(custom.id)
    expect(removed.ok).toBe(true)
    expect(removed.templates).toEqual([createDefaultTriadDagTemplate()])
    expect((await store.loadTemplates()).templates).toEqual([createDefaultTriadDagTemplate()])
  })
})

describe('resolveDagNodeAgent', () => {
  it('maps default template role keys to configured CLI agent ids', () => {
    const template = createDefaultTriadDagTemplate()
    const coordinator = template.nodes[0]
    const executor = template.nodes[1]
    const advisor = template.nodes[2]
    expect(coordinator).toBeDefined()
    expect(executor).toBeDefined()
    expect(advisor).toBeDefined()
    if (!coordinator || !executor || !advisor) {
      return
    }
    expect(resolveDagNodeAgent(coordinator, roles)).toEqual({ ok: true, value: 'claude' })
    expect(resolveDagNodeAgent(executor, roles)).toEqual({ ok: true, value: 'codex' })
    expect(resolveDagNodeAgent(advisor, roles)).toMatchObject({
      ok: false,
      code: 'dag_role_agent_unresolved'
    })
    const blankAdvisor: TriadRoleMap = {
      ...roles,
      advisor: { agent: '   ', enabled: true }
    }
    expect(resolveDagNodeAgent(advisor, blankAdvisor)).toMatchObject({
      ok: false,
      code: 'dag_role_agent_unresolved'
    })
  })

  it('keeps explicit agent ids and rejects non-agent nodes', () => {
    expect(resolveDagNodeAgent(node('direct', { agent: '  custom-cli  ' }), roles)).toEqual({
      ok: true,
      value: 'custom-cli'
    })
    const gate: TriadDagNode = { id: 'gate', label: 'Gate', kind: 'gate', dependsOn: [] }
    expect(resolveDagNodeAgent(gate, roles)).toMatchObject({
      ok: false,
      code: 'dag_node_not_agent'
    })
  })
})

describe('triad DAG engine', () => {
  it('deduplicates runtime states by node id and frees concurrency slots', async () => {
    const template = templateOf([node('a'), node('b')], 2)
    const duplicated: TriadDagNodeRuntime[] = [
      { nodeId: 'a', status: 'running', attemptCount: 1 },
      { nodeId: 'a', status: 'running', attemptCount: 1 },
      { nodeId: 'b', status: 'pending', attemptCount: 0 }
    ]
    expect(deduplicateDagRuntimeStates(duplicated)).toHaveLength(2)
    const ran: string[] = []
    const result = await executeTriadDagStep({
      template,
      runId: 'run-1',
      roles,
      states: duplicated,
      runner: async ({ node: current }) => {
        ran.push(current.id)
        return delivered()
      }
    })
    expect(result.ok).toBe(true)
    expect(result.states).toHaveLength(2)
    expect(ran).toEqual(['b'])
    expect(result.states.find((state) => state.nodeId === 'b')?.status).toBe('completed')
  })

  it('runs independent diamond branches in parallel', async () => {
    const template = templateOf([
      node('root'),
      node('left', { dependsOn: ['root'], agent: 'executor' }),
      node('right', { dependsOn: ['root'] }),
      node('join', { dependsOn: ['left', 'right'] })
    ])
    let releaseLeft: () => void = () => {}
    const leftGate = new Promise<void>((resolve) => {
      releaseLeft = resolve
    })
    let rightStarted = false
    const runner: TriadDagNodeRunner = async ({ node: current }) => {
      if (current.id === 'left') {
        await leftGate
      }
      if (current.id === 'right') {
        rightStarted = true
        releaseLeft()
      }
      return delivered()
    }
    const result = await runTriadDagToCompletion({
      template,
      runId: 'run-1',
      roles,
      runner
    })
    expect(result.ok).toBe(true)
    expect(rightStarted).toBe(true)
    expect(result.states.map((state) => [state.nodeId, state.status])).toEqual([
      ['root', 'completed'],
      ['left', 'completed'],
      ['right', 'completed'],
      ['join', 'completed']
    ])
  })

  it('pauses at a gate until approved and then resumes', async () => {
    const template = templateOf([
      node('prepare'),
      node('ship', { dependsOn: ['prepare'], gateBefore: true, agent: 'executor' })
    ])
    const calls: string[] = []
    const runner: TriadDagNodeRunner = async ({ node: current }) => {
      calls.push(current.id)
      return delivered()
    }
    const first = await executeTriadDagStep({ template, runId: 'run-1', roles, runner })
    expect(first.paused).toBe(false)
    expect(calls).toEqual(['prepare'])
    const gated = await executeTriadDagStep({
      template,
      runId: 'run-1',
      roles,
      states: first.states,
      runner
    })
    expect(gated.ok).toBe(true)
    expect(gated.paused).toBe(true)
    expect(gated.states.find((state) => state.nodeId === 'ship')?.status).toBe('awaiting_gate')
    expect(calls).toEqual(['prepare'])
    const approved = await executeTriadDagStep({
      template,
      runId: 'run-1',
      roles,
      states: gated.states,
      approvedGateIds: ['ship'],
      runner
    })
    expect(approved.paused).toBe(false)
    expect(calls).toEqual(['prepare', 'ship'])
    expect(approved.states.every((state) => state.status === 'completed')).toBe(true)
  })

  it('retries not-delivered at most once for a node that allows one retry', async () => {
    const template = templateOf([node('retry', { maxRetries: 1 })])
    const attempts: number[] = []
    const operationIds: string[] = []
    const result = await executeTriadDagStep({
      template,
      runId: 'run-1',
      roles,
      runner: async (execution) => {
        attempts.push(execution.attemptCount)
        operationIds.push(execution.operationId)
        return execution.attemptCount === 0 ? notDelivered() : delivered()
      }
    })
    expect(result.ok).toBe(true)
    expect(attempts).toEqual([0, 1])
    expect(operationIds).toEqual(['run-1:retry:0', 'run-1:retry:1'])
    expect(result.states[0]?.status).toBe('completed')
    expect(result.states[0]?.attemptCount).toBe(2)
  })

  it('does not retry handed-to-terminal, unconfirmed, or nodes without retries', async () => {
    let handedCalls = 0
    const handed = await executeTriadDagStep({
      template: templateOf([node('once', { maxRetries: 1 })]),
      runId: 'run-1',
      roles,
      runner: async () => {
        handedCalls += 1
        return handedToTerminal()
      }
    })
    expect(handedCalls).toBe(1)
    expect(handed.states[0]?.status).toBe('running')
    expect(handed.states[0]?.deliveryStatus).toBe('handed-to-terminal')
    expect(handed.paused).toBe(true)

    let unconfirmedCalls = 0
    const failed = await executeTriadDagStep({
      template: templateOf([node('once', { maxRetries: 1 })]),
      runId: 'run-1',
      roles,
      runner: async () => {
        unconfirmedCalls += 1
        return unconfirmed()
      }
    })
    expect(unconfirmedCalls).toBe(1)
    expect(failed.states[0]?.status).toBe('failed')
    expect(failed.states[0]?.deliveryStatus).toBe('unconfirmed')
    expect(failed.states[0]?.reason).toBe('host blew up')

    let noRetryCalls = 0
    const noRetry = await executeTriadDagStep({
      template: templateOf([node('once')]),
      runId: 'run-1',
      roles,
      runner: async () => {
        noRetryCalls += 1
        return notDelivered()
      }
    })
    expect(noRetryCalls).toBe(1)
    expect(noRetry.states[0]?.status).toBe('failed')
    expect(noRetry.states[0]?.deliveryStatus).toBe('not-delivered')
  })

  it('keeps handed-to-terminal and queued nodes running without starting downstream work', async () => {
    for (const resolution of [handedToTerminal(), queued()]) {
      const invoked: string[] = []
      const result = await executeTriadDagStep({
        template: templateOf([
          node('once', { maxRetries: 1 }),
          node('after', { agent: 'executor', dependsOn: ['once'] })
        ]),
        runId: 'run-1',
        roles,
        runner: async (execution) => {
          invoked.push(execution.node.id)
          return resolution
        }
      })
      expect(invoked).toEqual(['once'])
      expect(result.ok).toBe(true)
      expect(result.paused).toBe(true)
      expect(result.stalled).toBe(false)
      expect(result.states[0]?.status).toBe('running')
      expect(result.states[0]?.deliveryStatus).toBe(resolution.status)
      expect(result.states[1]?.status).toBe('pending')
    }
  })

  it('completes a node and unlocks its downstream only after journaled', async () => {
    const invoked: string[] = []
    const template = templateOf([
      node('once'),
      node('after', { agent: 'executor', dependsOn: ['once'] })
    ])
    const runner: TriadDagNodeRunner = async (execution) => {
      invoked.push(execution.node.id)
      return delivered()
    }
    const first = await executeTriadDagStep({ template, runId: 'run-1', roles, runner })
    expect(invoked).toEqual(['once'])
    expect(first.paused).toBe(false)
    expect(first.states[0]?.status).toBe('completed')
    expect(first.states[1]?.status).toBe('pending')
    const second = await executeTriadDagStep({
      template,
      runId: 'run-1',
      roles,
      states: first.states,
      runner
    })
    expect(invoked).toEqual(['once', 'after'])
    expect(second.paused).toBe(false)
    expect(second.states.every((state) => state.status === 'completed')).toBe(true)
  })
})

function threadMessage(id: string, threadId: string, createdAt: number): TriadThreadMessage {
  return {
    id,
    threadId,
    role: 'user',
    author: 'user',
    content: 'hello @claude',
    mentions: ['claude'],
    dispatches: [],
    createdAt
  }
}

describe('createTriadThreadStore', () => {
  it('rejects unsafe identifiers', () => {
    expect(isSafeTriadIdentifier('thread-1')).toBe(true)
    expect(isSafeTriadIdentifier('org.repo')).toBe(true)
    for (const unsafe of ['../x', 'a/b', 'a\\b', 'a:b', ' ', '']) {
      expect(isSafeTriadIdentifier(unsafe)).toBe(false)
    }
    expect(isSafeTriadIdentifier('..')).toBe(false)
    expect(isSafeTriadIdentifier('a..b')).toBe(false)
  })

  it('reports an unreadable thread index with a warning instead of an empty list', async () => {
    const dir = await makeTempDir('triad-threads-')
    await writeFile(join(dir, 'index.json'), '{broken', 'utf8')
    const store = createTriadThreadStore(dir)
    const listed = await store.listThreads('proj-1')
    expect(listed.ok).toBe(false)
    expect(listed.threads).toEqual([])
    expect(listed.warning).toBe('The thread index is unreadable.')
  })

  it('rejects an invalid message id and cross-thread JSONL rows', async () => {
    const dir = await makeTempDir('triad-threads-')
    const store = createTriadThreadStore(dir)
    okValue(
      await store.createThread({
        id: 'thread-1',
        projectId: 'proj-1',
        title: 'Discussion',
        now: 1000
      })
    )
    expect(await store.appendMessage(threadMessage('bad/id', 'thread-1', 2000))).toMatchObject({
      ok: false,
      code: 'invalid_message_id'
    })
    expect(await store.appendMessage(threadMessage('', 'thread-1', 2000))).toMatchObject({
      ok: false,
      code: 'invalid_message_id'
    })
    await writeFile(
      join(dir, 'thread-1.jsonl'),
      `${JSON.stringify(threadMessage('msg-1', 'other-thread', 2000))}\n`,
      'utf8'
    )
    expect(await store.readMessages('thread-1')).toMatchObject({
      ok: false,
      code: 'thread_message_corrupt'
    })
  })

  it('appends JSONL messages and reads them back', async () => {
    const dir = await makeTempDir('triad-threads-')
    const store = createTriadThreadStore(dir)
    const created = okValue(
      await store.createThread({
        id: 'thread-1',
        projectId: 'proj-1',
        title: 'Discussion',
        now: 1000
      })
    )
    expect(created).toMatchObject({
      id: 'thread-1',
      projectId: 'proj-1',
      title: 'Discussion',
      archived: false,
      createdAt: 1000,
      updatedAt: 1000
    })
    const message = threadMessage('msg-1', 'thread-1', 2000)
    okValue(await store.appendMessage(message))
    const messages = okValue(await store.readMessages('thread-1'))
    expect(messages).toEqual([message])
    expect(await readFile(join(dir, 'thread-1.jsonl'), 'utf8')).toBe(`${JSON.stringify(message)}\n`)
    const listed = await store.listThreads('proj-1')
    expect(listed.threads).toHaveLength(1)
    expect(listed.threads[0]?.updatedAt).toBe(2000)
    expect(listed.archiveHint).toEqual({ shouldSuggestArchive: false, count: 1, softLimit: 50 })
  })

  it('suggests archiving once more than 50 threads exist', async () => {
    const dir = await makeTempDir('triad-threads-')
    const store = createTriadThreadStore(dir)
    for (let index = 0; index < 51; index += 1) {
      okValue(
        await store.createThread({
          id: `thread-${index}`,
          projectId: 'proj-1',
          title: `Thread ${index}`,
          now: 1000 + index
        })
      )
    }
    const listed = await store.listThreads('proj-1')
    expect(listed.threads).toHaveLength(51)
    expect(listed.archiveHint).toEqual({ shouldSuggestArchive: true, count: 51, softLimit: 50 })
  })

  it('requires confirmation and a matching project before deleting a thread', async () => {
    const dir = await makeTempDir('triad-threads-')
    const store = createTriadThreadStore(dir)
    okValue(
      await store.createThread({
        id: 'thread-2',
        projectId: 'proj-1',
        title: 'Delete me',
        now: 1000
      })
    )
    okValue(await store.appendMessage(threadMessage('msg-2', 'thread-2', 2000)))
    expect(
      await store.deleteThread({
        threadId: 'thread-2',
        projectId: 'proj-1',
        confirmedBySecurityDialog: false
      })
    ).toMatchObject({ ok: false, code: 'security_confirmation_required' })
    expect(
      await store.deleteThread({
        threadId: 'thread-2',
        projectId: 'other-proj',
        confirmedBySecurityDialog: true
      })
    ).toMatchObject({ ok: false, code: 'thread_project_mismatch' })
    expect(okValue(await store.readMessages('thread-2'))).toHaveLength(1)
    expect(
      okValue(
        await store.deleteThread({
          threadId: 'thread-2',
          projectId: 'proj-1',
          confirmedBySecurityDialog: true
        })
      )
    ).toEqual({ threadId: 'thread-2' })
    expect((await store.listThreads('proj-1')).threads).toEqual([])
    expect(okValue(await store.readMessages('thread-2'))).toEqual([])
  })
})

describe('dispatchTriadMentions', () => {
  const knownAgents = ['claude', 'codex', 'antigravity', 'cursor', 'gemini', 'opencode', 'qwen']

  it('rejects colon-containing operation id segments', async () => {
    const result = await dispatchTriadMentions({
      threadId: 'thread:1',
      messageId: 'msg-1',
      content: 'hello @claude',
      knownAgents,
      deliverToTarget: async () => delivered()
    })
    expect(result).toMatchObject({ ok: false, code: 'invalid_operation_id_segment' })
    const second = await dispatchTriadMentions({
      threadId: 'thread-1',
      messageId: 'msg:1',
      content: 'hello @claude',
      knownAgents,
      deliverToTarget: async () => delivered()
    })
    expect(second).toMatchObject({ ok: false, code: 'invalid_operation_id_segment' })
  })

  it('rejects more than six mentioned targets', async () => {
    const result = await dispatchTriadMentions({
      threadId: 'thread-1',
      messageId: 'msg-1',
      content: '@claude @codex @antigravity @cursor @gemini @opencode @qwen hello',
      knownAgents,
      deliverToTarget: async () => delivered()
    })
    expect(result).toMatchObject({ ok: false, code: 'too_many_mentions' })
  })

  it('dispatches to every mentioned target in parallel with distinct operation ids', async () => {
    const requests: TriadMentionTargetRequest[] = []
    let releaseFirst: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    const outcome = okValue(
      await dispatchTriadMentions({
        threadId: 'thread-1',
        messageId: 'msg-1',
        content: 'please review @claude and @codex',
        knownAgents,
        deliverToTarget: async (request) => {
          requests.push(request)
          if (requests.length === 2) {
            releaseFirst()
          }
          if (request.targetAgent === 'claude') {
            await gate
          }
          return delivered()
        }
      })
    )
    expect(requests).toHaveLength(2)
    expect(outcome.mentions).toEqual(['claude', 'codex'])
    expect(outcome.dispatches).toEqual([
      {
        operationId: 'thread-1:msg-1:claude',
        targetAgent: 'claude',
        mode: 'parallel',
        status: 'journaled'
      },
      {
        operationId: 'thread-1:msg-1:codex',
        targetAgent: 'codex',
        mode: 'parallel',
        status: 'journaled'
      }
    ])
    expect(outcome.resolutions).toHaveLength(2)
    expect(outcome.message).toBeNull()
  })

  it('isolates a throwing target and marks it unconfirmed without retrying', async () => {
    const outcome = okValue(
      await dispatchTriadMentions({
        threadId: 'thread-1',
        messageId: 'msg-2',
        content: '@claude @codex',
        knownAgents,
        deliverToTarget: async (request) => {
          if (request.targetAgent === 'codex') {
            throw new Error('target exploded')
          }
          return delivered()
        }
      })
    )
    expect(outcome.dispatches.map((dispatch) => [dispatch.targetAgent, dispatch.status])).toEqual([
      ['claude', 'journaled'],
      ['codex', 'unconfirmed']
    ])
    expect(outcome.resolutions[1]).toMatchObject({
      status: 'unconfirmed',
      source: 'structured-turn',
      retryable: false,
      neverResend: true,
      requiresManualAction: true
    })
  })

  it('keeps the dispatch receipts when the thread store append fails', async () => {
    const dir = await makeTempDir('triad-threads-')
    const threadStore = createTriadThreadStore(dir)
    const outcome = okValue(
      await dispatchTriadMentions({
        threadId: 'thread-1',
        messageId: 'msg-3',
        content: '@claude @codex',
        knownAgents,
        threadStore,
        deliverToTarget: async () => delivered()
      })
    )
    expect(outcome.message).toBeNull()
    expect(outcome.persistenceError).toContain('Discussion thread not found: thread-1')
    expect(outcome.mentions).toEqual(['claude', 'codex'])
    expect(outcome.dispatches.map((dispatch) => dispatch.status)).toEqual([
      'journaled',
      'journaled'
    ])
    expect(outcome.resolutions).toHaveLength(2)
  })
})
