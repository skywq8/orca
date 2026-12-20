import { syncBuiltinESMExports } from 'node:module'
import os from 'node:os'

const DEFAULT_MAX_PARALLELISM = 7

function resolveParallelismCap(raw) {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return DEFAULT_MAX_PARALLELISM
  }
  const parsed = Number(raw.trim())
  if (!Number.isInteger(parsed) || parsed <= 0) {
    return DEFAULT_MAX_PARALLELISM
  }
  return parsed
}

const cap = resolveParallelismCap(process.env.TRIAD_MAX_PARALLELISM)
const real = os.availableParallelism()
os.availableParallelism = () => Math.min(real, cap)
syncBuiltinESMExports()
