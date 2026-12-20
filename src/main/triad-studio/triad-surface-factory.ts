import type {
  AgentLaunchStructuredSurface,
  AgentLaunchSurfaceFactory
} from '../agent-launch/agent-launch-surface-factories'
import type { createStructuredAgentSessionForWorktree } from '../runtime/rpc/methods/structured-sessions/creation/structured-agent-session-create'

type CreateStructuredArgs = Parameters<AgentLaunchSurfaceFactory['createStructuredSession']>[0]
type CreateTerminalArgs = Parameters<AgentLaunchSurfaceFactory['createTerminalAgent']>[0]
type CreateTerminalResult = Awaited<ReturnType<AgentLaunchSurfaceFactory['createTerminalAgent']>>
type DeliverTerminalPromptArgs = Parameters<
  NonNullable<AgentLaunchSurfaceFactory['deliverTerminalPrompt']>
>[0]

export type TriadSurfaceFactoryDeps = {
  createStructuredForWorktree: (args: CreateStructuredArgs) => Promise<AgentLaunchStructuredSurface>
  createTerminalForWorktree: (args: CreateTerminalArgs) => Promise<CreateTerminalResult>
  deliverTerminalPromptToPty: (args: DeliverTerminalPromptArgs) => Promise<boolean>
}

function requireNonEmpty(value: string, field: string): void {
  if (value.trim().length === 0) {
    throw new Error(`Triad surface factory requires a non-empty ${field}.`)
  }
}

/** Orca native AgentLaunchSurfaceFactory surface with injected host creation. */
export function createTriadSurfaceFactory(
  deps: TriadSurfaceFactoryDeps
): AgentLaunchSurfaceFactory {
  return {
    createStructuredSession: async (args) => {
      requireNonEmpty(args.worktreeId, 'worktreeId')
      return deps.createStructuredForWorktree(args)
    },
    createTerminalAgent: async (args) => {
      requireNonEmpty(args.worktreeId, 'worktreeId')
      return deps.createTerminalForWorktree(args)
    },
    deliverTerminalPrompt: async (args) => {
      requireNonEmpty(args.handle, 'handle')
      return deps.deliverTerminalPromptToPty(args)
    }
  }
}

export type TriadDefaultStructuredSessionStarter = typeof createStructuredAgentSessionForWorktree

/** Real host entry: createStructuredAgentSessionForWorktree in structured-agent-session-create.ts. */
export async function createTriadDefaultStructuredSessionStarter(): Promise<TriadDefaultStructuredSessionStarter> {
  const creation =
    await import('../runtime/rpc/methods/structured-sessions/creation/structured-agent-session-create')
  return creation.createStructuredAgentSessionForWorktree
}
