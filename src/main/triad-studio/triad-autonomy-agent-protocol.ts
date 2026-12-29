import type * as contract from '../../shared/triad-studio/triad-autonomy-contract'
import { isRecord } from '../../shared/triad-studio/triad-guards'
import type * as rp from './triad-autonomy-role-policy'

export const TRIAD_AUTONOMY_JSON_OPEN = '<triad_autonomy_json>'
export const TRIAD_AUTONOMY_JSON_CLOSE = '</triad_autonomy_json>'
export const TRIAD_AUTONOMY_TURN_TIMEOUT_MS: Readonly<Record<rp.TriadAutonomyRole, number>> = {
  planner: 300_000,
  'red-team': 300_000,
  verifier: 300_000,
  executor: 900_000
}

const PROPOSAL_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/
const UNSAFE_PATH_RE =
  /[\0\r\n]|^(?:[\\/]|[a-zA-Z]:)|(?:^|[\\/])\.\.(?:$|[\\/])|(?:^|[\\/])\.env(?:\.|$)|\.(?:pem|key|p12|pfx)$|(?:^|[\\/])agents\.md$/i
const ROLE_SCHEMAS: Readonly<Record<rp.TriadAutonomyRole, string>> = {
  planner:
    '{"evidence":["factual finding"],"proposals":[{"id":"slug-1","goal":"change","allowedPaths":["src/a.ts"],"estimatedFiles":1,"valueScore":80}]}',
  'red-team': '{"critiques":[{"severity":"P0|P1|P2","summary":"defect","evidence":"file:line"}]}',
  executor: '{"ok":true,"diffStat":"1 file changed, 5 insertions(+)"}',
  verifier: '{"ok":true,"error":""}'
}

const invalid = (reason: string): rp.TriadAgentReply => ({
  error: `autonomy_invalid_agent_reply: ${reason}`
})

export function inferTriadAutonomyRole(
  req: Pick<rp.TriadAgentRequest, 'prompt' | 'launchEnvelope'>
): rp.TriadAutonomyRole {
  if (req.launchEnvelope.chatOptions?.interactionMode !== 'plan') {
    return 'executor'
  }
  if (req.prompt.startsWith('[red-team]')) {
    return 'red-team'
  }
  return req.prompt.startsWith('You are an independent verifier.') ? 'verifier' : 'planner'
}

export function buildTriadAutonomyStructuredPrompt(
  role: rp.TriadAutonomyRole,
  rawPrompt: string
): string {
  const wrap = `${TRIAD_AUTONOMY_JSON_OPEN}...${TRIAD_AUTONOMY_JSON_CLOSE}`
  return [
    rawPrompt.trim(),
    `Return ONLY valid JSON matching this schema inside ${wrap}:`,
    `${TRIAD_AUTONOMY_JSON_OPEN}\n${ROLE_SCHEMAS[role]}\n${TRIAD_AUTONOMY_JSON_CLOSE}`
  ].join('\n\n')
}

function extractJsonPayload(rawText: string): string | null {
  const openIdx = rawText.lastIndexOf(TRIAD_AUTONOMY_JSON_OPEN)
  if (openIdx !== -1) {
    const start = openIdx + TRIAD_AUTONOMY_JSON_OPEN.length
    const closeIdx = rawText.indexOf(TRIAD_AUTONOMY_JSON_CLOSE, start)
    if (closeIdx > start) {
      return rawText.slice(start, closeIdx).trim()
    }
  }
  const fenced = [...rawText.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)]
  const lastFence = fenced.at(-1)?.[1]?.trim()
  if (lastFence) {
    return lastFence
  }
  const trimmed = rawText.trim()
  return trimmed.startsWith('{') && trimmed.endsWith('}') ? trimmed : null
}

function parseStrings(raw: unknown, allowEmpty: boolean): string[] | null {
  if (!Array.isArray(raw)) {
    return null
  }
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string' || !item.trim()) {
      return null
    }
    out.push(item.trim())
  }
  return !allowEmpty && out.length === 0 ? null : out
}

function parseProposals(raw: unknown): rp.TriadAutonomyProposal[] | null {
  if (!Array.isArray(raw)) {
    return null
  }
  const out: rp.TriadAutonomyProposal[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (!isRecord(item)) {
      return null
    }
    const id = typeof item.id === 'string' ? item.id.trim() : ''
    const goal = typeof item.goal === 'string' ? item.goal.trim() : ''
    const allowedPaths = parseStrings(item.allowedPaths, false)
    const files = item.estimatedFiles
    const score = item.valueScore
    const okPaths = allowedPaths !== null && allowedPaths.every((p) => !UNSAFE_PATH_RE.test(p))
    const okFiles = typeof files === 'number' && Number.isInteger(files) && files >= 1
    const okScore =
      typeof score === 'number' && Number.isFinite(score) && score >= 0 && score <= 100
    if (
      !PROPOSAL_ID_RE.test(id) ||
      seen.has(id.toLowerCase()) ||
      !goal ||
      !okPaths ||
      !okFiles ||
      !okScore
    ) {
      return null
    }
    seen.add(id.toLowerCase())
    out.push({ id, goal, allowedPaths, estimatedFiles: files, valueScore: score })
  }
  return out
}

function parseCritiques(raw: unknown): contract.TriadAutonomyCritiqueItem[] | null {
  if (!Array.isArray(raw)) {
    return null
  }
  const out: contract.TriadAutonomyCritiqueItem[] = []
  for (const item of raw) {
    if (!isRecord(item)) {
      return null
    }
    const sev = item.severity
    const severity: contract.TriadAutonomyCritiqueItem['severity'] | null =
      sev === 'P0' || sev === 'P1' || sev === 'P2' ? sev : null
    const summary = typeof item.summary === 'string' ? item.summary.trim() : ''
    const evidence = item.evidence === undefined ? '' : item.evidence
    if (severity === null || !summary || typeof evidence !== 'string') {
      return null
    }
    out.push({ severity, summary, evidence: evidence.trim() })
  }
  return out
}

export function parseTriadAutonomyAgentReply(
  role: rp.TriadAutonomyRole,
  rawText: string,
  options?: { fallbackDiffStat?: string }
): rp.TriadAgentReply {
  const payload = extractJsonPayload(rawText)
  if (payload === null) {
    return invalid('missing JSON reply block.')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(payload)
  } catch {
    return invalid('malformed JSON payload.')
  }
  if (!isRecord(parsed)) {
    return invalid('JSON reply must be an object.')
  }
  if (role === 'planner') {
    const proposals = parseProposals(parsed.proposals)
    const evidence = parsed.evidence === undefined ? [] : parseStrings(parsed.evidence, true)
    return proposals && evidence
      ? { evidence, proposals }
      : invalid('planner reply requires valid proposals and optional evidence array.')
  }
  if (role === 'red-team') {
    const critiques = parseCritiques(parsed.critiques)
    return critiques ? { critiques } : invalid('red-team reply requires valid critiques array.')
  }
  if (typeof parsed.ok !== 'boolean') {
    return invalid(`${role} reply requires boolean ok.`)
  }
  const err =
    typeof parsed.error === 'string' && parsed.error.trim() ? parsed.error.trim() : undefined
  if (role === 'verifier') {
    return err ? { ok: parsed.ok, error: err } : { ok: parsed.ok }
  }
  const diffStat =
    (typeof parsed.diffStat === 'string' ? parsed.diffStat.trim() : '') ||
    options?.fallbackDiffStat?.trim() ||
    undefined
  return { ok: parsed.ok, ...(diffStat ? { diffStat } : {}), ...(err ? { error: err } : {}) }
}
