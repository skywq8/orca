import { spawn } from 'node:child_process'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const scriptDir = import.meta.dirname
const repoRoot = resolve(scriptDir, '..', '..')
const preloadUrl = pathToFileURL(resolve(scriptDir, 'limit-node-parallelism.mjs')).href
const checkChangedPath = resolve(
  repoRoot,
  'config/scripts/preflight/changed-checks/check-changed.mjs'
)

const importFlag = `--import=${preloadUrl}`
const existingNodeOptions = process.env.NODE_OPTIONS?.trim() ?? ''
const nodeOptions = existingNodeOptions.includes(importFlag)
  ? existingNodeOptions
  : existingNodeOptions.length > 0
    ? `${existingNodeOptions} ${importFlag}`
    : importFlag

const child = spawn(process.execPath, [checkChangedPath, ...process.argv.slice(2)], {
  cwd: repoRoot,
  stdio: 'inherit',
  env: {
    ...process.env,
    NODE_OPTIONS: nodeOptions
  }
})

child.on('error', (error) => {
  console.error(error)
  process.exit(1)
})

child.on('exit', (code, signal) => {
  if (signal !== null || code === null) {
    process.exit(1)
  }
  process.exit(code)
})
