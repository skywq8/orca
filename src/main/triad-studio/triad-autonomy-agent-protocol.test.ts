import { describe, expect, it } from 'vitest'
import {
  buildTriadAutonomyStructuredPrompt,
  inferTriadAutonomyRole,
  parseTriadAutonomyAgentReply,
  TRIAD_AUTONOMY_JSON_CLOSE,
  TRIAD_AUTONOMY_JSON_OPEN,
  TRIAD_AUTONOMY_TURN_TIMEOUT_MS
} from './triad-autonomy-agent-protocol'
import { roleEnvelope } from './triad-autonomy-role-policy'

describe('triad autonomy agent protocol', () => {
  it('freezes 5m planning/critique/verifier and 15m executor turn timeouts', () => {
    expect(TRIAD_AUTONOMY_TURN_TIMEOUT_MS).toEqual({
      planner: 300_000,
      'red-team': 300_000,
      verifier: 300_000,
      executor: 900_000
    })
  })

  it('infers all four roles accurately from launchEnvelope and prompt prefix', () => {
    expect(
      inferTriadAutonomyRole({
        prompt: '[evidence] tighten error handling',
        launchEnvelope: roleEnvelope('planner', 'claude')
      })
    ).toBe('planner')
    expect(
      inferTriadAutonomyRole({
        prompt: '[red-team] goal\nbrief',
        launchEnvelope: roleEnvelope('red-team', 'codex')
      })
    ).toBe('red-team')
    expect(
      inferTriadAutonomyRole({
        prompt: 'You are an independent verifier. Judge only from the evidence below.',
        launchEnvelope: roleEnvelope('verifier', 'gemini')
      })
    ).toBe('verifier')
    expect(
      inferTriadAutonomyRole({
        prompt: 'Implement helper',
        launchEnvelope: roleEnvelope('executor', 'dsh')
      })
    ).toBe('executor')
  })

  it('wraps prompts with explicit tag schema and parses tagged or fenced JSON replies', () => {
    const prompt = buildTriadAutonomyStructuredPrompt('planner', '[evidence] ship phase 15d')
    expect(prompt).toContain(TRIAD_AUTONOMY_JSON_OPEN)
    expect(prompt).toContain(TRIAD_AUTONOMY_JSON_CLOSE)

    const rawPlanner = [
      'Here is my analysis.',
      `${TRIAD_AUTONOMY_JSON_OPEN}`,
      JSON.stringify({
        evidence: ['src/main/a.ts lacks guard'],
        proposals: [
          {
            id: 'fix-guard',
            goal: 'Add guard check',
            allowedPaths: ['src/main/a.ts'],
            estimatedFiles: 1,
            valueScore: 85
          }
        ]
      }),
      `${TRIAD_AUTONOMY_JSON_CLOSE}`
    ].join('\n')

    expect(parseTriadAutonomyAgentReply('planner', rawPlanner)).toEqual({
      evidence: ['src/main/a.ts lacks guard'],
      proposals: [
        {
          id: 'fix-guard',
          goal: 'Add guard check',
          allowedPaths: ['src/main/a.ts'],
          estimatedFiles: 1,
          valueScore: 85
        }
      ]
    })

    const fencedCritique =
      'Review:\n```json\n{"critiques":[{"severity":"P1","summary":"missing null check","evidence":"a.ts:12"}]}\n```'
    expect(parseTriadAutonomyAgentReply('red-team', fencedCritique)).toEqual({
      critiques: [{ severity: 'P1', summary: 'missing null check', evidence: 'a.ts:12' }]
    })

    expect(
      parseTriadAutonomyAgentReply('executor', '{"ok":true}', {
        fallbackDiffStat: '1 file changed, 8 insertions(+)'
      })
    ).toEqual({
      ok: true,
      diffStat: '1 file changed, 8 insertions(+)'
    })

    expect(parseTriadAutonomyAgentReply('verifier', '{"ok":false,"error":"tests failed"}')).toEqual(
      {
        ok: false,
        error: 'tests failed'
      }
    )
  })

  it('fails closed on missing JSON, malformed JSON, duplicate/unsafe proposal ids, bad severities, and missing ok', () => {
    expect(parseTriadAutonomyAgentReply('planner', 'no json here').error).toContain(
      'autonomy_invalid_agent_reply'
    )
    expect(
      parseTriadAutonomyAgentReply(
        'planner',
        `${TRIAD_AUTONOMY_JSON_OPEN}{bad json}${TRIAD_AUTONOMY_JSON_CLOSE}`
      ).error
    ).toContain('malformed JSON')

    const badId = JSON.stringify({
      proposals: [
        {
          id: '../escape',
          goal: 'Bad id',
          allowedPaths: ['src/a.ts'],
          estimatedFiles: 1,
          valueScore: 80
        }
      ]
    })
    expect(parseTriadAutonomyAgentReply('planner', badId).error).toContain(
      'autonomy_invalid_agent_reply'
    )

    const dupId = JSON.stringify({
      proposals: [
        { id: 'dup', goal: 'A', allowedPaths: ['src/a.ts'], estimatedFiles: 1, valueScore: 80 },
        { id: 'DUP', goal: 'B', allowedPaths: ['src/b.ts'], estimatedFiles: 1, valueScore: 80 }
      ]
    })
    expect(parseTriadAutonomyAgentReply('planner', dupId).error).toContain(
      'autonomy_invalid_agent_reply'
    )

    const badSeverity = JSON.stringify({
      critiques: [{ severity: 'P9', summary: 'oops', evidence: 'x.ts:1' }]
    })
    expect(parseTriadAutonomyAgentReply('red-team', badSeverity).error).toContain(
      'autonomy_invalid_agent_reply'
    )

    expect(parseTriadAutonomyAgentReply('executor', '{"diffStat":"x"}').error).toContain(
      'requires boolean ok'
    )
    expect(parseTriadAutonomyAgentReply('verifier', '{"ok":"yes"}').error).toContain(
      'requires boolean ok'
    )
  })

  it('rejects non-integer estimatedFiles and unsafe allowedPaths (absolute, drive, traversal, secrets, AGENTS.md)', () => {
    for (const badFiles of [0.5, 1.5, 0, -2]) {
      const payload = JSON.stringify({
        proposals: [
          {
            id: 'prop-1',
            goal: 'Fix',
            allowedPaths: ['src/a.ts'],
            estimatedFiles: badFiles,
            valueScore: 80
          }
        ]
      })
      expect(parseTriadAutonomyAgentReply('planner', payload).error).toContain(
        'autonomy_invalid_agent_reply'
      )
    }

    for (const unsafePath of [
      '/etc/passwd',
      '\\windows\\system32',
      'C:/secret/file.ts',
      '../outside.ts',
      'src/../secret.ts',
      '.env',
      'config/.env.local',
      'certs/server.pem',
      'keys/id.key',
      'AGENTS.md',
      'src/renderer/AGENTS.md'
    ]) {
      const payload = JSON.stringify({
        proposals: [
          {
            id: 'prop-2',
            goal: 'Touch path',
            allowedPaths: [unsafePath],
            estimatedFiles: 1,
            valueScore: 80
          }
        ]
      })
      expect(parseTriadAutonomyAgentReply('planner', payload).error).toContain(
        'autonomy_invalid_agent_reply'
      )
    }
  })
})
