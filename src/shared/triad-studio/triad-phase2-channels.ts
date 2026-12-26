import type { TriadDagNodeRuntimeState, TriadDagTemplate } from './triad-dag-contract'
import type { TriadDeliveryStatus } from './triad-delivery-outcome'
import type {
  TriadDeleteThreadInput,
  TriadDiscussionThread,
  TriadThreadArchiveHint,
  TriadThreadMessage,
  TriadThreadTargetDispatch
} from './triad-mention-contract'
import type { TriadGuardResult } from './triad-types'

export const TRIAD_PHASE2_IPC_CHANNELS = {
  listDagTemplates: 'triad:listDagTemplates',
  saveDagTemplate: 'triad:saveDagTemplate',
  deleteDagTemplate: 'triad:deleteDagTemplate',
  runDagStep: 'triad:runDagStep',
  listThreads: 'triad:listThreads',
  createThread: 'triad:createThread',
  readThreadMessages: 'triad:readThreadMessages',
  sendThreadMention: 'triad:sendThreadMention',
  deleteThread: 'triad:deleteThread'
} as const

export type TriadPhase2IpcHandleChannel =
  (typeof TRIAD_PHASE2_IPC_CHANNELS)[keyof typeof TRIAD_PHASE2_IPC_CHANNELS]

export const TRIAD_PHASE2_IPC_HANDLE_CHANNELS: readonly TriadPhase2IpcHandleChannel[] =
  Object.values(TRIAD_PHASE2_IPC_CHANNELS)

const TRIAD_PHASE2_IPC_CHANNEL_SET: ReadonlySet<string> = new Set(TRIAD_PHASE2_IPC_HANDLE_CHANNELS)

export function isTriadPhase2IpcChannel(channel: string): channel is TriadPhase2IpcHandleChannel {
  return TRIAD_PHASE2_IPC_CHANNEL_SET.has(channel)
}

export type TriadDagTemplatesListResult = {
  ok: boolean
  templates: TriadDagTemplate[]
  warnings: string[]
}

export type TriadDagNodeRuntimePayload = TriadDagNodeRuntimeState & {
  deliveryStatus?: TriadDeliveryStatus
  operationId?: string
  reason?: string
}

export type TriadDagRunStepInput = {
  template: TriadDagTemplate
  runId: string
  projectId?: string
  pinnedWorktreeId?: string
  states?: TriadDagNodeRuntimePayload[]
  approvedGateIds?: string[]
}

export type TriadDagRunStepResult = {
  ok: boolean
  code?: string
  message?: string
  paused: boolean
  stalled: boolean
  states: TriadDagNodeRuntimePayload[]
}

export type TriadThreadListPayload = {
  ok: boolean
  threads: TriadDiscussionThread[]
  archiveHint: TriadThreadArchiveHint
  warning?: string
}

export type TriadCreateThreadIpcInput = {
  id: string
  projectId: string
  title: string
}

export type TriadSendThreadMentionIpcInput = {
  threadId: string
  messageId: string
  content: string
  knownAgents: string[]
  author?: string
}

export type TriadSendThreadMentionPayload = {
  mentions: string[]
  dispatches: TriadThreadTargetDispatch[]
  message: TriadThreadMessage | null
  persistenceError?: string
}

export type TriadPhase2PreloadApi = {
  listDagTemplates: () => Promise<TriadDagTemplatesListResult>
  saveDagTemplate: (template: TriadDagTemplate) => Promise<TriadGuardResult<TriadDagTemplate>>
  deleteDagTemplate: (templateId: string) => Promise<TriadGuardResult>
  runDagStep: (input: TriadDagRunStepInput) => Promise<TriadDagRunStepResult>
  listThreads: (projectId: string) => Promise<TriadThreadListPayload>
  createThread: (
    input: TriadCreateThreadIpcInput
  ) => Promise<TriadGuardResult<TriadDiscussionThread>>
  readThreadMessages: (threadId: string) => Promise<TriadGuardResult<TriadThreadMessage[]>>
  sendThreadMention: (
    input: TriadSendThreadMentionIpcInput
  ) => Promise<TriadSendThreadMentionPayload>
  deleteThread: (input: TriadDeleteThreadInput) => Promise<TriadGuardResult>
}
