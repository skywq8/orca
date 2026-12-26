import { describe, expect, it } from 'vitest'
import {
  TRIAD_GROUP_IPC_CHANNELS,
  TRIAD_GROUP_IPC_HANDLE_CHANNELS,
  TRIAD_GROUP_SCHEMA_VERSION,
  evaluateTriadCircuitBreaker,
  evaluateTriadGroupScopeAudit,
  isTriadGroupIpcChannel,
  resolveTriadGroupConcurrency,
  validateTriadGroupRecord,
  type TriadGroupRecord
} from './triad-group-contract'

function sampleGroup(overrides: Partial<TriadGroupRecord> = {}): TriadGroupRecord {
  return {
    version: TRIAD_GROUP_SCHEMA_VERSION,
    id: 'group-1',
    projectId: 'repo-1',
    title: 'Fix login validation',
    goal: 'Validate empty password and add unit tests',
    tier: 't1-duo',
    templateId: 't1-duo-flow',
    status: 'draft',
    runId: 'run-group-1',
    createdAt: 1_000,
    updatedAt: 2_000,
    ...overrides
  }
}

describe('resolveTriadGroupConcurrency', () => {
  it('locks folder workspaces strictly to 1 and clamps git repos to 1..6', () => {
    expect(resolveTriadGroupConcurrency(4, true)).toBe(1)
    expect(resolveTriadGroupConcurrency(undefined, true)).toBe(1)
    expect(resolveTriadGroupConcurrency(undefined, false)).toBe(2)
    expect(resolveTriadGroupConcurrency(Number.NaN, false)).toBe(2)
    expect(resolveTriadGroupConcurrency(0, false)).toBe(1)
    expect(resolveTriadGroupConcurrency(-3, false)).toBe(1)
    expect(resolveTriadGroupConcurrency(3.9, false)).toBe(3)
    expect(resolveTriadGroupConcurrency(99, false)).toBe(6)
  })
})

describe('validateTriadGroupRecord', () => {
  it('accepts valid records and normalizes allowedPaths and trimmed fields', () => {
    const res = validateTriadGroupRecord({
      ...sampleGroup(),
      id: '  group-1  ',
      pinnedWorktreeId: ' wt-1 ',
      allowedPaths: ['.\\src\\auth\\**', 'src/auth/**', 'src/login.ts'],
      repeatFailureCount: 1
    })
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.value.id).toBe('group-1')
      expect(res.value.pinnedWorktreeId).toBe('wt-1')
      expect(res.value.allowedPaths).toEqual(['src/auth/**', 'src/login.ts'])
      expect(res.value.repeatFailureCount).toBe(1)
    }
  })

  it('rejects invalid versions, missing required fields, bad enums, and unsafe paths', () => {
    expect(validateTriadGroupRecord({ ...sampleGroup(), version: 2 }).ok).toBe(false)
    expect(validateTriadGroupRecord({ ...sampleGroup(), goal: '   ' }).ok).toBe(false)
    expect(validateTriadGroupRecord({ ...sampleGroup(), tier: 't9' }).ok).toBe(false)
    expect(validateTriadGroupRecord({ ...sampleGroup(), status: 'unknown' }).ok).toBe(false)
    expect(validateTriadGroupRecord({ ...sampleGroup(), pinnedWorktreeId: '  ' }).ok).toBe(false)
    expect(validateTriadGroupRecord({ ...sampleGroup(), allowedPaths: ['../secrets'] }).ok).toBe(
      false
    )
    expect(
      validateTriadGroupRecord({ ...sampleGroup(), allowedPaths: ['C:/Windows/win.ini'] }).ok
    ).toBe(false)
    expect(validateTriadGroupRecord({ ...sampleGroup(), repeatFailureCount: -1 }).ok).toBe(false)
  })
})

describe('evaluateTriadGroupScopeAudit', () => {
  it('blocks secrets unconditionally even when allowedPaths is empty or wildcard', () => {
    const wildcardAudit = evaluateTriadGroupScopeAudit(
      ['.env', 'apps/web/.env.local', 'certs/prod.pem', 'keys/id_rsa', 'src/app.ts'],
      ['**']
    )
    expect(wildcardAudit.ok).toBe(false)
    expect(wildcardAudit.blockedSecrets).toEqual([
      '.env',
      'apps/web/.env.local',
      'certs/prod.pem',
      'keys/id_rsa'
    ])
    expect(wildcardAudit.inScope).toEqual(['src/app.ts'])
    expect(wildcardAudit.outOfScope).toEqual([])

    const emptyAllowedAudit = evaluateTriadGroupScopeAudit(['config/credentials.json', 'a.ts'], [])
    expect(emptyAllowedAudit.ok).toBe(false)
    expect(emptyAllowedAudit.blockedSecrets).toEqual(['config/credentials.json'])
    expect(emptyAllowedAudit.inScope).toEqual(['a.ts'])
  })

  it('distinguishes in-scope and out-of-scope files with exact, prefix, and glob patterns', () => {
    const audit = evaluateTriadGroupScopeAudit(
      ['src/auth/login.ts', 'src/auth/deep/hash.ts', 'src/billing/pay.ts', 'README.md'],
      ['src/auth/**', 'README.md']
    )
    expect(audit.ok).toBe(false)
    expect(audit.inScope).toEqual(['src/auth/login.ts', 'src/auth/deep/hash.ts', 'README.md'])
    expect(audit.outOfScope).toEqual(['src/billing/pay.ts'])
    expect(audit.blockedSecrets).toEqual([])

    const clean = evaluateTriadGroupScopeAudit(['src/auth/login.ts'], ['src/auth/'])
    expect(clean.ok).toBe(true)
  })
})

describe('evaluateTriadCircuitBreaker', () => {
  it('trips on 2 consecutive identical normalized errors and resets on different or empty errors', () => {
    const first = evaluateTriadCircuitBreaker({ repeatCount: 0 }, '  TS2339: Missing  prop ')
    expect(first).toEqual({ tripped: false, repeatCount: 1, signature: 'ts2339: missing prop' })

    const second = evaluateTriadCircuitBreaker(
      { repeatCount: first.repeatCount, lastSignature: first.signature },
      'ts2339:   missing prop'
    )
    expect(second).toEqual({ tripped: true, repeatCount: 2, signature: 'ts2339: missing prop' })

    const different = evaluateTriadCircuitBreaker(
      { repeatCount: second.repeatCount, lastSignature: second.signature },
      'ENOENT: missing file'
    )
    expect(different).toEqual({
      tripped: false,
      repeatCount: 1,
      signature: 'enoent: missing file'
    })

    const cleared = evaluateTriadCircuitBreaker(
      { repeatCount: 2, lastSignature: 'ts2339: missing prop' },
      '   '
    )
    expect(cleared).toEqual({ tripped: false, repeatCount: 0, signature: '' })
  })
})

describe('TRIAD_GROUP_IPC_CHANNELS', () => {
  it('validates only frozen group channels', () => {
    expect(TRIAD_GROUP_IPC_HANDLE_CHANNELS).toHaveLength(7)
    for (const channel of Object.values(TRIAD_GROUP_IPC_CHANNELS)) {
      expect(isTriadGroupIpcChannel(channel)).toBe(true)
    }
    expect(isTriadGroupIpcChannel('triad:unknown')).toBe(false)
  })
})
