import { describe, expect, it } from 'vitest'
import {
  createIdleTriadAutonomySnapshot,
  decodeTriadProjectIdInput,
  decodeTriadStartAutonomyInput,
  isTriadAutonomyIpcChannel,
  TRIAD_AUTONOMY_IPC_CHANNELS,
  TRIAD_AUTONOMY_IPC_HANDLE_CHANNELS
} from './triad-autonomy-channels'

describe('triad autonomy channels contract', () => {
  it('registers all three trusted IPC channels and validates channel guards', () => {
    expect(TRIAD_AUTONOMY_IPC_HANDLE_CHANNELS).toEqual([
      'triad:startAutonomy',
      'triad:pauseAutonomy',
      'triad:getAutonomyStatus'
    ])
    expect(isTriadAutonomyIpcChannel(TRIAD_AUTONOMY_IPC_CHANNELS.startAutonomy)).toBe(true)
    expect(isTriadAutonomyIpcChannel(TRIAD_AUTONOMY_IPC_CHANNELS.pauseAutonomy)).toBe(true)
    expect(isTriadAutonomyIpcChannel(TRIAD_AUTONOMY_IPC_CHANNELS.getAutonomyStatus)).toBe(true)
    expect(isTriadAutonomyIpcChannel('triad:unknown')).toBe(false)
  })

  it('decodes valid start payloads and normalizes brainstormAgents', () => {
    const decoded = decodeTriadStartAutonomyInput({
      projectId: '  proj-1  ',
      goal: '  Iterate safely  ',
      policy: { mode: 'brainstorm', limits: { maxTotalRounds: null, maxParallelGroups: 2 } },
      brainstormAgents: [' claude ', '', '  ', 'codex']
    })
    expect(decoded.ok).toBe(true)
    if (!decoded.ok) {
      return
    }
    expect(decoded.value.projectId).toBe('proj-1')
    expect(decoded.value.goal).toBe('Iterate safely')
    expect(decoded.value.policy.mode).toBe('brainstorm')
    expect(decoded.value.policy.limits.maxTotalRounds).toBeNull()
    expect(decoded.value.policy.limits.maxParallelGroups).toBe(2)
    expect(decoded.value.policy.safetyGates.allowAutoPush).toBe(false)
    expect(decoded.value.brainstormAgents).toEqual(['claude', 'codex'])
  })

  it('rejects empty fields, bad brainstormAgents, invalid mode, and relaxed safety gates', () => {
    expect(decodeTriadStartAutonomyInput(null)).toEqual({
      ok: false,
      code: 'invalid_payload',
      message: 'Invalid startAutonomy payload.'
    })
    expect(decodeTriadStartAutonomyInput({ projectId: '   ', goal: 'ok' })).toEqual({
      ok: false,
      code: 'invalid_payload',
      message: 'startAutonomy requires non-empty projectId and goal.'
    })
    expect(decodeTriadStartAutonomyInput({ projectId: 'p1', goal: '' })).toEqual({
      ok: false,
      code: 'invalid_payload',
      message: 'startAutonomy requires non-empty projectId and goal.'
    })
    expect(
      decodeTriadStartAutonomyInput({
        projectId: 'p1',
        goal: 'g',
        brainstormAgents: ['claude', 42]
      })
    ).toEqual({
      ok: false,
      code: 'invalid_payload',
      message: 'brainstormAgents must be an array of strings.'
    })
    const badMode = decodeTriadStartAutonomyInput({
      projectId: 'p1',
      goal: 'g',
      policy: { mode: 'yolo' }
    })
    expect(badMode.ok).toBe(false)
    if (!badMode.ok) {
      expect(badMode.code).toBe('invalid_autonomy_mode')
    }
    const relaxedPush = decodeTriadStartAutonomyInput({
      projectId: 'p1',
      goal: 'g',
      policy: { safetyGates: { allowAutoPush: true } }
    })
    expect(relaxedPush.ok).toBe(false)
    if (!relaxedPush.ok) {
      expect(relaxedPush.code).toBe('unsafe_autonomy_gate')
    }
    const relaxedAgentsMd = decodeTriadStartAutonomyInput({
      projectId: 'p1',
      goal: 'g',
      policy: { safetyGates: { allowAgentsMdEdit: true } }
    })
    expect(relaxedAgentsMd.ok).toBe(false)
    if (!relaxedAgentsMd.ok) {
      expect(relaxedAgentsMd.code).toBe('unsafe_autonomy_gate')
    }
  })

  it('decodes projectId payloads and builds idle snapshots deterministically', () => {
    expect(decodeTriadProjectIdInput({ projectId: '  p-9 ' }, 'pauseAutonomy')).toEqual({
      ok: true,
      value: { projectId: 'p-9' }
    })
    expect(decodeTriadProjectIdInput({ projectId: '  ' }, 'getAutonomyStatus')).toEqual({
      ok: false,
      code: 'invalid_payload',
      message: 'Invalid getAutonomyStatus projectId.'
    })
    expect(createIdleTriadAutonomySnapshot('p-9', 1234)).toEqual({
      projectId: 'p-9',
      runId: null,
      status: 'idle',
      goal: '',
      mode: 'evidence',
      stopReason: null,
      tier: null,
      integrationBranch: null,
      refineryPassed: false,
      completedRounds: 0,
      totalAgentCalls: 0,
      pitfallCandidates: [],
      errorFingerprints: [],
      pauseRequested: false,
      updatedAt: 1234
    })
  })
})
