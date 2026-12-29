import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { errorMessage } from '../../shared/errors/error-message'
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

const DEFAULT_PYTHON = 'D:/python3.12.6/python.exe'
const DEFAULT_SCRIPTS_DIR = 'D:/Tools/plan-execute/scripts'
const GUARD_FILE = '.claude/results/active-plan-guard.yaml'

const defaultRunner: TriadExecFileRunner = (file, args, options) =>
  new Promise((resolve, reject) => {
    execFile(
      file,
      [...args],
      { cwd: options.cwd, windowsHide: true, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => (error ? reject(error) : resolve({ stdout, stderr }))
    )
  })

function parseGuardActive(raw: string): boolean {
  const text = raw.replace(/\r\n?/g, '\n')
  const block = /^guard:\s*(?:#[^\n]*)?\n((?:[ \t]+[^\n]*(?:\n|$))*)/m.exec(text)
  const body = block?.[1] ?? ''
  const childIndent = /^([ \t]+)\S/m.exec(body)?.[1] ?? ''
  const pattern = new RegExp(`^${childIndent}active\\s*:\\s*(true|false)\\s*(?:#[^\\n]*)?$`, 'gm')
  const values = [...body.matchAll(pattern)].map((match) => match[1] ?? '')
  if (childIndent.length === 0 || values.length !== 1) {
    throw new Error('Invalid active plan guard.')
  }
  return values[0] === 'true'
}

function isNotFound(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}

const defaultHasActiveGuard = async (context: TriadActiveGuardContext): Promise<boolean> => {
  const root = context.worktreePath?.trim() || context.projectRoot?.trim()
  if (!root) {
    return false
  }
  try {
    return parseGuardActive(await readFile(join(root, GUARD_FILE), 'utf8'))
  } catch (error) {
    if (!isNotFound(error)) {
      throw error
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

function token(value: string, label: string): TriadGuardResult<string> {
  const trimmed = value.trim()
  if (/[\0\r\n]/.test(value) || !trimmed || trimmed.startsWith('-')) {
    return triadFail('invalid_cli_argument', `${label} is not a safe CLI argument.`)
  }
  return { ok: true, value: trimmed }
}

function tokens(values: readonly string[], label: string): TriadGuardResult<string[]> {
  const out: string[] = []
  for (const value of values) {
    const checked = token(value, label)
    if (!checked.ok) {
      return checked
    }
    out.push(checked.value)
  }
  return { ok: true, value: out }
}

export function createTriadToolsCliAdapter(deps: TriadToolsCliAdapterDeps = {}) {
  const runner = deps.execFileRunner ?? defaultRunner
  const hasActiveGuard = deps.hasActiveGuard ?? defaultHasActiveGuard
  const python = deps.pythonPath ?? DEFAULT_PYTHON
  const scriptsDir = (deps.scriptsDir ?? DEFAULT_SCRIPTS_DIR).replace(/[\\/]+$/, '')
  const defaultRoot = (): string | undefined => deps.projectRoot?.trim() || undefined
  const resolveRoot = (projectRoot?: string): RootResult => {
    const raw = projectRoot ?? defaultRoot()
    return raw === undefined ? { ok: true, value: undefined } : token(raw, 'projectRoot')
  }
  const rootArgs = (root?: string): string[] => (root ? ['--project-root', root] : [])
  const runScript = (script: string, args: readonly string[], cwd?: string): Promise<CliResult> =>
    runner(python, [`${scriptsDir}/${script}`, ...args], cwd ? { cwd } : {}).then(
      (output) => ({ ok: true as const, value: { stdout: output.stdout, stderr: output.stderr } }),
      (error: unknown) => triadFail('tools_cli_failed', errorMessage(error))
    )

  const validatePlan = async (planFile: string, projectRoot?: string): Promise<CliResult> => {
    const checked = token(planFile, 'planFile')
    if (!checked.ok) {
      return checked
    }
    const root = resolveRoot(projectRoot)
    if (!root.ok) {
      return root
    }
    return runScript('plan-validate.py', [checked.value, ...rootArgs(root.value)], root.value)
  }

  const summarizePlan = async (file: string, audit?: string, root?: string): Promise<CliResult> => {
    const result = token(file, 'resultFile')
    if (!result.ok) {
      return result
    }
    const args = [result.value]
    if (audit !== undefined) {
      const checkedAudit = token(audit, 'auditFile')
      if (!checkedAudit.ok) {
        return checkedAudit
      }
      args.push('--audit', checkedAudit.value)
    }
    const target = resolveRoot(root)
    if (!target.ok) {
      return target
    }
    return runScript('plan-summary.py', [...args, ...rootArgs(target.value)], target.value)
  }

  const runPlanCommand = async (input: TriadPlanRunCommand): Promise<CliResult> => {
    if (input.command === 'start') {
      const plan = token(input.planFile, 'planFile')
      if (!plan.ok) {
        return plan
      }
      const selected = input.worktreePath?.trim() ? input.worktreePath : input.projectRoot
      const root = resolveRoot(selected)
      if (!root.ok) {
        return root
      }
      try {
        const context = { projectRoot: root.value, worktreePath: root.value }
        if (await hasActiveGuard(context)) {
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
      if (input.taskIds.length === 0) {
        return triadFail('invalid_cli_argument', 'At least one task id is required.')
      }
      const checked = tokens(input.taskIds, 'taskId')
      if (!checked.ok) {
        return checked
      }
      args.push('task', ...checked.value)
    } else if (input.command === 'verify') {
      const checked = token(input.taskId, 'taskId')
      if (!checked.ok) {
        return checked
      }
      args.push('verify', checked.value)
    } else if (input.command === 'finish') {
      const checked = token(input.resultFile, 'resultFile')
      if (!checked.ok) {
        return checked
      }
      args.push('finish', '--result', checked.value)
    } else {
      args.push('status')
    }
    return runScript('plan_run.py', args, root.value)
  }

  return { validatePlan, runPlanCommand, summarizePlan }
}
