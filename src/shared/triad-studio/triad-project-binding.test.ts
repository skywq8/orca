import { describe, expect, it } from 'vitest'
import type { TriadDagNode, TriadDagTemplate } from './triad-dag-contract'
import { validateTriadDagTemplate } from './triad-dag-contract'
import type { TriadPlaybookMetaMap } from './triad-playbook-channels'
import { applyTriadPlaybookMetaSave } from './triad-playbook-channels'
import type { PlaybookGuardResult, TriadPlaybookMeta } from './triad-playbook-meta'
import {
  decodeUnknownDagTemplate,
  duplicateTriadPlaybook,
  exportTriadPlaybookJson
} from './triad-playbook-meta'
import {
  TRIAD_PLAYBOOK_MAX_BOUND_PROJECTS,
  TRIAD_PROJECT_ID_MAX_LENGTH,
  buildBoundPlaybookMetaUpdate,
  buildUnboundPlaybookMetaUpdate,
  findTriadBoundPlaybookId,
  normalizeTriadBoundProjectIds,
  resolveTriadProjectPlaybookId
} from './triad-project-binding'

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

describe('normalizeTriadBoundProjectIds', () => {
  it('treats empty and blank input as unbound', () => {
    expect(guardValue(normalizeTriadBoundProjectIds(undefined))).toBeUndefined()
    expect(guardValue(normalizeTriadBoundProjectIds([]))).toBeUndefined()
    expect(guardValue(normalizeTriadBoundProjectIds(['  ', '']))).toBeUndefined()
  })

  it('trims, deduplicates, and enforces project count and id length limits', () => {
    expect(guardValue(normalizeTriadBoundProjectIds([' p1 ', 'p1', 'p2 ', '']))).toEqual([
      'p1',
      'p2'
    ])
    const many = Array.from({ length: TRIAD_PLAYBOOK_MAX_BOUND_PROJECTS + 1 }, (_, i) => `p${i}`)
    expect(guardValue(normalizeTriadBoundProjectIds(many.slice(0, -1)))?.length).toBe(
      TRIAD_PLAYBOOK_MAX_BOUND_PROJECTS
    )
    expect(guardCode(normalizeTriadBoundProjectIds(many))).toBe('playbook_too_many_bound_projects')
    const tooLong = 'x'.repeat(TRIAD_PROJECT_ID_MAX_LENGTH + 1)
    expect(guardCode(normalizeTriadBoundProjectIds([tooLong]))).toBe(
      'playbook_bound_project_id_too_long'
    )
  })

  it('rejects non-array and non-string input', () => {
    expect(guardCode(normalizeTriadBoundProjectIds('p1'))).toBe('playbook_invalid_bound_projects')
    expect(guardCode(normalizeTriadBoundProjectIds(['p1', 2]))).toBe(
      'playbook_invalid_bound_projects'
    )
    expect(guardCode(normalizeTriadBoundProjectIds({ boundProjectIds: ['p1'] }))).toBe(
      'playbook_invalid_bound_projects'
    )
  })
})

const boundMetaMap: TriadPlaybookMetaMap = {
  'builtin-1': { isDefault: true },
  'builtin-2': { boundProjectIds: ['proj-a'] },
  'saved-3': { boundProjectIds: ['proj-b'] },
  'saved-missing': { boundProjectIds: ['proj-gone'] }
}

describe('project binding lookup', () => {
  const available = ['builtin-1', 'builtin-2', 'saved-3']

  it('finds a bound template across the merged builtin and saved pool', () => {
    expect(findTriadBoundPlaybookId(boundMetaMap, '  proj-a  ', available)).toBe('builtin-2')
    expect(findTriadBoundPlaybookId(boundMetaMap, 'proj-b', available)).toBe('saved-3')
    expect(findTriadBoundPlaybookId(boundMetaMap, 'proj-unknown', available)).toBeUndefined()
    expect(findTriadBoundPlaybookId(boundMetaMap, '   ', available)).toBeUndefined()
  })

  it('prefers a binding over the global default and falls back when missing', () => {
    expect(resolveTriadProjectPlaybookId(boundMetaMap, 'proj-b', available)).toBe('saved-3')
    expect(resolveTriadProjectPlaybookId(boundMetaMap, 'proj-a', available)).toBe('builtin-2')
    expect(resolveTriadProjectPlaybookId(boundMetaMap, 'proj-gone', available)).toBe('builtin-1')
    expect(resolveTriadProjectPlaybookId(boundMetaMap, undefined, available)).toBe('builtin-1')
    expect(resolveTriadProjectPlaybookId(boundMetaMap, 'proj-a', [])).toBeUndefined()
  })
})

describe('bound project meta updates', () => {
  it('adds trimmed project ids and ignores empty or oversized ids', () => {
    expect(buildBoundPlaybookMetaUpdate(undefined, '  proj-a  ')).toEqual({
      boundProjectIds: ['proj-a']
    })
    expect(
      buildBoundPlaybookMetaUpdate({ boundProjectIds: ['proj-a'], description: 'D' }, 'proj-a')
    ).toEqual({ description: 'D', boundProjectIds: ['proj-a'] })
    expect(buildBoundPlaybookMetaUpdate(undefined, '   ')).toBeUndefined()
    const tooLong = 'x'.repeat(TRIAD_PROJECT_ID_MAX_LENGTH + 1)
    expect(buildBoundPlaybookMetaUpdate(undefined, tooLong)).toBeUndefined()
  })

  it('removes bindings without leaving an updatedAt zombie', () => {
    const twoProjects: TriadPlaybookMeta = { boundProjectIds: ['proj-a', 'proj-b'], updatedAt: 5 }
    expect(buildUnboundPlaybookMetaUpdate(twoProjects, 'proj-a')).toEqual({
      boundProjectIds: ['proj-b'],
      updatedAt: 5
    })
    expect(
      buildUnboundPlaybookMetaUpdate({ boundProjectIds: ['proj-a'], updatedAt: 5 }, 'proj-a')
    ).toBeUndefined()
    expect(
      buildUnboundPlaybookMetaUpdate(
        { boundProjectIds: ['proj-a'], description: 'D', updatedAt: 5 },
        'proj-a'
      )
    ).toEqual({ description: 'D', updatedAt: 5 })
  })

  it('cleans zombie entries when another template claims a project binding', () => {
    const initial: TriadPlaybookMetaMap = {
      old: { boundProjectIds: ['proj-1'], updatedAt: 1 },
      keep: { description: 'K', boundProjectIds: ['proj-1', 'proj-2'], updatedAt: 2 },
      zombie: { updatedAt: 9 }
    }
    const saved = guardValue(
      applyTriadPlaybookMetaSave(initial, 'new', { boundProjectIds: ['proj-1'], updatedAt: 3 })
    )
    expect(saved).toEqual({
      keep: { description: 'K', boundProjectIds: ['proj-2'], updatedAt: 2 },
      new: { boundProjectIds: ['proj-1'], updatedAt: 3 }
    })
  })

  it('releases bindings when saving meta without boundProjectIds', () => {
    const released = guardValue(
      applyTriadPlaybookMetaSave({ t1: { boundProjectIds: ['proj-1'], updatedAt: 1 } }, 't1', {
        description: 'A'
      })
    )
    expect(released).toEqual({ t1: { description: 'A' } })
  })
})

const boundNode: TriadDagNode = {
  id: 'n1',
  label: 'Node',
  kind: 'agent',
  agent: 'claude',
  dependsOn: [],
  permissionMode: 'accept-edits',
  interactionMode: 'plan'
}

const template: TriadDagTemplate = {
  version: 1,
  id: 'tpl',
  name: 'Template',
  maxConcurrency: 1,
  nodes: [boundNode]
}

const boundMeta: TriadPlaybookMeta = {
  description: 'Desc',
  tags: ['alpha'],
  boundProjectIds: ['proj-1'],
  isDefault: true,
  updatedAt: 7
}

describe('portability and node execution fields', () => {
  it('strips boundProjectIds from export and duplicate while keeping node modes', () => {
    const exported = guardValue(exportTriadPlaybookJson(template, boundMeta))
    expect(exported).not.toContain('boundProjectIds')
    expect(exported).toContain('"permissionMode": "accept-edits"')
    expect(exported).toContain('"interactionMode": "plan"')
    const duplicated = guardValue(duplicateTriadPlaybook(template, 'copy', 'Copy', boundMeta, 42))
    expect(duplicated.meta).toEqual({ description: 'Desc', tags: ['alpha'], updatedAt: 42 })
    expect(duplicated.template.nodes[0]?.permissionMode).toBe('accept-edits')
  })

  it('preserves valid execution fields while decoding and validating templates', () => {
    const decoded = guardValue(decodeUnknownDagTemplate(template))
    expect(decoded.nodes[0]).toMatchObject({
      permissionMode: 'accept-edits',
      interactionMode: 'plan'
    })
    const validated = guardValue(validateTriadDagTemplate(template))
    expect(validated.template.nodes[0]?.permissionMode).toBe('accept-edits')
    expect(validated.template.nodes[0]?.interactionMode).toBe('plan')
  })

  it('rejects invalid permission and interaction enum values', () => {
    const badPermission: unknown = {
      ...template,
      nodes: [{ ...boundNode, permissionMode: 'turbo' }]
    }
    expect(guardCode(decodeUnknownDagTemplate(badPermission))).toBe('playbook_invalid_template')
    const badInteraction: unknown = {
      ...template,
      nodes: [{ ...boundNode, interactionMode: 'yolo' }]
    }
    expect(guardCode(decodeUnknownDagTemplate(badInteraction))).toBe('playbook_invalid_template')
    const tamperedPermission: TriadDagTemplate = JSON.parse(
      JSON.stringify({ ...template, nodes: [{ ...boundNode, permissionMode: 'turbo' }] })
    )
    expect(guardCode(validateTriadDagTemplate(tamperedPermission))).toBe(
      'dag_invalid_permission_mode'
    )
    const tamperedInteraction: TriadDagTemplate = JSON.parse(
      JSON.stringify({ ...template, nodes: [{ ...boundNode, interactionMode: 'yolo' }] })
    )
    expect(guardCode(validateTriadDagTemplate(tamperedInteraction))).toBe(
      'dag_invalid_interaction_mode'
    )
  })
})
