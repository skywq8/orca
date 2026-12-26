import type { TriadGuardResult } from './triad-types'

export const TRIAD_GROUP_SCHEMA_VERSION = 1 as const
export const TRIAD_GROUP_MIN_CONCURRENCY = 1 as const
export const TRIAD_GROUP_DEFAULT_CONCURRENCY = 2 as const
export const TRIAD_GROUP_MAX_CONCURRENCY = 6 as const
export const TRIAD_CIRCUIT_BREAKER_MAX_REPEAT = 2 as const
export const TRIAD_GROUP_TIERS = ['t0-solo', 't1-duo', 't2-squad'] as const
export type TriadGroupTier = (typeof TRIAD_GROUP_TIERS)[number]
export const TRIAD_GROUP_STATUSES = [
  'draft',
  'queued',
  'running',
  'awaiting_gate',
  'completed',
  'failed',
  'circuit_broken',
  'merged'
] as const
export type TriadGroupStatus = (typeof TRIAD_GROUP_STATUSES)[number]
export const TRIAD_GROUP_IPC_CHANNELS = {
  listGroups: 'triad:listGroups',
  saveGroup: 'triad:saveGroup',
  deleteGroup: 'triad:deleteGroup',
  startGroup: 'triad:startGroup',
  cancelGroup: 'triad:cancelGroup',
  auditGroupScope: 'triad:auditGroupScope',
  listGroupDiffs: 'triad:listGroupDiffs'
} as const
export type TriadGroupIpcHandleChannel =
  (typeof TRIAD_GROUP_IPC_CHANNELS)[keyof typeof TRIAD_GROUP_IPC_CHANNELS]
export const TRIAD_GROUP_IPC_HANDLE_CHANNELS: readonly TriadGroupIpcHandleChannel[] =
  Object.values(TRIAD_GROUP_IPC_CHANNELS)

const CH_SET: ReadonlySet<string> = new Set(TRIAD_GROUP_IPC_HANDLE_CHANNELS)
const TIER_SET: ReadonlySet<string> = new Set(TRIAD_GROUP_TIERS)
const STATUS_SET: ReadonlySet<string> = new Set(TRIAD_GROUP_STATUSES)
const SECRET_RE =
  /(?:^|\/)(?:\.env(?:\..+)?|id_rsa|id_ed25519|credentials\.json|[^/]+\.(?:pem|key|p12|pfx))$/i

export const isTriadGroupIpcChannel = (ch: string): ch is TriadGroupIpcHandleChannel =>
  CH_SET.has(ch)
export const isTriadGroupTier = (v: unknown): v is TriadGroupTier =>
  typeof v === 'string' && TIER_SET.has(v)
export const isTriadGroupStatus = (v: unknown): v is TriadGroupStatus =>
  typeof v === 'string' && STATUS_SET.has(v)

export type TriadGroupRecord = {
  version: typeof TRIAD_GROUP_SCHEMA_VERSION
  id: string
  projectId: string
  title: string
  goal: string
  tier: TriadGroupTier
  templateId: string
  status: TriadGroupStatus
  runId: string
  pinnedWorktreeId?: string
  branchName?: string
  baseRef?: string
  allowedPaths?: string[]
  createdAt: number
  updatedAt: number
  error?: string
  repeatFailureCount?: number
  lastFailureSignature?: string
}
export type TriadScopeAuditResult = {
  ok: boolean
  inScope: string[]
  outOfScope: string[]
  blockedSecrets: string[]
}
export type TriadCircuitBreakerState = { repeatCount: number; lastSignature?: string }
export type TriadCircuitBreakerDecision = {
  tripped: boolean
  repeatCount: number
  signature: string
}

type OptKey = 'pinnedWorktreeId' | 'branchName' | 'baseRef' | 'error' | 'lastFailureSignature'
const OPT_KEYS: readonly OptKey[] = [
  'pinnedWorktreeId',
  'branchName',
  'baseRef',
  'error',
  'lastFailureSignature'
]

const isObj = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v)
const normPath = (raw: string): string => raw.trim().replaceAll('\\', '/').replace(/^\.\//, '')
const isUnsafe = (p: string): boolean =>
  !p || p.startsWith('/') || /^[a-zA-Z]:/.test(p) || p.split('/').includes('..')
const bad = (code: string, message: string): TriadGuardResult<TriadGroupRecord> => ({
  ok: false,
  code,
  message
})
const normErr = (s: string | undefined): string =>
  (s ?? '').trim().replace(/\s+/g, ' ').toLowerCase()

export function resolveTriadGroupConcurrency(req: number | undefined, isFolder: boolean): number {
  if (isFolder) {
    return TRIAD_GROUP_MIN_CONCURRENCY
  }
  const n =
    typeof req === 'number' && Number.isFinite(req)
      ? Math.trunc(req)
      : TRIAD_GROUP_DEFAULT_CONCURRENCY
  return Math.min(TRIAD_GROUP_MAX_CONCURRENCY, Math.max(TRIAD_GROUP_MIN_CONCURRENCY, n))
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const isNonNegInt = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0

function parsePaths(raw: unknown): string[] | null | undefined {
  if (raw === undefined) {
    return undefined
  }
  if (!Array.isArray(raw)) {
    return null
  }
  const paths: string[] = []
  for (const item of raw) {
    const p = typeof item === 'string' ? normPath(item) : ''
    if (isUnsafe(p)) {
      return null
    }
    if (!paths.includes(p)) {
      paths.push(p)
    }
  }
  return paths
}

function readOpts(raw: Record<string, unknown>): Partial<Pick<TriadGroupRecord, OptKey>> | null {
  const out: Partial<Pick<TriadGroupRecord, OptKey>> = {}
  for (const k of OPT_KEYS) {
    const v = raw[k]
    if (v === undefined) {
      continue
    }
    if (typeof v !== 'string' || v.trim().length === 0) {
      return null
    }
    out[k] = v.trim()
  }
  return out
}

type ReqKey = 'id' | 'projectId' | 'title' | 'goal' | 'templateId' | 'runId'
const REQ_KEYS: readonly ReqKey[] = ['id', 'projectId', 'title', 'goal', 'templateId', 'runId']

function readReqs(raw: Record<string, unknown>): Record<ReqKey, string> | null {
  const out = { id: '', projectId: '', title: '', goal: '', templateId: '', runId: '' }
  for (const k of REQ_KEYS) {
    const v = raw[k]
    if (typeof v !== 'string' || v.trim().length === 0) {
      return null
    }
    out[k] = v.trim()
  }
  return out
}

export function validateTriadGroupRecord(raw: unknown): TriadGuardResult<TriadGroupRecord> {
  if (!isObj(raw) || raw.version !== TRIAD_GROUP_SCHEMA_VERSION) {
    return bad('group_invalid_version', 'Group record must have version 1.')
  }
  const reqs = readReqs(raw)
  if (reqs === null) {
    return bad('group_missing_field', 'Required group text fields are missing.')
  }
  if (!isTriadGroupTier(raw.tier) || !isTriadGroupStatus(raw.status)) {
    return bad('group_invalid_enum', 'Group tier or status is invalid.')
  }
  if (!isNum(raw.createdAt) || !isNum(raw.updatedAt)) {
    return bad('group_invalid_timestamp', 'Group timestamps must be finite numbers.')
  }
  const opts = readOpts(raw)
  const paths = parsePaths(raw.allowedPaths)
  if (opts === null || paths === null) {
    return bad('group_invalid_optional', 'Group optional fields or allowedPaths are invalid.')
  }
  const repeat = raw.repeatFailureCount
  if (repeat !== undefined && !isNonNegInt(repeat)) {
    return bad('group_invalid_repeat', 'repeatFailureCount must be a non-negative integer.')
  }
  return {
    ok: true,
    value: {
      version: TRIAD_GROUP_SCHEMA_VERSION,
      ...reqs,
      tier: raw.tier,
      status: raw.status,
      createdAt: raw.createdAt,
      updatedAt: raw.updatedAt,
      ...opts,
      ...(paths === undefined ? {} : { allowedPaths: paths }),
      ...(repeat === undefined ? {} : { repeatFailureCount: repeat })
    }
  }
}

function matchesPattern(file: string, pattern: string): boolean {
  if (pattern.endsWith('/')) {
    return file.startsWith(pattern)
  }
  if (!pattern.includes('*')) {
    return file === pattern || file.startsWith(`${pattern}/`)
  }
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  const body = escaped.replace(/\*\*\/|\*\*|\*/g, (t) =>
    t === '**/' ? '(?:.*/)?' : t === '**' ? '.*' : '[^/]*'
  )
  return new RegExp(`^${body}$`).test(file)
}

export function evaluateTriadGroupScopeAudit(
  changedFiles: readonly string[],
  allowedPaths: readonly string[]
): TriadScopeAuditResult {
  const [inScope, outOfScope, blockedSecrets]: [string[], string[], string[]] = [[], [], []]
  const patterns = allowedPaths.map(normPath).filter((p) => !isUnsafe(p))
  for (const rawFile of changedFiles) {
    const file = normPath(rawFile)
    if (!file) {
      continue
    }
    if (SECRET_RE.test(file)) {
      blockedSecrets.push(file)
    } else if (!patterns.length || patterns.some((p) => matchesPattern(file, p))) {
      inScope.push(file)
    } else {
      outOfScope.push(file)
    }
  }
  return { ok: !blockedSecrets.length && !outOfScope.length, inScope, outOfScope, blockedSecrets }
}

export function evaluateTriadCircuitBreaker(
  prev: TriadCircuitBreakerState,
  nextError: string | undefined
): TriadCircuitBreakerDecision {
  const signature = normErr(nextError)
  if (!signature) {
    return { tripped: false, repeatCount: 0, signature: '' }
  }
  const repeatCount =
    signature === normErr(prev.lastSignature) ? Math.max(1, prev.repeatCount) + 1 : 1
  return { tripped: repeatCount >= TRIAD_CIRCUIT_BREAKER_MAX_REPEAT, repeatCount, signature }
}
