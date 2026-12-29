import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { errorMessage } from '../../shared/errors/error-message'
import { isFileMissing } from '../../shared/errors/errno-code'
import { triadFail } from '../../shared/triad-studio/triad-guards'
import type { TriadGuardResult } from '../../shared/triad-studio/triad-types'

export type TriadToolsCliOutput = { readonly stdout: string; readonly stderr: string }
export type TriadExecFileRunner = (
  file: string,
  args: readonly string[],
  options: { readonly cwd?: string }
) => Promise<TriadToolsCliOutput>
export type TriadActiveGuardContext = { projectRoot?: string; worktreePath?: string }

export type TriadToolsCliAdapterDeps = {
  readonly execFileRunner?: TriadExecFileRunner
  readonly hasActiveGuard?: (context: TriadActiveGuardContext) => Promise<boolean> | boolean
  readonly pythonPath?: string
  readonly scriptsDir?: string
  readonly projectRoot?: string
  readonly timeoutMs?: number | null
}

type RootArg = { readonly projectRoot?: string }
type RootResult = TriadGuardResult<string> | { ok: true; value: undefined }
export type TriadPlanRunCommand =
  | ({ command: 'start'; planFile: string; worktreePath?: string } & RootArg)
  | ({ command: 'task'; taskIds: readonly string[] } & RootArg)
  | ({ command: 'verify'; taskId: string } & RootArg)
  | ({ command: 'finish'; resultFile: string } & RootArg)
  | { command: 'status'; projectRoot?: string }

type CliResult = TriadGuardResult<TriadToolsCliOutput>

const createDefaultRunner =
  (timeoutMs: number | null): TriadExecFileRunner =>
  async (file, args, { cwd }) => {
    const res = await runProcess(
      {
        program: file,
        args: [...args],
        cwd,
        maxOutputBytes: 16 * 1024 * 1024,
        timeoutMs,
        terminationBarrier: true,
        detached: process.platform !== 'win32'
      },
      'tail'
    )
    if (res.timedOut || res.code !== 0) {
      const tail = (res.stderr.trim() || res.stdout.trim()).slice(-2000)
      const msg = res.timedOut
        ? `CLI timed out: ${file}${tail ? `: ${tail}` : ''}`
        : tail || `exit ${String(res.code)}`
      throw new Error(msg)
    }
    return { stdout: res.stdout, stderr: res.stderr }
  }

const parseGuardActive = (raw: string): boolean => {
  const m = /^guard:\s*(?:#[^\n]*)?\n((?:[ \t]+[^\n]*(?:\n|$))*)/m.exec(raw.replace(/\r\n?/g, '\n'))
  const body = m?.[1] ?? ''
  const indent = /^([ \t]+)\S/m.exec(body)?.[1] ?? ''
  const vals = [
    ...body.matchAll(new RegExp(`^${indent}active\\s*:\\s*(true|false)\\s*(?:#[^\\n]*)?$`, 'gm'))
  ].map((x) => x[1] ?? '')
  if (!indent || vals.length !== 1) {
    throw new Error('Invalid active plan guard.')
  }
  return vals[0] === 'true'
}

const defaultHasActiveGuard = async (ctx: TriadActiveGuardContext): Promise<boolean> => {
  const root = ctx.worktreePath?.trim() || ctx.projectRoot?.trim()
  if (!root) {
    return false
  }
  try {
    return parseGuardActive(
      await readFile(join(root, '.claude/results/active-plan-guard.yaml'), 'utf8')
    )
  } catch (e) {
    if (!isFileMissing(e)) {
      throw e
    }
    return false
  }
}

export function normalizeErrorFingerprint(error: unknown): string {
  return errorMessage(error)
    .trim()
    .toLowerCase()
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g, '<id>')
    .replace(/\b[0-9a-f]{8,40}\b/g, '<hash>')
    .replace(/\bline\s+\d+\b/g, 'line <n>')
    .replace(/:\d+(?::\d+)?\b/g, ':<line>')
    .replace(/\s+/g, ' ')
    .replace(/[.!?]+$/g, '')
}

const token = (value: string, label: string): TriadGuardResult<string> => {
  const t = value.trim()
  return /[\0\r\n]/.test(value) || !t || t.startsWith('-')
    ? triadFail('invalid_cli_argument', `${label} is not a safe CLI argument.`)
    : { ok: true, value: t }
}

function tokens(values: readonly string[], label: string): TriadGuardResult<string[]> {
  const out: string[] = []
  for (const v of values) {
    const c = token(v, label)
    if (!c.ok) {
      return c
    }
    out.push(c.value)
  }
  return { ok: true, value: out }
}

export function createTriadToolsCliAdapter(deps: TriadToolsCliAdapterDeps = {}) {
  const runner = deps.execFileRunner ?? createDefaultRunner(deps.timeoutMs ?? null)
  const hasActiveGuard = deps.hasActiveGuard ?? defaultHasActiveGuard
  const python = deps.pythonPath ?? 'D:/python3.12.6/python.exe'
  const scriptsDir = (deps.scriptsDir ?? 'D:/Tools/plan-execute/scripts').replace(/[\\/]+$/, '')
  const resolveRoot = (projectRoot?: string): RootResult => {
    const raw = projectRoot ?? (deps.projectRoot?.trim() || undefined)
    return raw === undefined ? { ok: true, value: undefined } : token(raw, 'projectRoot')
  }
  const rootArgs = (r?: string) => (r ? ['--project-root', r] : [])
  const runScript = (script: string, args: readonly string[], cwd?: string): Promise<CliResult> =>
    runner(python, [`${scriptsDir}/${script}`, ...args], cwd ? { cwd } : {}).then(
      ({ stdout, stderr }) => ({ ok: true as const, value: { stdout, stderr } }),
      (e: unknown) => triadFail('tools_cli_failed', errorMessage(e))
    )

  const validatePlan = async (planFile: string, projectRoot?: string): Promise<CliResult> => {
    const c = token(planFile, 'planFile')
    if (!c.ok) {
      return c
    }
    const r = resolveRoot(projectRoot)
    return r.ok ? runScript('plan-validate.py', [c.value, ...rootArgs(r.value)], r.value) : r
  }

  const summarizePlan = async (file: string, audit?: string, root?: string): Promise<CliResult> => {
    const result = token(file, 'resultFile')
    if (!result.ok) {
      return result
    }
    const args = [result.value]
    if (audit !== undefined) {
      const a = token(audit, 'auditFile')
      if (!a.ok) {
        return a
      }
      args.push('--audit', a.value)
    }
    const target = resolveRoot(root)
    return target.ok
      ? runScript('plan-summary.py', [...args, ...rootArgs(target.value)], target.value)
      : target
  }

  const runPlanCommand = async (input: TriadPlanRunCommand): Promise<CliResult> => {
    if (input.command === 'start') {
      const plan = token(input.planFile, 'planFile')
      if (!plan.ok) {
        return plan
      }
      const root = resolveRoot(input.worktreePath?.trim() || input.projectRoot)
      if (!root.ok) {
        return root
      }
      try {
        if (await hasActiveGuard({ projectRoot: root.value, worktreePath: root.value })) {
          return triadFail('active_plan_guard', 'An active plan guard already owns this worktree.')
        }
      } catch (error) {
        return triadFail('active_plan_guard_check_failed', errorMessage(error))
      }
      return runScript('plan_run.py', [...rootArgs(root.value), 'start', plan.value], root.value)
    }
    const root = resolveRoot(input.projectRoot)
    if (!root.ok) {
      return root
    }
    const args: string[] = [...rootArgs(root.value)]
    if (input.command === 'task') {
      const c = input.taskIds.length
        ? tokens(input.taskIds, 'taskId')
        : triadFail('invalid_cli_argument', 'At least one task id is required.')
      if (!c.ok) {
        return c
      }
      args.push('task', ...c.value)
    } else if (input.command === 'verify' || input.command === 'finish') {
      const v = input.command === 'verify'
      const c = token(v ? input.taskId : input.resultFile, v ? 'taskId' : 'resultFile')
      if (!c.ok) {
        return c
      }
      args.push(...(v ? ['verify', c.value] : ['finish', '--result', c.value]))
    } else {
      args.push('status')
    }
    return runScript('plan_run.py', args, root.value)
  }
  return { validatePlan, runPlanCommand, summarizePlan }
}
