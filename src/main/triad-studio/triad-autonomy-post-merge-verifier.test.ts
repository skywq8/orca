import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createTriadPostMergeVerifier,
  resolveTriadPostMergeCommands,
  TRIAD_VERIFY_CONFIG_PATH,
  type TriadPostMergeVerifierDeps
} from './triad-autonomy-post-merge-verifier'

type VerifierRunProcess = NonNullable<TriadPostMergeVerifierDeps['runProcess']>
type ProcessSpec = Parameters<VerifierRunProcess>[0]
type ProcessResult = Awaited<ReturnType<VerifierRunProcess>>

const dirs: string[] = []

async function makeTempRepo(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'triad-verify-'))
  dirs.push(dir)
  return dir
}

function okResult(stdout = 'ok'): ProcessResult {
  return { code: 0, signal: null, stdout, stderr: '', timedOut: false }
}

afterEach(async () => {
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) {
      await rm(dir, { recursive: true, force: true })
    }
  }
})

describe('triad autonomy post-merge verifier', () => {
  it('executes allowed .triad/verify.json commands sequentially and reports non-zero exit or timeout', async () => {
    const repo = await makeTempRepo()
    await mkdir(join(repo, '.triad'), { recursive: true })
    await writeFile(
      join(repo, TRIAD_VERIFY_CONFIG_PATH),
      JSON.stringify({
        commands: [
          { program: 'pnpm', args: ['run', 'typecheck'], timeoutMs: 30_000 },
          { program: 'pytest', args: ['-q'], timeoutMs: 45_000 }
        ]
      }),
      'utf8'
    )

    const ran: ProcessSpec[] = []
    const verifier = createTriadPostMergeVerifier({
      runProcess: async (spec) => {
        ran.push(spec)
        return okResult()
      }
    })
    expect(await verifier(repo, 'triad/integration-1', [])).toEqual({ ok: true })
    const expectedDetached = process.platform !== 'win32'
    expect(
      ran.map((s) => [s.program, s.args, s.cwd, s.timeoutMs, s.terminationBarrier, s.detached])
    ).toEqual([
      ['pnpm', ['run', 'typecheck'], repo, 30_000, true, expectedDetached],
      ['pytest', ['-q'], repo, 45_000, true, expectedDetached]
    ])

    const failVerifier = createTriadPostMergeVerifier({
      runProcess: async () => ({
        code: 1,
        signal: null,
        stdout: '',
        stderr: 'TS2322 type mismatch',
        timedOut: false
      })
    })
    const failed = await failVerifier(repo, 'triad/integration-1', [])
    expect(failed.ok).toBe(false)
    expect(failed.detail).toContain('TS2322 type mismatch')

    const timeoutVerifier = createTriadPostMergeVerifier({
      runProcess: async () => ({
        code: null,
        signal: 'SIGKILL',
        stdout: '',
        stderr: '',
        timedOut: true
      })
    })
    const timed = await timeoutVerifier(repo, 'triad/integration-1', [])
    expect(timed.ok).toBe(false)
    expect(timed.detail).toContain('timed out')
  })

  it('rejects disallowed shells, inline eval flags, and broken .triad/verify.json fail-closed', async () => {
    const repo = await makeTempRepo()
    await mkdir(join(repo, '.triad'), { recursive: true })
    await writeFile(
      join(repo, 'package.json'),
      JSON.stringify({ scripts: { build: 'vite build' } }),
      'utf8'
    )

    for (const badConfig of [
      '{not-json',
      JSON.stringify({ commands: [{ program: 'bash', args: ['-lc', 'echo hi'] }] }),
      JSON.stringify({ commands: [{ program: 'powershell', args: ['-Command', 'ls'] }] }),
      JSON.stringify({ commands: [{ program: 'npx', args: ['--yes', 'node', '-e', '1'] }] }),
      JSON.stringify({ commands: [{ program: 'pnpm', args: ['exec', 'node', '-e', '1'] }] }),
      JSON.stringify({ commands: [{ program: 'pnpm', args: ['dlx', 'evil-pkg'] }] }),
      JSON.stringify({ commands: [{ program: 'npm', args: ['exec', '--', 'node', '-e', '1'] }] }),
      JSON.stringify({ commands: [{ program: 'node', args: ['-e', 'process.exit(0)'] }] }),
      JSON.stringify({ commands: [{ program: 'node', args: ['-pe', 'process.exit(0)'] }] }),
      JSON.stringify({
        commands: [{ program: 'node', args: ['-r', './evil.js', 'scripts/a.mjs'] }]
      }),
      JSON.stringify({ commands: [{ program: 'node', args: ['../escape.mjs'] }] }),
      JSON.stringify({ commands: [{ program: 'python', args: ['-c', 'print(1)'] }] }),
      JSON.stringify({ commands: [{ program: 'python', args: ['-cprint(1)'] }] }),
      JSON.stringify({ commands: [{ program: 'python', args: ['-m', 'runpy', '/tmp/evil.py'] }] }),
      JSON.stringify({ commands: [{ program: 'python', args: ['-m', 'runpy', 'scripts/a.py'] }] }),
      JSON.stringify({ commands: [{ program: 'pytest', args: ['/tmp/evil.py'] }] }),
      JSON.stringify({ commands: [{ program: 'pytest', args: ['-c/etc/evil.ini'] }] }),
      JSON.stringify({ commands: [{ program: 'pytest', args: ['-c../evil.ini'] }] }),
      JSON.stringify({ commands: [{ program: 'pytest', args: ['-cC:/evil.ini'] }] }),
      JSON.stringify({ commands: [{ program: 'mvn', args: ['test', '-f../pom.xml'] }] }),
      JSON.stringify({ commands: [{ program: 'cargo', args: ['run'] }] }),
      JSON.stringify({
        commands: [{ program: 'cargo', args: ['test', '--manifest-path', '../../x/Cargo.toml'] }]
      }),
      JSON.stringify({
        commands: [{ program: 'pnpm', args: ['run', 'test', '--', '--config=../../evil.ts'] }]
      }),
      JSON.stringify({
        commands: [{ program: 'node', args: ['scripts/check.mjs', '--config=C:/outside.json'] }]
      }),
      JSON.stringify({ commands: [{ program: 'pnpm', args: ['run\nwhoami'] }] })
    ]) {
      await writeFile(join(repo, TRIAD_VERIFY_CONFIG_PATH), badConfig, 'utf8')
      const resolved = await resolveTriadPostMergeCommands(repo)
      expect(resolved.ok).toBe(false)
    }

    await writeFile(
      join(repo, TRIAD_VERIFY_CONFIG_PATH),
      JSON.stringify({
        commands: [
          { program: 'node', args: ['scripts/check.mjs', '--strict'] },
          { program: 'python', args: ['-m', 'pytest', '-q'] },
          { program: 'cargo', args: ['test'] },
          { program: 'go', args: ['test', './...'] },
          { program: 'pnpm', args: ['run', 'test', '--', 'src/a.test.ts', '--maxWorkers=2'] }
        ]
      }),
      'utf8'
    )
    const allowed = await resolveTriadPostMergeCommands(repo)
    expect(allowed.ok).toBe(true)
    if (allowed.ok) {
      expect(allowed.commands).toHaveLength(5)
    }
  })

  it('auto-detects package.json typecheck/build scripts by lockfile and fails closed on empty repo', async () => {
    const pnpmRepo = await makeTempRepo()
    await writeFile(join(pnpmRepo, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n', 'utf8')
    await writeFile(
      join(pnpmRepo, 'package.json'),
      JSON.stringify({ scripts: { 'tc:node': 'bun check', build: 'vite build' } }),
      'utf8'
    )
    expect(await resolveTriadPostMergeCommands(pnpmRepo)).toEqual({
      ok: true,
      source: 'package-json',
      commands: [
        {
          program: 'pnpm',
          args: ['--config.verify-deps-before-run=false', 'run', 'tc:node'],
          timeoutMs: 180_000
        },
        {
          program: 'pnpm',
          args: ['--config.verify-deps-before-run=false', 'run', 'build'],
          timeoutMs: 180_000
        }
      ]
    })

    const npmRepo = await makeTempRepo()
    await writeFile(
      join(npmRepo, 'package.json'),
      JSON.stringify({ scripts: { typecheck: 'tsc --noEmit' } }),
      'utf8'
    )
    expect(await resolveTriadPostMergeCommands(npmRepo)).toEqual({
      ok: true,
      source: 'package-json',
      commands: [{ program: 'npm', args: ['run', 'typecheck'], timeoutMs: 180_000 }]
    })

    const emptyRepo = await makeTempRepo()
    const emptyResolved = await resolveTriadPostMergeCommands(emptyRepo)
    expect(emptyResolved.ok).toBe(false)
    if (!emptyResolved.ok) {
      expect(emptyResolved.detail).toContain('post_merge_verifier_unconfigured')
    }
  })
})
