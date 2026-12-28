export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function triadFail(
  code: string,
  message: string
): { ok: false; code: string; message: string } {
  return { ok: false, code, message }
}
