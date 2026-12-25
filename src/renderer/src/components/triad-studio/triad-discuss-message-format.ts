import { createNonSecureContextUuid } from '../../../../shared/identifiers/non-secure-context-uuid'

export function buildTriadThreadId(
  title: string,
  nowMs = Date.now(),
  entropy = createNonSecureContextUuid()
): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
    .replace(/-+$/g, '')
  const suffix = Math.max(0, Math.trunc(nowMs)).toString(36)
  const token = entropy
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .slice(0, 6)
  const base = `thread-${slug.length > 0 ? slug : 'topic'}-${suffix}`
  return token.length > 0 ? `${base}-${token}` : base
}

export function formatTriadFlowGoalFromMessage(content: string, maxChars = 4000): string {
  const normalized = content.replace(/\r\n?/g, '\n').trim()
  if (normalized.length === 0) {
    return ''
  }
  const limit = Math.max(0, Math.floor(maxChars))
  if (limit === 0) {
    return ''
  }
  const chars = Array.from(normalized)
  return chars.length > limit ? chars.slice(0, limit).join('') : normalized
}

export function copySafeText(text: string): string {
  return text.replace(/\r\n?/g, '\n').replaceAll('\u0000', '')
}
