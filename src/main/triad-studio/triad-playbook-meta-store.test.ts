import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { IpcHandleListener, IpcHandleRegistrar } from '../ipc/lazy-ipc-handle-group'
import type { TriadDagTemplate } from '../../shared/triad-studio/triad-dag-contract'
import { TRIAD_PLAYBOOK_META_IPC_CHANNELS } from '../../shared/triad-studio/triad-playbook-channels'
import { TriadUnauthorizedSenderError } from '../../shared/triad-studio/triad-ipc-guard'
import { createTriadDagStore } from './triad-dag-store'
import { deliverTriadInitialTurn } from './triad-dual-channel-delivery'
import { resolveTriadNodeLaunchEnvelope } from './triad-launch-options'
import { createTriadPlaybookMetaStore } from './triad-playbook-meta-store'
import { registerTriadPlaybookMetaIpcHandlers } from './triad-playbook-meta-ipc'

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

const EVENT: Parameters<IpcHandleListener>[0] = JSON.parse('{"sender":{}}')

function registerIpc(filePath: string, trusted: boolean) {
  const store = createTriadPlaybookMetaStore(filePath)
  const handlers = new Map<string, IpcHandleListener>()
  const ipc: IpcHandleRegistrar = {
    handle: (channel, listener) => {
      handlers.set(channel, listener)
    }
  }
  registerTriadPlaybookMetaIpcHandlers(ipc, { store, isTrustedSender: () => trusted })
  const invoke = async (channel: string, payload?: unknown): Promise<unknown> => {
    const listener = handlers.get(channel)
    if (!listener) {
      throw new Error(`No handler registered for channel: ${channel}`)
    }
    return await listener(EVENT, payload)
  }
  return { store, handlers, invoke }
}

describe('createTriadPlaybookMetaStore', () => {
  it('loads an absent store as an empty map without creating a file', async () => {
    const dir = await makeTempDir('triad-meta-')
    const store = createTriadPlaybookMetaStore(join(dir, 'meta.json'))
    expect(await store.loadMeta()).toEqual({ ok: true, meta: {}, warnings: [] })
    expect(await readdir(dir)).toEqual([])
  })

  it('persists saves atomically and matching reads across instances', async () => {
    const dir = await makeTempDir('triad-meta-')
    const file = join(dir, 'meta.json')
    const store = createTriadPlaybookMetaStore(file)
    const saved = await store.saveMeta(' t1 ', {
      description: ' First ',
      tags: ['a', 'a', 'b'],
      isDefault: true
    })
    const expected = { t1: { description: 'First', tags: ['a', 'b'], isDefault: true } }
    expect(saved).toEqual({ ok: true, value: expected })
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(expected)
    expect(await readdir(dir)).toEqual(['meta.json'])
    expect(await createTriadPlaybookMetaStore(file).loadMeta()).toEqual({
      ok: true,
      meta: expected,
      warnings: []
    })

    const rejected = await store.saveMeta('t1', { description: 'x'.repeat(201) })
    expect(rejected).toMatchObject({ ok: false, code: 'playbook_description_too_long' })
    expect(await store.loadMeta()).toEqual({ ok: true, meta: expected, warnings: [] })
  })

  it('keeps a single default when saving a new default playbook', async () => {
    const dir = await makeTempDir('triad-meta-')
    const store = createTriadPlaybookMetaStore(join(dir, 'meta.json'))
    expect(await store.saveMeta('a', { description: 'A', isDefault: true })).toMatchObject({
      ok: true
    })
    expect(await store.saveMeta('b', { description: 'B', isDefault: true })).toEqual({
      ok: true,
      value: { a: { description: 'A' }, b: { description: 'B', isDefault: true } }
    })
  })

  it('deletes entries idempotently and persists the removal', async () => {
    const dir = await makeTempDir('triad-meta-')
    const file = join(dir, 'meta.json')
    const store = createTriadPlaybookMetaStore(file)
    await store.saveMeta('a', { description: 'A' })
    await store.saveMeta('b', { description: 'B' })
    expect(await store.deleteMeta('a')).toEqual({
      ok: true,
      value: { b: { description: 'B' } }
    })
    expect(await store.deleteMeta('a')).toEqual({
      ok: true,
      value: { b: { description: 'B' } }
    })
    expect(await store.loadMeta()).toEqual({
      ok: true,
      meta: { b: { description: 'B' } },
      warnings: []
    })
  })

  it('reports corrupt JSON and refuses to overwrite it', async () => {
    const dir = await makeTempDir('triad-meta-')
    const file = join(dir, 'meta.json')
    const corrupt = '{ not valid json'
    await writeFile(file, corrupt, 'utf8')
    const store = createTriadPlaybookMetaStore(file)
    const loaded = await store.loadMeta()
    expect(loaded.ok).toBe(false)
    expect(loaded.meta).toEqual({})
    expect(loaded.warnings.join(' ')).toContain('failed to parse')
    expect(await store.saveMeta('t1', { description: 'x' })).toMatchObject({
      ok: false,
      code: 'playbook_store_unreadable'
    })
    expect(await readFile(file, 'utf8')).toBe(corrupt)
  })

  it('converges conflicting defaults on disk to the first one with warnings', async () => {
    const dir = await makeTempDir('triad-meta-')
    const file = join(dir, 'meta.json')
    await writeFile(
      file,
      JSON.stringify({
        a: { description: 'A', isDefault: true },
        b: { isDefault: true },
        c: { description: 'C', isDefault: true }
      }),
      'utf8'
    )
    const loaded = await createTriadPlaybookMetaStore(file).loadMeta()
    expect(loaded.ok).toBe(true)
    expect(loaded.meta).toEqual({
      a: { description: 'A', isDefault: true },
      c: { description: 'C' }
    })
    expect(loaded.warnings.some((warning) => warning.includes('Multiple default playbooks'))).toBe(
      true
    )
  })

  it('serializes concurrent saves without losing writes', async () => {
    const dir = await makeTempDir('triad-meta-')
    const store = createTriadPlaybookMetaStore(join(dir, 'meta.json'))
    const ids = Array.from({ length: 10 }, (_, index) => `t${index}`)
    const results = await Promise.all(
      ids.map((id) => store.saveMeta(id, { description: `desc-${id}` }))
    )
    expect(results.every((result) => result.ok)).toBe(true)
    const loaded = await store.loadMeta()
    expect(loaded.ok).toBe(true)
    expect(Object.keys(loaded.meta).sort()).toEqual(ids)
  })
})

describe('registerTriadPlaybookMetaIpcHandlers', () => {
  it('registers every channel and rejects untrusted senders before reading or writing', async () => {
    const dir = await makeTempDir('triad-meta-')
    const { handlers, invoke } = registerIpc(join(dir, 'meta.json'), false)
    expect([...handlers.keys()].sort()).toEqual(
      Object.values(TRIAD_PLAYBOOK_META_IPC_CHANNELS).sort()
    )
    for (const channel of Object.values(TRIAD_PLAYBOOK_META_IPC_CHANNELS)) {
      await expect(invoke(channel, { templateId: 't1' })).rejects.toBeInstanceOf(
        TriadUnauthorizedSenderError
      )
    }
    expect(await readdir(dir)).toEqual([])
  })

  it('rejects dirty payloads and invalid meta without touching disk', async () => {
    const dir = await makeTempDir('triad-meta-')
    const { invoke } = registerIpc(join(dir, 'meta.json'), true)
    const save = TRIAD_PLAYBOOK_META_IPC_CHANNELS.savePlaybookMeta
    const remove = TRIAD_PLAYBOOK_META_IPC_CHANNELS.deletePlaybookMeta
    expect(await invoke(save, null)).toMatchObject({ ok: false, code: 'invalid_payload' })
    expect(await invoke(save, { templateId: 7 })).toMatchObject({
      ok: false,
      code: 'invalid_payload'
    })
    expect(await invoke(save, { templateId: 't1', meta: 'bad' })).toMatchObject({
      ok: false,
      code: 'invalid_payload'
    })
    expect(await invoke(save, { templateId: 't1', meta: { tags: [1] } })).toMatchObject({
      ok: false,
      code: 'playbook_invalid_tags'
    })
    expect(await invoke(save, { templateId: '   ', meta: { description: 'x' } })).toMatchObject({
      ok: false,
      code: 'playbook_invalid_template_id'
    })
    expect(await invoke(remove, {})).toMatchObject({ ok: false, code: 'invalid_payload' })
    expect(await readdir(dir)).toEqual([])
  })

  it('round-trips list, save, and delete through the registered handlers', async () => {
    const dir = await makeTempDir('triad-meta-')
    const { invoke } = registerIpc(join(dir, 'meta.json'), true)
    const list = TRIAD_PLAYBOOK_META_IPC_CHANNELS.listPlaybookMeta
    const save = TRIAD_PLAYBOOK_META_IPC_CHANNELS.savePlaybookMeta
    const remove = TRIAD_PLAYBOOK_META_IPC_CHANNELS.deletePlaybookMeta
    expect(await invoke(list)).toEqual({ ok: true, meta: {}, warnings: [] })
    const meta = { description: 'Round trip', tags: ['p1'], isDefault: true }
    expect(await invoke(save, { templateId: 't1', meta })).toEqual({
      ok: true,
      value: { t1: meta }
    })
    expect(await invoke(list)).toEqual({ ok: true, meta: { t1: meta }, warnings: [] })
    expect(await invoke(remove, { templateId: 't1' })).toEqual({ ok: true, value: {} })
    expect(await invoke(list)).toEqual({ ok: true, meta: {}, warnings: [] })
  })
})

describe('triad project binding, DAG store, and chat options', () => {
  it('converges duplicate bound projects on disk and steals bindings cleanly', async () => {
    const dir = await makeTempDir('triad-meta-')
    const file = join(dir, 'meta.json')
    await writeFile(
      file,
      '{"a":{"boundProjectIds":["p1"],"updatedAt":1},"b":{"boundProjectIds":["p1","p2"],"description":"K"}}',
      'utf8'
    )
    const store = createTriadPlaybookMetaStore(file)
    const loaded = await store.loadMeta()
    expect(loaded.meta.a).toEqual({ boundProjectIds: ['p1'], updatedAt: 1 })
    expect(loaded.meta.b).toEqual({ boundProjectIds: ['p2'], description: 'K' })
    expect(loaded.warnings).toContain('Duplicate bound project p1 found; removed from b.')
    await store.saveMeta('new', { boundProjectIds: ['p1'], updatedAt: 3 })
    expect(await store.loadMeta()).toEqual({
      ok: true,
      meta: {
        b: { boundProjectIds: ['p2'], description: 'K' },
        new: { boundProjectIds: ['p1'], updatedAt: 3 }
      },
      warnings: []
    })
  })

  it('round-trips node execution fields through createTriadDagStore', async () => {
    const dir = await makeTempDir('triad-dag-')
    const store = createTriadDagStore(join(dir, 'dag.json'))
    const template: TriadDagTemplate = JSON.parse(
      '{"version":1,"id":"t1","name":"T1","maxConcurrency":1,"nodes":[{"id":"n1","label":"N","kind":"agent","agent":"claude","dependsOn":[],"permissionMode":"accept-edits","interactionMode":"plan"}]}'
    )
    await store.saveTemplate(template)
    const loaded = await store.loadTemplates()
    const node = loaded.templates.find((item) => item.id === 't1')?.nodes[0]
    expect(node?.permissionMode).toBe('accept-edits')
    expect(node?.interactionMode).toBe('plan')
  })

  const node: Parameters<typeof resolveTriadNodeLaunchEnvelope>[1] = {
    agent: 'claude',
    model: 'm1',
    reasoningEffort: 'high',
    permissionMode: 'accept-edits',
    interactionMode: 'plan'
  }

  it('resolves and passes chatOptions from node settings', async () => {
    const claude = resolveTriadNodeLaunchEnvelope('claude', node)
    expect(claude.chatOptions).toEqual({
      model: 'm1',
      effort: 'high',
      permissionMode: 'accept-edits',
      interactionMode: 'plan'
    })
    expect(resolveTriadNodeLaunchEnvelope('dsh', node).chatOptions).toEqual({
      model: 'm1',
      effort: 'high',
      permissionMode: 'ask',
      interactionMode: 'plan'
    })
    expect(
      resolveTriadNodeLaunchEnvelope('claude', { agent: 'c', model: 'm', permissionMode: 'own' })
    ).toEqual({ launchOptions: { model: 'm' } })
    const seen: unknown[] = []
    await deliverTriadInitialTurn({
      runtime: { getStructuredAgentSessionCreateSupport: async () => ({ supported: true }) },
      worktreeId: 'wt',
      agent: 'claude',
      promptText: 'hi',
      operationId: 'op',
      attemptCount: 0,
      surfaces: {
        createStructuredSession: async (args) => {
          seen.push(args.chatOptions)
          return { sessionId: 's', handle: 'h', fence: 1 }
        },
        createTerminalAgent: async () => ({ handle: 't' })
      },
      ...resolveTriadNodeLaunchEnvelope('claude', node)
    })
    expect(seen).toEqual([
      { model: 'm1', effort: 'high', permissionMode: 'accept-edits', interactionMode: 'plan' }
    ])
  })
})
