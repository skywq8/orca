import { createHash } from 'node:crypto'

const HOST_OPERATION_WINDOW_MS = 24 * 60 * 60 * 1000

/**
 * Map a Triad operation id onto Orca's native `<13-digit ms>-<32 hex>` operation id format.
 * The day-start timestamp keeps retries idempotent within the host's 24-hour admission window.
 */
export function toTriadHostOperationId(operationId: string, now = Date.now()): string {
  const timestamp = Math.floor(now / HOST_OPERATION_WINDOW_MS) * HOST_OPERATION_WINDOW_MS
  const entropy = createHash('sha256')
    .update(`triad-studio\0${operationId}`)
    .digest('hex')
    .slice(0, 32)
  return `${timestamp}-${entropy}`
}
