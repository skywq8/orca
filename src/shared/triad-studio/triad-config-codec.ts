import {
  TRIAD_ARENA_MAX_CONCURRENCY,
  TRIAD_ARENA_MIN_CONCURRENCY,
  TRIAD_BUILTIN_ADVISOR_REDTEAM_PROMPT,
  TRIAD_CONFIG_SCHEMA_VERSION,
  TRIAD_DEFAULT_AGENT_PRIORITY
} from './triad-channels'
import type {
  TriadFlowMode,
  TriadPersistedConfig,
  TriadRole,
  TriadRoleAssignment,
  TriadRoleMap
} from './triad-types'

const TRIAD_ROLES: readonly TriadRole[] = ['coordinator', 'executor', 'advisor']

const ALLOWED_TOP_LEVEL_KEYS = new Set([
  'version',
  'confirmedByUser',
  'flowMode',
  'roles',
  'arenaMaxConcurrency',
  'advisorPromptTemplate',
  'dotWaveEnabled'
])

const ALLOWED_ROLE_KEYS = new Set(['agent', 'model', 'reasoningEffort', 'enabled'])

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function emptyRoleAssignment(): TriadRoleAssignment {
  return { agent: '', enabled: false }
}

function clampArenaConcurrency(value: unknown, warnings: string[]): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) {
    if (value !== undefined) {
      warnings.push('arenaMaxConcurrency invalid; reset to default 3')
    }
    return TRIAD_ARENA_MAX_CONCURRENCY
  }
  if (value < TRIAD_ARENA_MIN_CONCURRENCY) {
    warnings.push(`arenaMaxConcurrency ${value} clamped to minimum ${TRIAD_ARENA_MIN_CONCURRENCY}`)
    return TRIAD_ARENA_MIN_CONCURRENCY
  }
  if (value > TRIAD_ARENA_MAX_CONCURRENCY) {
    warnings.push(`arenaMaxConcurrency ${value} clamped to maximum ${TRIAD_ARENA_MAX_CONCURRENCY}`)
    return TRIAD_ARENA_MAX_CONCURRENCY
  }
  return value
}

function normalizeRoleAssignment(
  role: TriadRole,
  raw: unknown,
  warnings: string[]
): TriadRoleAssignment {
  if (!isPlainObject(raw)) {
    warnings.push(`roles.${role} invalid; reset to disabled`)
    return emptyRoleAssignment()
  }
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_ROLE_KEYS.has(key)) {
      warnings.push(`stripped unknown field roles.${role}.${key}`)
    }
  }
  const agent = typeof raw.agent === 'string' ? raw.agent.trim() : ''
  const enabled = typeof raw.enabled === 'boolean' ? raw.enabled && agent.length > 0 : false
  const assignment: TriadRoleAssignment = { agent, enabled }
  if (typeof raw.model === 'string' && raw.model.trim().length > 0) {
    assignment.model = raw.model.trim()
  }
  if (typeof raw.reasoningEffort === 'string' && raw.reasoningEffort.trim().length > 0) {
    assignment.reasoningEffort = raw.reasoningEffort.trim()
  }
  return assignment
}

export function createDefaultTriadConfig(): TriadPersistedConfig {
  return {
    version: TRIAD_CONFIG_SCHEMA_VERSION,
    confirmedByUser: false,
    flowMode: 'semi-auto',
    roles: {
      coordinator: emptyRoleAssignment(),
      executor: emptyRoleAssignment(),
      advisor: emptyRoleAssignment()
    },
    arenaMaxConcurrency: TRIAD_ARENA_MAX_CONCURRENCY,
    advisorPromptTemplate: TRIAD_BUILTIN_ADVISOR_REDTEAM_PROMPT,
    dotWaveEnabled: true
  }
}

export function buildRecommendedRoleConfig(
  detectedAgents: readonly string[]
): TriadPersistedConfig {
  const unique = new Set<string>()
  for (const raw of detectedAgents) {
    const agent = raw.trim()
    if (agent.length > 0) {
      unique.add(agent)
    }
  }
  const ordered: string[] = []
  for (const preferred of TRIAD_DEFAULT_AGENT_PRIORITY) {
    if (unique.has(preferred)) {
      ordered.push(preferred)
      unique.delete(preferred)
    }
  }
  for (const remaining of unique) {
    ordered.push(remaining)
  }

  if (ordered.length === 0) {
    return {
      ...createDefaultTriadConfig(),
      confirmedByUser: false,
      roles: {
        coordinator: emptyRoleAssignment(),
        executor: emptyRoleAssignment(),
        advisor: emptyRoleAssignment()
      }
    }
  }

  if (ordered.length === 1) {
    return {
      ...createDefaultTriadConfig(),
      confirmedByUser: false,
      roles: {
        coordinator: { agent: ordered[0], enabled: true },
        executor: { agent: ordered[0], enabled: true },
        advisor: emptyRoleAssignment()
      }
    }
  }

  if (ordered.length === 2) {
    return {
      ...createDefaultTriadConfig(),
      confirmedByUser: false,
      roles: {
        coordinator: { agent: ordered[0], enabled: true },
        executor: { agent: ordered[0], enabled: true },
        advisor: { agent: ordered[1], enabled: true }
      }
    }
  }

  return {
    ...createDefaultTriadConfig(),
    confirmedByUser: false,
    roles: {
      coordinator: { agent: ordered[0], enabled: true },
      executor: { agent: ordered[1], enabled: true },
      advisor: { agent: ordered[2], enabled: true }
    }
  }
}

export type TriadParsedConfigResult = {
  ok: boolean
  config: TriadPersistedConfig
  warnings: string[]
}

export function parseTriadPersistedConfig(raw: unknown): TriadParsedConfigResult {
  const fallback = createDefaultTriadConfig()
  let input: unknown = raw
  if (typeof raw === 'string') {
    try {
      input = JSON.parse(raw)
    } catch {
      return {
        ok: false,
        config: fallback,
        warnings: ['invalid JSON; reset to default config']
      }
    }
  }

  if (!isPlainObject(input)) {
    return {
      ok: false,
      config: fallback,
      warnings: ['config must be a plain object; reset to default config']
    }
  }

  if (input.version !== TRIAD_CONFIG_SCHEMA_VERSION) {
    return {
      ok: false,
      config: fallback,
      warnings: [`unsupported config version ${String(input.version)}; reset to default config`]
    }
  }

  const warnings: string[] = []
  for (const key of Object.keys(input)) {
    if (!ALLOWED_TOP_LEVEL_KEYS.has(key)) {
      warnings.push(`stripped unknown field ${key}`)
    }
  }

  const flowMode: TriadFlowMode =
    input.flowMode === 'full-auto' || input.flowMode === 'semi-auto'
      ? input.flowMode
      : fallback.flowMode
  if (input.flowMode !== 'full-auto' && input.flowMode !== 'semi-auto') {
    warnings.push('flowMode invalid; reset to semi-auto')
  }

  const confirmedByUser = typeof input.confirmedByUser === 'boolean' ? input.confirmedByUser : false
  if (typeof input.confirmedByUser !== 'boolean') {
    warnings.push('confirmedByUser invalid; reset to false')
  }

  const rawRoles = isPlainObject(input.roles) ? input.roles : null
  if (!rawRoles) {
    warnings.push('roles invalid; reset all roles to disabled')
  }
  const roles: TriadRoleMap = {
    coordinator: emptyRoleAssignment(),
    executor: emptyRoleAssignment(),
    advisor: emptyRoleAssignment()
  }
  for (const role of TRIAD_ROLES) {
    if (rawRoles) {
      roles[role] = normalizeRoleAssignment(role, rawRoles[role], warnings)
    }
  }

  const arenaMaxConcurrency = clampArenaConcurrency(input.arenaMaxConcurrency, warnings)
  let advisorPromptTemplate = TRIAD_BUILTIN_ADVISOR_REDTEAM_PROMPT
  if (
    typeof input.advisorPromptTemplate === 'string' &&
    input.advisorPromptTemplate.trim().length > 0
  ) {
    advisorPromptTemplate = input.advisorPromptTemplate
  } else {
    warnings.push('advisorPromptTemplate invalid; reset to builtin red-team prompt')
  }

  let dotWaveEnabled = fallback.dotWaveEnabled
  if (typeof input.dotWaveEnabled === 'boolean') {
    dotWaveEnabled = input.dotWaveEnabled
  } else {
    warnings.push('dotWaveEnabled invalid; reset to default')
  }

  return {
    ok: true,
    config: {
      version: TRIAD_CONFIG_SCHEMA_VERSION,
      confirmedByUser,
      flowMode,
      roles,
      arenaMaxConcurrency,
      advisorPromptTemplate,
      dotWaveEnabled
    },
    warnings
  }
}

export function serializeTriadPersistedConfig(config: TriadPersistedConfig): string {
  const parsed = parseTriadPersistedConfig(config)
  if (!parsed.ok) {
    throw new Error(`Invalid Triad persisted config: ${parsed.warnings.join('; ')}`)
  }
  return JSON.stringify(parsed.config, null, 2)
}
