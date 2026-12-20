import { describe, expect, it } from 'vitest'
import { TRIAD_IPC_HANDLE_CHANNELS } from './triad-channels'
import { TRIAD_PHASE2_IPC_HANDLE_CHANNELS, isTriadPhase2IpcChannel } from './triad-phase2-channels'

describe('triad phase 2 IPC channels', () => {
  it('registers exactly nine triad-prefixed channels with no duplicates', () => {
    expect(TRIAD_PHASE2_IPC_HANDLE_CHANNELS).toHaveLength(9)
    expect(new Set(TRIAD_PHASE2_IPC_HANDLE_CHANNELS).size).toBe(9)
    for (const channel of TRIAD_PHASE2_IPC_HANDLE_CHANNELS) {
      expect(channel.startsWith('triad:')).toBe(true)
    }
  })

  it('does not overlap the phase 1 IPC channels', () => {
    const phase1 = new Set<string>(TRIAD_IPC_HANDLE_CHANNELS)
    const overlap = TRIAD_PHASE2_IPC_HANDLE_CHANNELS.filter((channel) => phase1.has(channel))
    expect(overlap).toEqual([])
  })

  it('guards phase 2 channels and rejects phase 1 or unknown channels', () => {
    for (const channel of TRIAD_PHASE2_IPC_HANDLE_CHANNELS) {
      expect(isTriadPhase2IpcChannel(channel)).toBe(true)
    }
    expect(isTriadPhase2IpcChannel('triad:getSnapshot')).toBe(false)
    expect(isTriadPhase2IpcChannel('triad:notARealChannel')).toBe(false)
    expect(isTriadPhase2IpcChannel('')).toBe(false)
  })
})
