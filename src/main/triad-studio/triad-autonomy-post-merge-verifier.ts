import { access, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { errorMessage } from '../../shared/errors/error-message'
import { isFileMissing } from '../../shared/errors/errno-code'
import { isRecord } from '../../shared/triad-studio/triad-guards'
import type { TriadAutonomyProposal } from './triad-autonomy-role-policy'

export const TRIAD_VERIFY_CONFIG_PATH = '.triad/verify.json'
export type TriadPostMergeCommandSpec = {
  readonly program: string
  readonly args: readonly string[]
  readonly timeoutMs: number
}
export type TriadPostMergeResolution =
  | {
      readonly ok: true
      readonly source: 'config' | 'package-json'
      readonly commands: readonly TriadPostMergeCommandSpec[]
    }
  | { readonly ok: false; readonly detail: string }
export type TriadPostMergeVerifierDeps = {
  readonly runProcess?: typeof runProcess
  readonly readFile?: (p: string) => Promise<string>
  readonly fileExists?: (p: string) => Promise<boolean>
}
const DEFAULT_TIMEOUT = 180_000
const UNCONFIGURED = `post_merge_verifier_unconfigured: add ${TRIAD_VERIFY_CONFIG_PATH} or package.json typecheck/build scripts.`
const PM_TOOLS = new Set(['pnpm', 'npm', 'yarn', 'bun'])
const SUB_RE =
  /^(?:cargo:(?:check|test|clippy|build)|go:(?:test|vet|build)|dotnet:(?:test|build)|mvn:(?:test|verify|compile)|gradle:(?:test|check|build))$/
const LOCKS = ['pnpm-lock.yaml:pnpm', 'yarn.lock:yarn', 'bun.lock:bun', 'bun.lockb:bun']
const SAFE_SCRIPT = /^[a-zA-Z0-9][a-zA-Z0-9:._-]{0,63}$/
const PY_MODS = new Set('pytest unittest mypy ruff flake8 compileall py_compile'.split(' '))
const SAFE_EXTRA = /^[a-zA-Z0-9._:=/-]{1,128}$/
const UNSAFE_ARG_PATH =
  /(?:^|=|^-[a-zA-Z]+)(?:[\\/]|[a-zA-Z]:|\.\.(?:$|[\\/]))|(?:^|[\\/=])\.\.(?:$|[\\/])/
const isRel = (p: string | undefined, ext: RegExp) =>
  Boolean(p && !p.startsWith('-') && ext.test(p))
const fail = (detail: string): TriadPostMergeResolution => ({ ok: false, detail })

function validateShape(key: string, args: readonly string[]): string | null {
  if (PM_TOOLS.has(key)) {
    const i = key === 'pnpm' && args[0] === '--config.verify-deps-before-run=false' ? 1 : 0
    const r = args.slice(i + 2)
    if (args[i] !== 'run' || !SAFE_SCRIPT.test(args[i + 1] ?? '')) {
      return `${key} only allows 'run <script>'.`
    }
    return !r.length || (r[0] === '--' && r.slice(1).every((a) => SAFE_EXTRA.test(a)))
      ? null
      : `${key} invalid extra args.`
  }
  if (key === 'node') {
    return isRel(args[0], /\.(?:mjs|cjs|js)$/i) ? null : 'node requires a relative JS script.'
  }
  if (key === 'python' || key === 'python3') {
    const mod = args[0] === '-m' && PY_MODS.has((args[1] ?? '').toLowerCase())
    return mod || isRel(args[0], /\.py$/i) ? null : `${key} invalid args.`
  }
  return key === 'pytest' || SUB_RE.test(`${key}:${args[0] ?? ''}`) ? null : `Disallowed: ${key}.`
}

function validateCmd(raw: unknown, i: number): TriadPostMergeCommandSpec | string {
  if (!isRecord(raw) || typeof raw.program !== 'string' || !Array.isArray(raw.args)) {
    return `verify.json command[${i}] requires program and args.`
  }
  const program = raw.program.trim()
  if (!program || /[\\/\s\0\r\n]/.test(program)) {
    return `Disallowed verifier program: ${program || '(empty)'}.`
  }
  const args = raw.args.filter(
    (a): a is string =>
      typeof a === 'string' && a.length <= 512 && !/[\0\r\n]/.test(a) && !UNSAFE_ARG_PATH.test(a)
  )
  const err =
    args.length === raw.args.length
      ? validateShape(program.toLowerCase(), args)
      : `Invalid arg in ${program}.`
  const t = raw.timeoutMs
  if (err !== null) {
    return err
  }
  if (t !== undefined && (typeof t !== 'number' || !Number.isFinite(t))) {
    return `Invalid timeoutMs for ${program}.`
  }
  return {
    program,
    args,
    timeoutMs: Math.min(600_000, Math.max(5_000, Math.trunc(t ?? DEFAULT_TIMEOUT)))
  }
}

function parseConfig(raw: string): TriadPostMergeResolution {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (e) {
    return fail(`Invalid ${TRIAD_VERIFY_CONFIG_PATH}: ${errorMessage(e)}`)
  }
  const list = isRecord(parsed) && Array.isArray(parsed.commands) ? parsed.commands : null
  if (!list?.length || list.length > 8) {
    return fail(`${TRIAD_VERIFY_CONFIG_PATH} requires 1..8 commands.`)
  }
  const checked = list.map((item, i) => validateCmd(item, i))
  const bad = checked.find((c): c is string => typeof c === 'string')
  return bad !== undefined
    ? fail(bad)
    : {
        ok: true,
        source: 'config',
        commands: checked.filter((c): c is TriadPostMergeCommandSpec => typeof c !== 'string')
      }
}

async function detectPackageJson(
  dir: string,
  read: (p: string) => Promise<string>,
  exists: (p: string) => Promise<boolean>
): Promise<TriadPostMergeResolution> {
  let parsed: unknown
  try {
    parsed = JSON.parse(await read(join(dir, 'package.json')))
  } catch {
    return fail(UNCONFIGURED)
  }
  const scripts = isRecord(parsed) && isRecord(parsed.scripts) ? parsed.scripts : null
  const has = (k: string) => Boolean(scripts && typeof scripts[k] === 'string' && scripts[k].trim())
  const tc = has('typecheck') ? ['typecheck'] : ['tc:node', 'tc:web'].filter(has)
  const bld = ['build', 'build:electron-vite'].find(has)
  const picked = bld ? [...tc, bld] : tc
  if (!picked.length) {
    return fail(UNCONFIGURED)
  }
  let pm = 'npm'
  for (const [lock, name] of LOCKS.map((x) => x.split(':'))) {
    if (lock && name && (await exists(join(dir, lock)))) {
      pm = name
      break
    }
  }
  const pre = pm === 'pnpm' ? ['--config.verify-deps-before-run=false', 'run'] : ['run']
  return {
    ok: true,
    source: 'package-json',
    commands: picked.map((s) => ({ program: pm, args: [...pre, s], timeoutMs: DEFAULT_TIMEOUT }))
  }
}

export async function resolveTriadPostMergeCommands(
  targetPath: string,
  deps: Pick<TriadPostMergeVerifierDeps, 'readFile' | 'fileExists'> = {}
): Promise<TriadPostMergeResolution> {
  const read = deps.readFile ?? ((p: string) => readFile(p, 'utf8'))
  const exists =
    deps.fileExists ??
    ((p: string) =>
      access(p).then(
        () => true,
        () => false
      ))
  try {
    return parseConfig(await read(join(targetPath, TRIAD_VERIFY_CONFIG_PATH)))
  } catch (e) {
    if (!isFileMissing(e)) {
      return fail(`Failed to read ${TRIAD_VERIFY_CONFIG_PATH}: ${errorMessage(e)}`)
    }
  }
  return detectPackageJson(targetPath, read, exists)
}

export function createTriadPostMergeVerifier(deps: TriadPostMergeVerifierDeps = {}) {
  const exec = deps.runProcess ?? runProcess
  return async (cwd: string, _b: string | null, _c: readonly TriadAutonomyProposal[]) => {
    const resolved = await resolveTriadPostMergeCommands(cwd, deps)
    if (!resolved.ok) {
      return { ok: false, detail: resolved.detail }
    }
    const base = {
      cwd,
      maxOutputBytes: 4 * 1024 * 1024,
      terminationBarrier: true,
      detached: process.platform !== 'win32'
    }
    for (const { program, args, timeoutMs } of resolved.commands) {
      const label = `${program} ${args.join(' ')}`.trim()
      try {
        const res = await exec({ ...base, program, args: [...args], timeoutMs }, 'tail')
        if (res.timedOut || res.code !== 0) {
          const tail = (res.stderr.trim() || res.stdout.trim()).slice(-400) || 'no output'
          return {
            ok: false,
            detail: `Post-merge verifier ${res.timedOut ? `timed out: ${label}` : `failed (${label}, exit ${String(res.code)})`}: ${tail}`
          }
        }
      } catch (e) {
        return { ok: false, detail: `Post-merge verifier error (${label}): ${errorMessage(e)}` }
      }
    }
    return { ok: true }
  }
}
