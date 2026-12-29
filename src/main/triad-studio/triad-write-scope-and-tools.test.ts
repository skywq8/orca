import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkDisjointWriteScopes, createHostBuildSemaphore } from './triad-write-scope-preflight'
import { createTriadToolsCliAdapter, normalizeErrorFingerprint } from './triad-tools-cli-adapter'

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let release: () => void = () => undefined
  const promise = new Promise<void>((resolve) => {
    release = () => resolve()
  })
  return { promise, resolve: release }
}

describe('triad write scope preflight', () => {
  it('detects prefix and glob overlaps between parallel groups', () => {
    const prefix = checkDisjointWriteScopes({
      groups: [
        { id: 'a', allowedPaths: ['src/renderer/a'] },
        { id: 'b', allowedPaths: ['src/renderer/a/file.ts'] }
      ]
    })
    expect(prefix.ok).toBe(false)
    expect(prefix.conflicts[0]?.kind).toBe('scope-overlap')
    expect(prefix.conflicts[0]?.groupIds).toEqual(['a', 'b'])
    const glob = checkDisjointWriteScopes({
      groups: [
        { id: 'a', allowedPaths: ['src/*/x'] },
        { id: 'b', allowedPaths: ['src/foo/x'] }
      ]
    })
    expect(glob.ok).toBe(false)
    expect(glob.conflicts.some((item) => item.kind === 'scope-overlap')).toBe(true)
    const crossWildcard = checkDisjointWriteScopes({
      groups: [
        { id: 'a', allowedPaths: ['src/a/b*.ts'] },
        { id: 'b', allowedPaths: ['src/a/*r.ts'] }
      ]
    })
    expect(crossWildcard.ok).toBe(false)
    expect(crossWildcard.conflicts[0]?.kind).toBe('scope-overlap')
    const disjoint = checkDisjointWriteScopes({
      groups: [
        { id: 'a', allowedPaths: ['src/main/a'] },
        { id: 'b', allowedPaths: ['src/renderer/b'] }
      ]
    })
    expect(disjoint.ok).toBe(true)
    expect(disjoint.conflicts).toEqual([])
  })

  it('rejects traversal segments and nested high-risk scopes', () => {
    const traversal = checkDisjointWriteScopes({
      groups: [{ id: 'a', allowedPaths: ['src/safe.ts', '../secret/.env'] }]
    })
    expect(traversal.ok).toBe(false)
    expect(traversal.conflicts).toEqual([
      {
        kind: 'shared-high-risk',
        groupIds: ['a'],
        paths: ['../secret/.env'],
        message: 'Group a scope escapes workspace root: ../secret/.env.'
      }
    ])
    const nestedShared = checkDisjointWriteScopes({
      groups: [{ id: 'a', allowedPaths: ['src/shared/triad-studio/triad-autonomy-contract.ts'] }]
    })
    expect(nestedShared.ok).toBe(false)
    expect(nestedShared.conflicts).toHaveLength(1)
    expect(nestedShared.conflicts[0]?.kind).toBe('shared-high-risk')
    expect(nestedShared.conflicts[0]?.paths).toEqual(['src/shared/**'])
    const nestedAgents = checkDisjointWriteScopes({
      groups: [{ id: 'a', allowedPaths: ['src/main/AGENTS.md'] }]
    })
    expect(nestedAgents.ok).toBe(false)
    expect(nestedAgents.conflicts).toHaveLength(1)
    expect(nestedAgents.conflicts[0]?.kind).toBe('shared-high-risk')
    expect(nestedAgents.conflicts[0]?.paths).toEqual(['AGENTS.md', '**/AGENTS.md'])
  })

  it('warns on lockfiles and blocks AGENTS.md or shared high-risk scopes', () => {
    const lock = checkDisjointWriteScopes({
      groups: [{ id: 'a', allowedPaths: ['pnpm-lock.yaml'] }]
    })
    expect(lock.ok).toBe(false)
    expect(lock.lockfileWarnings).toEqual(['Group a scope pnpm-lock.yaml includes pnpm-lock.yaml.'])
    const high = checkDisjointWriteScopes({
      groups: [
        { id: 'a', allowedPaths: ['AGENTS.md'] },
        { id: 'b', allowedPaths: ['src/shared/probe.ts'] }
      ]
    })
    expect(high.ok).toBe(false)
    expect(high.conflicts.every((item) => item.kind === 'shared-high-risk')).toBe(true)
    expect(high.conflicts.flatMap((item) => item.paths)).toContain('AGENTS.md')
    expect(high.conflicts.flatMap((item) => item.paths)).toContain('src/shared/**')
  })

  it('blocks shared worktree guard concurrency and duplicate worktree ids', () => {
    const duplicate = checkDisjointWriteScopes({
      groups: [
        { id: 'a', allowedPaths: ['src/a'], worktreeId: 'w1' },
        { id: 'b', allowedPaths: ['src/b'], worktreeId: 'w1' }
      ]
    })
    expect(duplicate.ok).toBe(false)
    expect(duplicate.sharedGuardConflict).toBe(true)
    const sharedFlag = checkDisjointWriteScopes({
      groups: [{ id: 'a', allowedPaths: ['src/a'], sharedWorktree: true }]
    })
    expect(sharedFlag.ok).toBe(false)
    expect(sharedFlag.sharedGuardConflict).toBe(true)
    const activeGuard = checkDisjointWriteScopes({
      groups: [{ id: 'a', allowedPaths: ['src/a'] }],
      sharedWorktreeGuardActive: true
    })
    expect(activeGuard.ok).toBe(false)
    expect(activeGuard.sharedGuardConflict).toBe(true)
  })

  it('serializes host build tasks strictly one at a time and releases after failure', async () => {
    const first = deferred()
    const events: string[] = []
    let active = 0
    let maxActive = 0
    const task = async (name: string, wait?: Promise<void>, fail = false): Promise<void> => {
      events.push(`start:${name}`)
      active += 1
      maxActive = Math.max(maxActive, active)
      try {
        if (wait) {
          await wait
        }
        if (fail) {
          throw new Error('boom')
        }
      } finally {
        active -= 1
      }
    }
    const semaphore = createHostBuildSemaphore()
    const p1 = semaphore.run(() => task('first', first.promise))
    const p2 = semaphore.run(() => task('second'))
    const p3 = semaphore.run(() => task('third', undefined, true))
    const p3Rejected = expect(p3).rejects.toThrow('boom')
    const p4 = semaphore.run(() => task('fourth'))
    await Promise.resolve()
    expect(maxActive).toBe(1)
    expect(events).toEqual(['start:first'])
    first.resolve()
    await p1
    await p2
    await p3Rejected
    await p4
    expect(maxActive).toBe(1)
    expect(events).toEqual(['start:first', 'start:second', 'start:third', 'start:fourth'])
  })
})

describe('triad tools CLI adapter', () => {
  it('normalizes error fingerprints deterministically', () => {
    const first = normalizeErrorFingerprint(
      new Error(
        '  Failure 550e8400-e29b-41d4-a716-446655440000 line 42 abcdef1234 src/app.ts:12:3. '
      )
    )
    const second = normalizeErrorFingerprint(
      'failure 11111111-2222-3333-4444-555555555555 line 7 deadbeef99 other/file.ts:8'
    )
    expect(first).toBe('failure <id> line <n> <hash> src/app.ts:<line>')
    expect(second).toBe('failure <id> line <n> <hash> other/file.ts:<line>')
    expect(normalizeErrorFingerprint('')).toBe('')
  })

  it('passes safe argument arrays and blocks start when a plan guard is active', async () => {
    const calls: { file: string; args: readonly string[]; cwd?: string }[] = []
    const adapter = createTriadToolsCliAdapter({
      execFileRunner: async (file, args, options) => {
        calls.push({ file, args, cwd: options.cwd })
        return { stdout: 'ok-out', stderr: 'err-out' }
      },
      hasActiveGuard: () => false,
      pythonPath: 'PY',
      scriptsDir: '/scripts',
      projectRoot: '/repo'
    })
    const start = await adapter.runPlanCommand({ command: 'start', planFile: 'plan.yaml' })
    expect(calls[0]).toEqual({
      file: 'PY',
      args: ['/scripts/plan_run.py', '--project-root', '/repo', 'start', 'plan.yaml'],
      cwd: '/repo'
    })
    expect(start).toEqual({ ok: true, value: { stdout: 'ok-out', stderr: 'err-out' } })
    await adapter.validatePlan('plan.yaml')
    expect(calls[1]?.args).toEqual([
      '/scripts/plan-validate.py',
      'plan.yaml',
      '--project-root',
      '/repo'
    ])
    await adapter.summarizePlan('result.yaml', 'audit.json')
    expect(calls[2]?.args).toEqual([
      '/scripts/plan-summary.py',
      'result.yaml',
      '--audit',
      'audit.json',
      '--project-root',
      '/repo'
    ])
    await adapter.runPlanCommand({ command: 'task', taskIds: ['t1', 't2'] })
    expect(calls[3]?.args).toEqual([
      '/scripts/plan_run.py',
      '--project-root',
      '/repo',
      'task',
      't1',
      't2'
    ])
    await adapter.runPlanCommand({ command: 'verify', taskId: 'task id; echo hacked' })
    expect(calls[4]?.args).toEqual([
      '/scripts/plan_run.py',
      '--project-root',
      '/repo',
      'verify',
      'task id; echo hacked'
    ])
    await adapter.runPlanCommand({ command: 'finish', resultFile: 'r.yaml' })
    expect(calls[5]?.args).toEqual([
      '/scripts/plan_run.py',
      '--project-root',
      '/repo',
      'finish',
      '--result',
      'r.yaml'
    ])
    await adapter.runPlanCommand({ command: 'status' })
    expect(calls[6]?.args).toEqual(['/scripts/plan_run.py', '--project-root', '/repo', 'status'])
    const beforeInvalid = calls.length
    const invalid = await adapter.runPlanCommand({ command: 'task', taskIds: ['--bad'] })
    expect(invalid).toEqual({
      ok: false,
      code: 'invalid_cli_argument',
      message: 'taskId is not a safe CLI argument.'
    })
    expect(calls.length).toBe(beforeInvalid)
    const guarded = createTriadToolsCliAdapter({
      execFileRunner: async () => ({ stdout: '', stderr: '' }),
      hasActiveGuard: () => true
    })
    const blocked = await guarded.runPlanCommand({ command: 'start', planFile: 'plan.yaml' })
    expect(blocked).toEqual({
      ok: false,
      code: 'active_plan_guard',
      message: 'An active plan guard already owns this worktree.'
    })
    const broken = createTriadToolsCliAdapter({
      hasActiveGuard: () => {
        throw new Error('fs down')
      }
    })
    const checkFailed = await broken.runPlanCommand({ command: 'start', planFile: 'plan.yaml' })
    expect(checkFailed).toEqual({
      ok: false,
      code: 'active_plan_guard_check_failed',
      message: 'fs down'
    })
    const failing = createTriadToolsCliAdapter({
      execFileRunner: async () => {
        throw new Error('spawn failed')
      }
    })
    const failed = await failing.validatePlan('plan.yaml')
    expect(failed).toEqual({ ok: false, code: 'tools_cli_failed', message: 'spawn failed' })
  })

  it('parses active-plan-guard YAML fail-closed and aligns worktree roots', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'triad-guard-'))
    try {
      const guardPath = join(dir, '.claude', 'results', 'active-plan-guard.yaml')
      await mkdir(join(dir, '.claude', 'results'), { recursive: true })
      const calls: { file: string; args: readonly string[]; cwd?: string }[] = []
      const adapter = createTriadToolsCliAdapter({
        execFileRunner: async (file, args, options) => {
          calls.push({ file, args, cwd: options.cwd })
          return { stdout: 'ok', stderr: '' }
        },
        pythonPath: 'PY',
        scriptsDir: '/scripts',
        projectRoot: dir
      })
      await writeFile(guardPath, 'guard:\n  active: false\n', 'utf8')
      const allowed = await adapter.runPlanCommand({ command: 'start', planFile: 'plan.yaml' })
      expect(allowed).toEqual({ ok: true, value: { stdout: 'ok', stderr: '' } })
      expect(calls[0]).toEqual({
        file: 'PY',
        args: ['/scripts/plan_run.py', '--project-root', dir, 'start', 'plan.yaml'],
        cwd: dir
      })
      await writeFile(guardPath, 'guard:\n  active: true\n', 'utf8')
      const blocked = await adapter.runPlanCommand({ command: 'start', planFile: 'plan.yaml' })
      expect(blocked).toEqual({
        ok: false,
        code: 'active_plan_guard',
        message: 'An active plan guard already owns this worktree.'
      })
      await writeFile(guardPath, 'guard:\n  active: maybe\n', 'utf8')
      const malformed = await adapter.runPlanCommand({ command: 'start', planFile: 'plan.yaml' })
      expect(malformed).toEqual({
        ok: false,
        code: 'active_plan_guard_check_failed',
        message: 'Invalid active plan guard.'
      })
      await writeFile(guardPath, 'guard:\n  plan_id: legacy\n', 'utf8')
      const missingActive = await adapter.runPlanCommand({
        command: 'start',
        planFile: 'plan.yaml'
      })
      expect(missingActive).toEqual({
        ok: false,
        code: 'active_plan_guard_check_failed',
        message: 'Invalid active plan guard.'
      })
      expect(calls).toHaveLength(1)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
    const contexts: { projectRoot?: string; worktreePath?: string }[] = []
    const worktreeCalls: { file: string; args: readonly string[]; cwd?: string }[] = []
    const worktreeAdapter = createTriadToolsCliAdapter({
      execFileRunner: async (file, args, options) => {
        worktreeCalls.push({ file, args, cwd: options.cwd })
        return { stdout: 'ok', stderr: '' }
      },
      hasActiveGuard: (context) => {
        contexts.push(context)
        return false
      },
      pythonPath: 'PY',
      scriptsDir: '/scripts',
      projectRoot: '/repo'
    })
    const started = await worktreeAdapter.runPlanCommand({
      command: 'start',
      planFile: 'plan.yaml',
      worktreePath: '/worktree'
    })
    expect(started).toEqual({ ok: true, value: { stdout: 'ok', stderr: '' } })
    expect(contexts).toEqual([{ projectRoot: '/worktree', worktreePath: '/worktree' }])
    expect(worktreeCalls[0]).toEqual({
      file: 'PY',
      args: ['/scripts/plan_run.py', '--project-root', '/worktree', 'start', 'plan.yaml'],
      cwd: '/worktree'
    })
  })

  it('rejects unsafe project roots before invoking scripts', async () => {
    let calls = 0
    const adapter = createTriadToolsCliAdapter({
      hasActiveGuard: () => false,
      execFileRunner: async () => {
        calls += 1
        return { stdout: '', stderr: '' }
      }
    })
    const dashed = await adapter.runPlanCommand({ command: 'status', projectRoot: '-repo' })
    expect(dashed).toEqual({
      ok: false,
      code: 'invalid_cli_argument',
      message: 'projectRoot is not a safe CLI argument.'
    })
    const newline = await adapter.validatePlan('plan.yaml', 'bad\nroot')
    expect(newline).toEqual({
      ok: false,
      code: 'invalid_cli_argument',
      message: 'projectRoot is not a safe CLI argument.'
    })
    const startBad = await adapter.runPlanCommand({
      command: 'start',
      planFile: 'plan.yaml',
      worktreePath: '/bad\npath'
    })
    expect(startBad).toEqual({
      ok: false,
      code: 'invalid_cli_argument',
      message: 'projectRoot is not a safe CLI argument.'
    })
    expect(calls).toBe(0)
  })
})
