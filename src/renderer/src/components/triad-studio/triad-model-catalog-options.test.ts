import { describe, expect, it } from 'vitest'
import { ANTIGRAVITY_SESSION_OPTION_CATALOG } from '../../../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-antigravity'
import { DSH_LAUNCH_OPTION_CATALOG } from '../../../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-dsh'
import type { AgentSessionModelOption } from '../../../../shared/agent-session/options/model-catalog/agent-session-model-option'
import type { AgentSessionOptionCatalog } from '../../../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-types'
import type { TriadRoleMap } from '../../../../shared/triad-studio/triad-types'
import {
  mergeTriadModelChoices,
  resolveTriadAgentId,
  resolveTriadEffortChoices,
  resolveTriadPermissionChoices
} from './triad-model-catalog-options'

function liveModel(
  id: string,
  overrides: Partial<AgentSessionModelOption> = {}
): AgentSessionModelOption {
  return { id, label: id.toUpperCase(), isDefault: false, efforts: [], ...overrides }
}

const seedCatalog: AgentSessionOptionCatalog = {
  models: [
    {
      id: 'seed-model',
      label: 'Seed Model',
      isDefault: true,
      options: [
        {
          id: 'effort',
          label: 'Reasoning effort',
          kind: {
            type: 'select',
            choices: [{ value: 'seed-low', label: 'Seed low' }],
            defaultValue: 'seed-low'
          },
          apply: {}
        }
      ]
    }
  ],
  modelApply: {}
}

describe('resolveTriadEffortChoices', () => {
  it('falls back to DSH unknownModelOptions for empty and custom models', () => {
    const emptyValues = resolveTriadEffortChoices([], DSH_LAUNCH_OPTION_CATALOG).map(
      (choice) => choice.value
    )
    expect(emptyValues).toEqual([
      'default',
      'none',
      'off',
      'minimal',
      'low',
      'medium',
      'high',
      'xhigh',
      'max'
    ])
    expect(
      resolveTriadEffortChoices([], DSH_LAUNCH_OPTION_CATALOG, 'deepseek-custom').map(
        (choice) => choice.value
      )
    ).toEqual(emptyValues)
  })

  it('falls back to Antigravity unknownModelOptions when no model is selected', () => {
    expect(resolveTriadEffortChoices([], ANTIGRAVITY_SESSION_OPTION_CATALOG)).toEqual([
      { value: 'low', label: 'Low' },
      { value: 'medium', label: 'Medium' },
      { value: 'high', label: 'High' }
    ])
  })

  it('prefers the selected live model efforts over seed choices', () => {
    const live = [
      liveModel('seed-model', {
        efforts: [{ value: 'live-high', label: 'Live high' }]
      })
    ]
    expect(resolveTriadEffortChoices(live, seedCatalog, 'seed-model')).toEqual([
      { value: 'live-high', label: 'Live high' }
    ])
  })

  it('uses chatEfforts when a live model has no CLI efforts', () => {
    const live = [
      liveModel('chat-model', {
        chatEfforts: [{ value: 'chat-medium', label: 'Chat medium' }]
      })
    ]
    expect(resolveTriadEffortChoices(live, null, 'chat-model')).toEqual([
      { value: 'chat-medium', label: 'Chat medium' }
    ])
  })

  it('falls back to the default live row when no model is selected', () => {
    const live = [
      liveModel('first', { efforts: [{ value: 'first-low', label: 'First low' }] }),
      liveModel('default', {
        isDefault: true,
        efforts: [{ value: 'default-high', label: 'Default high' }]
      })
    ]
    expect(resolveTriadEffortChoices(live, seedCatalog, '')).toEqual([
      { value: 'default-high', label: 'Default high' }
    ])
  })

  it('falls back to seed model efforts when live rows have no efforts', () => {
    expect(resolveTriadEffortChoices([liveModel('seed-model')], seedCatalog)).toEqual([
      { value: 'seed-low', label: 'Seed low' }
    ])
  })

  it('filters blank choices and deduplicates by value', () => {
    const live = [
      liveModel('dedup', {
        efforts: [
          { value: ' ', label: 'Blank' },
          { value: ' high ', label: ' High ' },
          { value: 'high', label: 'Duplicate' },
          { value: 'low', label: '' }
        ]
      })
    ]
    expect(resolveTriadEffortChoices(live, null)).toEqual([
      { value: 'high', label: 'High' },
      { value: 'low', label: 'low' }
    ])
  })
})

describe('mergeTriadModelChoices', () => {
  it('deduplicates by id and prefers live labels over seed labels', () => {
    const seed = [
      { id: 'shared', label: 'Seed label', options: [] },
      { id: 'seed-only', label: 'Seed only', options: [] }
    ]
    const live = [
      liveModel('shared', { label: 'Live label' }),
      liveModel('live-only', { label: ' ' })
    ]
    expect(mergeTriadModelChoices(live, seed)).toEqual([
      { value: 'shared', label: 'Live label' },
      { value: 'seed-only', label: 'Seed only' },
      { value: 'live-only', label: 'live-only' }
    ])
  })
})

describe('resolveTriadPermissionChoices', () => {
  it('filters permission choices by the resolved agent chat support', () => {
    expect(resolveTriadPermissionChoices('claude')).toEqual([
      'own',
      'ask',
      'accept-edits',
      'auto',
      'full-access'
    ])
    expect(resolveTriadPermissionChoices('dsh')).toEqual(['own', 'ask', 'full-access'])
    expect(resolveTriadPermissionChoices('pi')).toEqual([])
  })
})

describe('resolveTriadAgentId', () => {
  const roles: TriadRoleMap = {
    coordinator: { agent: ' claude ', enabled: true },
    executor: { agent: 'codex', enabled: true },
    advisor: { agent: 'antigravity', enabled: true }
  }

  it('maps role names to configured agents and keeps direct agent ids', () => {
    expect(resolveTriadAgentId('coordinator', roles)).toBe('claude')
    expect(resolveTriadAgentId('executor', roles)).toBe('codex')
    expect(resolveTriadAgentId(' dsh ', roles)).toBe('dsh')
    expect(resolveTriadAgentId(undefined, roles)).toBe('')
    expect(resolveTriadAgentId('advisor', undefined)).toBe('')
  })
})
