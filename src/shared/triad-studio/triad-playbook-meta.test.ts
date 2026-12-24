import { describe, expect, it } from 'vitest'
import type { TriadDagNode, TriadDagTemplate } from './triad-dag-contract'
import {
  TRIAD_PLAYBOOK_META_IPC_CHANNELS,
  TRIAD_PLAYBOOK_META_IPC_HANDLE_CHANNELS,
  applyTriadPlaybookMetaDelete,
  applyTriadPlaybookMetaSave,
  isTriadPlaybookMetaIpcChannel
} from './triad-playbook-channels'
import type { TriadPlaybookMetaMap } from './triad-playbook-channels'
import {
  TRIAD_PLAYBOOK_MAX_DESC_LENGTH,
  TRIAD_PLAYBOOK_MAX_JSON_BYTES,
  TRIAD_PLAYBOOK_MAX_TAGS,
  TRIAD_PLAYBOOK_MAX_TAG_LENGTH,
  TRIAD_PLAYBOOK_SCHEMA,
  TRIAD_PLAYBOOK_SCHEMA_VERSION,
  decodeUnknownDagTemplate,
  duplicateTriadPlaybook,
  exportTriadPlaybookJson,
  normalizeTriadPlaybookMeta,
  parseTriadPlaybookJson,
  summarizeTriadPlaybook
} from './triad-playbook-meta'
import type { PlaybookGuardResult, TriadPlaybookMeta } from './triad-playbook-meta'

function guardValue<T>(result: PlaybookGuardResult<T>): T {
  if (!result.ok) {
    throw new Error(`${result.code}: ${result.message}`)
  }
  return result.value
}

function guardCode<T>(result: PlaybookGuardResult<T>): string {
  expect(result.ok).toBe(false)
  if (result.ok) {
    return 'unexpected-success'
  }
  return result.code
}

function readJsonObject(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw)
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('Expected JSON object')
  }
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(parsed)) {
    out[key] = value
  }
  return out
}

const baseNode: TriadDagNode = {
  id: 'coordinator',
  label: 'Coordinator',
  kind: 'agent',
  agent: 'claude',
  roleLabel: 'Lead',
  dependsOn: [],
  position: { x: 10, y: 20 },
  gateBefore: true,
  maxRetries: 1,
  worktreePolicy: 'isolated'
}

const baseTemplate: TriadDagTemplate = {
  version: 1,
  id: 'template-1',
  name: 'Template One',
  maxConcurrency: 2,
  nodes: [
    baseNode,
    {
      id: 'executor',
      label: 'Executor',
      kind: 'agent',
      agent: 'codex',
      dependsOn: ['coordinator']
    },
    { id: 'review', label: 'Review', kind: 'gate', dependsOn: ['executor'] }
  ],
  loopEdges: [
    {
      id: 'review-loop',
      fromNodeId: 'review',
      toNodeId: 'executor',
      condition: 'on-reject',
      maxIterations: 2
    }
  ]
}

const rawNode: Record<string, unknown> = {
  id: 'coordinator',
  label: 'Coordinator',
  kind: 'agent',
  agent: 'claude',
  dependsOn: []
}

const rawBase: Record<string, unknown> = {
  version: 1,
  id: 'template-1',
  name: 'Template One',
  maxConcurrency: 2,
  nodes: [rawNode]
}

describe('normalizeTriadPlaybookMeta', () => {
  it('normalizes trimmed values, deduplicates tags, and omits false or blank fields', () => {
    expect(guardValue(normalizeTriadPlaybookMeta(undefined))).toBeUndefined()
    expect(guardValue(normalizeTriadPlaybookMeta({}))).toBeUndefined()
    expect(
      guardValue(
        normalizeTriadPlaybookMeta({
          description: '  hello  ',
          tags: [' alpha ', 'alpha', '', 'beta', ' beta '],
          isDefault: false,
          updatedAt: 0
        })
      )
    ).toEqual({ description: 'hello', tags: ['alpha', 'beta'], updatedAt: 0 })
    expect(guardValue(normalizeTriadPlaybookMeta({ isDefault: false }))).toBeUndefined()
    expect(
      guardValue(normalizeTriadPlaybookMeta({ description: '   ', tags: [' ', ''] }))
    ).toBeUndefined()
    expect(guardValue(normalizeTriadPlaybookMeta({ isDefault: true }))).toEqual({ isDefault: true })
  })

  it('returns exact error codes for dirty meta values and limits', () => {
    expect(guardCode(normalizeTriadPlaybookMeta(null))).toBe('playbook_invalid_meta')
    expect(guardCode(normalizeTriadPlaybookMeta('meta'))).toBe('playbook_invalid_meta')
    expect(guardCode(normalizeTriadPlaybookMeta([]))).toBe('playbook_invalid_meta')
    expect(guardCode(normalizeTriadPlaybookMeta({ description: 123 }))).toBe(
      'playbook_invalid_description'
    )
    expect(
      guardCode(
        normalizeTriadPlaybookMeta({
          description: 'x'.repeat(TRIAD_PLAYBOOK_MAX_DESC_LENGTH + 1)
        })
      )
    ).toBe('playbook_description_too_long')
    expect(guardCode(normalizeTriadPlaybookMeta({ tags: 'tag' }))).toBe('playbook_invalid_tags')
    expect(guardCode(normalizeTriadPlaybookMeta({ tags: ['a', 1] }))).toBe('playbook_invalid_tags')
    expect(
      guardCode(
        normalizeTriadPlaybookMeta({
          tags: ['x'.repeat(TRIAD_PLAYBOOK_MAX_TAG_LENGTH + 1)]
        })
      )
    ).toBe('playbook_tag_too_long')
    expect(
      guardCode(
        normalizeTriadPlaybookMeta({
          tags: Array.from({ length: TRIAD_PLAYBOOK_MAX_TAGS + 1 }, (_, index) => `tag-${index}`)
        })
      )
    ).toBe('playbook_too_many_tags')
    expect(guardCode(normalizeTriadPlaybookMeta({ isDefault: 'yes' }))).toBe(
      'playbook_invalid_default_flag'
    )
    expect(guardCode(normalizeTriadPlaybookMeta({ updatedAt: -1 }))).toBe(
      'playbook_invalid_updated_at'
    )
    expect(guardCode(normalizeTriadPlaybookMeta({ updatedAt: 'now' }))).toBe(
      'playbook_invalid_updated_at'
    )
    expect(guardCode(normalizeTriadPlaybookMeta({ updatedAt: Number.POSITIVE_INFINITY }))).toBe(
      'playbook_invalid_updated_at'
    )
  })

  it('accepts boundary lengths and tag counts', () => {
    const tags = Array.from(
      { length: TRIAD_PLAYBOOK_MAX_TAGS },
      (_, index) => `${index}-${'t'.repeat(TRIAD_PLAYBOOK_MAX_TAG_LENGTH - 2)}`
    )
    const normalized = guardValue(
      normalizeTriadPlaybookMeta({
        description: 'd'.repeat(TRIAD_PLAYBOOK_MAX_DESC_LENGTH),
        tags
      })
    )
    expect(normalized?.description).toHaveLength(TRIAD_PLAYBOOK_MAX_DESC_LENGTH)
    expect(normalized?.tags).toEqual(tags)
  })
})

describe('decodeUnknownDagTemplate', () => {
  it('accepts a valid template, trims identities, and strips unknown runtime fields', () => {
    const decoded = guardValue(
      decodeUnknownDagTemplate({
        ...rawBase,
        id: '  spaced-id  ',
        name: '  Spaced Name  ',
        runtimeState: 'running',
        nodes: [
          {
            ...rawNode,
            label: ' Coordinator ',
            agent: ' claude ',
            runtimeState: 'running'
          }
        ]
      })
    )
    expect(decoded).toEqual({
      version: 1,
      id: 'spaced-id',
      name: 'Spaced Name',
      maxConcurrency: 2,
      nodes: [
        {
          id: 'coordinator',
          label: 'Coordinator',
          kind: 'agent',
          agent: 'claude',
          dependsOn: []
        }
      ]
    })
    expect('runtimeState' in decoded).toBe(false)
    expect(decoded.nodes.some((node) => 'runtimeState' in node)).toBe(false)
    expect(guardValue(decodeUnknownDagTemplate(baseTemplate))).toEqual(baseTemplate)
  })

  it('rejects adversarial dirty structures without throwing', () => {
    const cases: [string, unknown, string][] = [
      ['null', null, 'playbook_invalid_template'],
      ['array', [], 'playbook_invalid_template'],
      ['string', 'template', 'playbook_invalid_template'],
      ['missing version', { ...rawBase, version: undefined }, 'playbook_invalid_template'],
      ['non-number version', { ...rawBase, version: '1' }, 'playbook_invalid_template'],
      ['unsupported version', { ...rawBase, version: 2 }, 'playbook_unsupported_version'],
      ['blank id', { ...rawBase, id: '   ' }, 'dag_empty_id'],
      ['non-string id', { ...rawBase, id: 123 }, 'playbook_invalid_template'],
      ['non-string name', { ...rawBase, name: null }, 'playbook_invalid_template'],
      ['non-number concurrency', { ...rawBase, maxConcurrency: '3' }, 'playbook_invalid_template'],
      ['non-array nodes', { ...rawBase, nodes: {} }, 'playbook_invalid_template'],
      ['empty nodes', { ...rawBase, nodes: [] }, 'playbook_invalid_template'],
      ['null node', { ...rawBase, nodes: [null] }, 'playbook_invalid_template'],
      [
        'numeric node id',
        { ...rawBase, nodes: [{ ...rawNode, id: 123 }] },
        'playbook_invalid_template'
      ],
      [
        'non-string dependsOn',
        { ...rawBase, nodes: [{ ...rawNode, dependsOn: 'a' }] },
        'playbook_invalid_template'
      ],
      [
        'evil kind',
        { ...rawBase, nodes: [{ ...rawNode, kind: 'evil' }] },
        'playbook_invalid_template'
      ],
      [
        'dirty gateBefore',
        { ...rawBase, nodes: [{ ...rawNode, gateBefore: 'yes' }] },
        'playbook_invalid_template'
      ],
      [
        'non-string agent',
        { ...rawBase, nodes: [{ ...rawNode, agent: 7 }] },
        'playbook_invalid_template'
      ],
      [
        'string maxRetries',
        { ...rawBase, nodes: [{ ...rawNode, maxRetries: '1' }] },
        'playbook_invalid_template'
      ],
      [
        'bad worktree policy',
        { ...rawBase, nodes: [{ ...rawNode, worktreePolicy: 'other' }] },
        'playbook_invalid_template'
      ],
      [
        'bad position',
        { ...rawBase, nodes: [{ ...rawNode, position: { x: 'a', y: 0 } }] },
        'dag_invalid_node_position'
      ],
      ['bad loop edges', { ...rawBase, loopEdges: 'bad' }, 'dag_invalid_loop_edges'],
      [
        'missing agent field',
        { ...rawBase, nodes: [{ ...rawNode, agent: undefined }] },
        'dag_agent_required'
      ],
      [
        'out-of-range maxRetries',
        { ...rawBase, nodes: [{ ...rawNode, maxRetries: 2 }] },
        'dag_invalid_max_retries'
      ]
    ]
    for (const [name, input, code] of cases) {
      expect(guardCode(decodeUnknownDagTemplate(input)), name).toBe(code)
    }
  })
})

describe('parseTriadPlaybookJson', () => {
  it('rejects empty, oversized, malformed, and non-object payloads', () => {
    expect(guardCode(parseTriadPlaybookJson(''))).toBe('playbook_empty_json')
    expect(guardCode(parseTriadPlaybookJson(' '.repeat(TRIAD_PLAYBOOK_MAX_JSON_BYTES + 1)))).toBe(
      'playbook_json_too_large'
    )
    const multibyte = '你'.repeat(Math.floor(TRIAD_PLAYBOOK_MAX_JSON_BYTES / 3) + 1)
    expect(multibyte.length).toBeLessThan(TRIAD_PLAYBOOK_MAX_JSON_BYTES)
    expect(guardCode(parseTriadPlaybookJson(multibyte))).toBe('playbook_json_too_large')
    expect(guardCode(parseTriadPlaybookJson('{bad json'))).toBe('playbook_invalid_json')
    for (const raw of ['[]', 'null', '"text"', '123']) {
      expect(guardCode(parseTriadPlaybookJson(raw))).toBe('playbook_invalid_envelope')
    }
  })

  it('returns exact codes for unsupported envelopes and bare-template versions', () => {
    const envelopeOf = (overrides: Record<string, unknown> = {}): string =>
      JSON.stringify({
        schema: TRIAD_PLAYBOOK_SCHEMA,
        version: TRIAD_PLAYBOOK_SCHEMA_VERSION,
        template: rawBase,
        ...overrides
      })
    expect(guardCode(parseTriadPlaybookJson(envelopeOf({ schema: 'other-playbook' })))).toBe(
      'playbook_unsupported_schema'
    )
    expect(guardCode(parseTriadPlaybookJson(envelopeOf({ version: 2 })))).toBe(
      'playbook_unsupported_version'
    )
    expect(guardCode(parseTriadPlaybookJson(envelopeOf({ version: '1' })))).toBe(
      'playbook_unsupported_version'
    )
    expect(
      guardCode(parseTriadPlaybookJson(envelopeOf({ template: { ...rawBase, nodes: [null] } })))
    ).toBe('playbook_invalid_template')
    expect(guardCode(parseTriadPlaybookJson(envelopeOf({ meta: { isDefault: 'yes' } })))).toBe(
      'playbook_invalid_default_flag'
    )
    expect(guardCode(parseTriadPlaybookJson(envelopeOf({ meta: null })))).toBe(
      'playbook_invalid_meta'
    )
    expect(guardCode(parseTriadPlaybookJson(JSON.stringify({ ...rawBase, version: 2 })))).toBe(
      'playbook_unsupported_version'
    )
    expect(guardCode(parseTriadPlaybookJson(JSON.stringify({ ...rawBase, nodes: [null] })))).toBe(
      'playbook_invalid_template'
    )
  })

  it('parses valid envelopes and bare templates while normalizing meta and stripping dirty fields', () => {
    const parsed = guardValue(
      parseTriadPlaybookJson(
        JSON.stringify({
          schema: TRIAD_PLAYBOOK_SCHEMA,
          version: TRIAD_PLAYBOOK_SCHEMA_VERSION,
          template: { ...rawBase, runtimeState: 'stale' },
          meta: {
            description: '  hello  ',
            tags: [' a ', 'a', 'b'],
            isDefault: false,
            updatedAt: 42
          }
        })
      )
    )
    expect(parsed.template).toEqual({
      version: 1,
      id: 'template-1',
      name: 'Template One',
      maxConcurrency: 2,
      nodes: [
        {
          id: 'coordinator',
          label: 'Coordinator',
          kind: 'agent',
          agent: 'claude',
          dependsOn: []
        }
      ]
    })
    expect('runtimeState' in parsed.template).toBe(false)
    expect(parsed.meta).toEqual({ description: 'hello', tags: ['a', 'b'], updatedAt: 42 })
    const bare = guardValue(parseTriadPlaybookJson(JSON.stringify(rawBase)))
    expect(bare.template.id).toBe('template-1')
    expect(bare.meta).toBeUndefined()
  })
})

describe('exportTriadPlaybookJson', () => {
  it('strips runtime dirty fields and non-portable meta fields', () => {
    const dirtyNode: TriadDagNode & { runtimeState: string; staleField: number } = {
      ...baseNode,
      runtimeState: 'running',
      staleField: 42
    }
    const dirtyTemplate: TriadDagTemplate & { runtimeState: string; staleField: number } = {
      ...baseTemplate,
      nodes: [dirtyNode, ...baseTemplate.nodes.slice(1)],
      runtimeState: 'running',
      staleField: 42
    }
    const exported = guardValue(
      exportTriadPlaybookJson(dirtyTemplate, {
        description: '  Keep me  ',
        tags: ['one', 'one', 'two'],
        isDefault: true,
        updatedAt: 123
      })
    )
    expect(exported).not.toContain('runtimeState')
    expect(exported).not.toContain('staleField')
    expect(exported).not.toContain('isDefault')
    expect(exported).not.toContain('updatedAt')
    const envelope = readJsonObject(exported)
    expect(envelope.schema).toBe(TRIAD_PLAYBOOK_SCHEMA)
    expect(envelope.version).toBe(TRIAD_PLAYBOOK_SCHEMA_VERSION)
    expect(envelope.meta).toEqual({ description: 'Keep me', tags: ['one', 'two'] })
    const roundTrip = guardValue(parseTriadPlaybookJson(exported))
    expect(roundTrip.template.id).toBe('template-1')
    expect(roundTrip.template.nodes[0]?.position).toEqual({ x: 10, y: 20 })
    expect(roundTrip.meta).toEqual({ description: 'Keep me', tags: ['one', 'two'] })
    const noMeta = guardValue(exportTriadPlaybookJson(baseTemplate, { isDefault: true }))
    expect('meta' in readJsonObject(noMeta)).toBe(false)
    expect(
      guardCode(
        exportTriadPlaybookJson(baseTemplate, {
          description: 'x'.repeat(TRIAD_PLAYBOOK_MAX_DESC_LENGTH + 1)
        })
      )
    ).toBe('playbook_description_too_long')
  })
})

describe('summarizeTriadPlaybook', () => {
  it('summarizes nodes, loop edges, roles, and trimmed agents', () => {
    expect(summarizeTriadPlaybook(baseTemplate)).toEqual({
      nodeCount: 3,
      loopEdgeCount: 1,
      agentCount: 2,
      gateCount: 1,
      roleSummaries: [
        { nodeId: 'coordinator', role: 'Lead', agent: 'claude' },
        { nodeId: 'executor', role: 'Executor', agent: 'codex' },
        { nodeId: 'review', role: 'Review', agent: '' }
      ]
    })
    const trimmed = summarizeTriadPlaybook({
      ...baseTemplate,
      nodes: [
        { ...baseNode, roleLabel: '  Lead  ', agent: '  claude  ' },
        ...baseTemplate.nodes.slice(1)
      ]
    })
    expect(trimmed.roleSummaries[0]).toEqual({
      nodeId: 'coordinator',
      role: 'Lead',
      agent: 'claude'
    })
  })
})

describe('duplicateTriadPlaybook', () => {
  const sourceMeta: TriadPlaybookMeta = {
    description: 'Source',
    tags: ['a', 'b'],
    isDefault: true,
    updatedAt: 111
  }

  it('creates a deep deterministic copy with new identity and timestamp', () => {
    const templateSnapshot = JSON.stringify(baseTemplate)
    const metaSnapshot = JSON.stringify(sourceMeta)
    const duplicated = guardValue(
      duplicateTriadPlaybook(baseTemplate, '  template-copy  ', '  Copy Name  ', sourceMeta, 999)
    )
    expect(duplicated.template.id).toBe('template-copy')
    expect(duplicated.template.name).toBe('Copy Name')
    expect(duplicated.template.version).toBe(1)
    expect(duplicated.template.maxConcurrency).toBe(2)
    expect(duplicated.template.nodes).toEqual(baseTemplate.nodes)
    expect(duplicated.template.loopEdges).toEqual(baseTemplate.loopEdges)
    expect(duplicated.meta).toEqual({ description: 'Source', tags: ['a', 'b'], updatedAt: 999 })
    expect(JSON.stringify(baseTemplate)).toBe(templateSnapshot)
    expect(JSON.stringify(sourceMeta)).toBe(metaSnapshot)
    const duplicatedRoot = duplicated.template.nodes[0]
    if (duplicatedRoot === undefined) {
      throw new Error('Missing duplicated root node')
    }
    duplicatedRoot.dependsOn.push('mutated')
    if (duplicatedRoot.position !== undefined) {
      duplicatedRoot.position.x = 999
    }
    const duplicatedEdge = duplicated.template.loopEdges?.[0]
    if (duplicatedEdge === undefined) {
      throw new Error('Missing duplicated loop edge')
    }
    duplicatedEdge.maxIterations = 3
    duplicated.meta?.tags?.push('mutated')
    expect(baseTemplate.nodes[0]?.dependsOn).toEqual([])
    expect(baseTemplate.nodes[0]?.position).toEqual({ x: 10, y: 20 })
    expect(baseTemplate.loopEdges?.[0]?.maxIterations).toBe(2)
    expect(sourceMeta.tags).toEqual(['a', 'b'])
  })

  it('omits meta when no portable metadata remains and rejects invalid ids or meta', () => {
    const plain = guardValue(duplicateTriadPlaybook(baseTemplate, 'copy-2', 'Copy Two'))
    expect('meta' in plain).toBe(false)
    const defaultOnly = guardValue(
      duplicateTriadPlaybook(baseTemplate, 'copy-3', 'Copy Three', { isDefault: true })
    )
    expect('meta' in defaultOnly).toBe(false)
    expect(guardCode(duplicateTriadPlaybook(baseTemplate, '   ', 'Copy'))).toBe('dag_empty_id')
    expect(guardCode(duplicateTriadPlaybook(baseTemplate, 'copy', '   '))).toBe('dag_empty_name')
    expect(
      guardCode(
        duplicateTriadPlaybook(baseTemplate, 'copy', 'Copy', {
          description: 'x'.repeat(TRIAD_PLAYBOOK_MAX_DESC_LENGTH + 1)
        })
      )
    ).toBe('playbook_description_too_long')
  })
})

describe('triad playbook meta IPC channels', () => {
  it('registers three unique triad-prefixed channels and guards membership', () => {
    expect(TRIAD_PLAYBOOK_META_IPC_CHANNELS).toEqual({
      listPlaybookMeta: 'triad:listPlaybookMeta',
      savePlaybookMeta: 'triad:savePlaybookMeta',
      deletePlaybookMeta: 'triad:deletePlaybookMeta'
    })
    expect(TRIAD_PLAYBOOK_META_IPC_HANDLE_CHANNELS).toHaveLength(3)
    expect(new Set(TRIAD_PLAYBOOK_META_IPC_HANDLE_CHANNELS).size).toBe(3)
    for (const channel of TRIAD_PLAYBOOK_META_IPC_HANDLE_CHANNELS) {
      expect(channel.startsWith('triad:')).toBe(true)
      expect(isTriadPlaybookMetaIpcChannel(channel)).toBe(true)
    }
    expect(isTriadPlaybookMetaIpcChannel('triad:getSnapshot')).toBe(false)
    expect(isTriadPlaybookMetaIpcChannel('triad:unknownPlaybookChannel')).toBe(false)
    expect(isTriadPlaybookMetaIpcChannel('')).toBe(false)
  })

  it('keeps at most one default, drops default flags, and deletes empty meta keys on save', () => {
    const initial: TriadPlaybookMetaMap = {
      old: { isDefault: true },
      a: { description: 'A', isDefault: true },
      b: { tags: ['b'], isDefault: true },
      c: { description: 'C' }
    }
    const saved = guardValue(
      applyTriadPlaybookMetaSave(initial, '  d  ', {
        description: '  D  ',
        tags: [' x ', 'x', 'y'],
        isDefault: true
      })
    )
    expect('old' in saved).toBe(false)
    expect(saved.a).toEqual({ description: 'A' })
    expect(saved.b).toEqual({ tags: ['b'] })
    expect(saved.c).toEqual({ description: 'C' })
    expect(saved.d).toEqual({ description: 'D', tags: ['x', 'y'], isDefault: true })
    expect(
      Object.entries(saved)
        .filter(([, meta]) => meta.isDefault === true)
        .map(([id]) => id)
    ).toEqual(['d'])
    expect(initial.old.isDefault).toBe(true)
    expect(initial.a.isDefault).toBe(true)
    expect(initial.b.tags).toEqual(['b'])
    const switched = guardValue(applyTriadPlaybookMetaSave(saved, 'a', { isDefault: true }))
    expect(switched.a).toEqual({ isDefault: true })
    expect(switched.d).toEqual({ description: 'D', tags: ['x', 'y'] })
    expect(
      Object.entries(switched)
        .filter(([, meta]) => meta.isDefault === true)
        .map(([id]) => id)
    ).toEqual(['a'])
    expect(saved.a.isDefault).toBeUndefined()
    const cleared = guardValue(applyTriadPlaybookMetaSave(switched, 'a', undefined))
    expect('a' in cleared).toBe(false)
    expect(cleared.d).toEqual({ description: 'D', tags: ['x', 'y'] })
    const clearedByFalse = guardValue(
      applyTriadPlaybookMetaSave(switched, '  d  ', { isDefault: false })
    )
    expect('d' in clearedByFalse).toBe(false)
    expect('a' in switched).toBe(true)
  })

  it('returns guard codes for invalid ids or meta and deletes trimmed ids without mutating input', () => {
    const map: TriadPlaybookMetaMap = {
      a: { description: 'A' },
      b: { tags: ['b'] }
    }
    expect(guardCode(applyTriadPlaybookMetaSave(map, '   ', { description: 'x' }))).toBe(
      'playbook_invalid_template_id'
    )
    expect(guardCode(applyTriadPlaybookMetaSave(map, 'a', { isDefault: 'yes' }))).toBe(
      'playbook_invalid_default_flag'
    )
    expect(guardCode(applyTriadPlaybookMetaSave(map, 'a', null))).toBe('playbook_invalid_meta')
    expect(guardCode(applyTriadPlaybookMetaDelete(map, '   '))).toBe('playbook_invalid_template_id')
    const deleted = guardValue(applyTriadPlaybookMetaDelete(map, '  a  '))
    expect(deleted).toEqual({ b: { tags: ['b'] } })
    expect(deleted).not.toBe(map)
    expect(map.a).toEqual({ description: 'A' })
    const missing = guardValue(applyTriadPlaybookMetaDelete(map, 'missing'))
    expect(missing).toEqual(map)
  })
})
