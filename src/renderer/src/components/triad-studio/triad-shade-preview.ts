import type { TriadDagNode } from '../../../../shared/triad-studio/triad-dag-contract'
import type { TriadStageStatus } from '../../../../shared/triad-studio/triad-types'

export type TriadShadePreviewState = { nodeId: string; status: TriadStageStatus }

function lastNonEmptyLine(text: string | undefined): string {
  const lines = text?.split(/\r?\n/) ?? []
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = (lines[index] ?? '').trim()
    if (line.length > 0) {
      return line
    }
  }
  return ''
}

function firstNonEmptyLine(text: string | undefined): string {
  for (const raw of text?.split(/\r?\n/) ?? []) {
    const line = raw.trim()
    if (line.length > 0) {
      return line
    }
  }
  return ''
}

export function extractTriadLivePreviewLine(
  delta?: string,
  summary?: string,
  maxChars = 96
): string | null {
  const source = (lastNonEmptyLine(delta) || firstNonEmptyLine(summary)).replace(/\s+/g, ' ').trim()
  if (source.length === 0) {
    return null
  }
  if (!Number.isFinite(maxChars) || maxChars <= 0) {
    return source
  }
  const limit = Math.floor(maxChars)
  const chars = Array.from(source)
  return chars.length > limit ? `${chars.slice(0, limit).join('')}…` : source
}

export function pickTriadShadePreviewNode(
  nodes: readonly TriadDagNode[],
  states: readonly TriadShadePreviewState[],
  activeNodeId: string | null
): TriadDagNode | undefined {
  const running = new Set(states.filter((s) => s.status === 'running').map((s) => s.nodeId))
  const runningNode = nodes.find((node) => running.has(node.id))
  if (runningNode !== undefined) {
    return runningNode
  }
  const active = activeNodeId === null ? undefined : nodes.find((node) => node.id === activeNodeId)
  return active ?? nodes[0]
}
