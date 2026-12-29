import {
  resolveTriadNodeLaunchEnvelope,
  type TriadNodeLaunchEnvelope
} from './triad-launch-options'

export * from './triad-autonomy-routing'

export const TRIAD_AUTONOMY_ROLES = ['planner', 'red-team', 'verifier', 'executor'] as const
export type TriadAutonomyRole = (typeof TRIAD_AUTONOMY_ROLES)[number]

const SANDBOX = {
  plan: { mode: 'read-only-plan', permissionMode: 'ask', interactionMode: 'plan' },
  exec: { mode: 'workspace-write', permissionMode: 'accept-edits', interactionMode: 'default' }
} as const

export const resolveTriadRoleSandbox = (role: TriadAutonomyRole) => ({
  role,
  ...(role === 'executor' ? SANDBOX.exec : SANDBOX.plan)
})

export function roleEnvelope(role: TriadAutonomyRole, agent: string): TriadNodeLaunchEnvelope {
  const { permissionMode, interactionMode } = resolveTriadRoleSandbox(role)
  return resolveTriadNodeLaunchEnvelope(agent, { agent, permissionMode, interactionMode })
}

export function buildDecoupledVerifierPrompt(
  summary: string,
  diff: string,
  path: string,
  status: string
): string {
  return [
    'You are an independent verifier. Judge only from the evidence below.',
    `Contract summary:\n${summary.trim()}`,
    `Diff stat:\n${diff.trim()}`,
    `Verify report:\npath: ${path.trim()}\nstatus: ${status.trim()}`
  ].join('\n\n')
}

export type TriadPitfallCandidate = {
  readonly fingerprint: string
  readonly summary: string
  readonly evidence: string
}
const MAX_PITFALL_CANDIDATES = 3
const oneLine = (value: string): string => value.replace(/\s+/g, ' ').trim()

export function buildPitfallCandidateProposal(rawItems: readonly TriadPitfallCandidate[]) {
  const seen = new Set<string>()
  const kept: TriadPitfallCandidate[] = []
  for (const raw of rawItems) {
    const summary = oneLine(raw.summary)
    const evidence = oneLine(raw.evidence)
    const fingerprint = oneLine(raw.fingerprint) || summary.toLowerCase() || evidence.toLowerCase()
    const key = fingerprint.toLowerCase()
    if ((summary || evidence) && !seen.has(key)) {
      seen.add(key)
      kept.push({ fingerprint, summary: summary || fingerprint, evidence })
    }
  }
  const candidates = kept.slice(0, MAX_PITFALL_CANDIDATES)
  const lines = candidates.map(
    (p) => `- [pitfall-candidate] ${p.summary} | ${p.evidence || p.fingerprint}`
  )
  return { candidates, lines, modifiesAgentsMd: false }
}

export type TriadReworkContinuationMode = 'focused'
export const selectReworkContinuationMode = (): TriadReworkContinuationMode => 'focused'
