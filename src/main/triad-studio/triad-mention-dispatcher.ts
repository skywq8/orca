import {
  TRIAD_MAX_MENTIONS_PER_MESSAGE,
  buildParallelMentionDispatches,
  parseTriadMentions,
  type TriadThreadMessage,
  type TriadThreadMessageRole,
  type TriadThreadTargetDispatch
} from '../../shared/triad-studio/triad-mention-contract'
import { errorMessage } from '../../shared/errors/error-message'
import type { TriadDeliveryResolution } from '../../shared/triad-studio/triad-delivery-outcome'
import type { TriadGuardResult } from '../../shared/triad-studio/triad-types'
import type { TriadThreadStore } from './triad-thread-store'

export type TriadMentionTargetRequest = {
  threadId: string
  messageId: string
  targetAgent: string
  operationId: string
  content?: string
}

export type TriadMentionDeliverToTarget = (
  request: TriadMentionTargetRequest
) => Promise<TriadDeliveryResolution>

export type TriadMentionDispatchArgs = {
  threadId: string
  messageId: string
  content: string
  knownAgents: readonly string[]
  deliverToTarget: TriadMentionDeliverToTarget
  threadStore?: TriadThreadStore
  author?: string
  role?: TriadThreadMessageRole
  now?: number
}

export type TriadMentionDispatchOutcome = {
  mentions: string[]
  dispatches: TriadThreadTargetDispatch[]
  resolutions: TriadDeliveryResolution[]
  message: TriadThreadMessage | null
  persistenceError?: string
}

function unconfirmedResolution(reason?: string): TriadDeliveryResolution {
  return {
    status: 'unconfirmed',
    source: 'structured-turn',
    retryable: false,
    neverResend: true,
    requiresManualAction: true,
    ...(reason ? { reason } : {})
  }
}

export async function dispatchTriadMentions(
  args: TriadMentionDispatchArgs
): Promise<TriadGuardResult<TriadMentionDispatchOutcome>> {
  const threadId = args.threadId.trim()
  const messageId = args.messageId.trim()
  if (threadId.includes(':') || messageId.includes(':')) {
    return {
      ok: false,
      code: 'invalid_operation_id_segment',
      message: 'Thread id and message id must not contain ":" for deterministic operation ids.'
    }
  }
  const parsed = parseTriadMentions(args.content, args.knownAgents)
  if (!parsed.ok) {
    return parsed
  }
  const seen = new Set<string>()
  const mentions: string[] = []
  for (const raw of parsed.value) {
    const mention = raw.trim()
    if (mention.length === 0) {
      continue
    }
    const key = mention.toLowerCase()
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    mentions.push(mention)
  }
  if (mentions.length > TRIAD_MAX_MENTIONS_PER_MESSAGE) {
    return {
      ok: false,
      code: 'too_many_mentions',
      message: `A message may mention at most ${TRIAD_MAX_MENTIONS_PER_MESSAGE} agents.`
    }
  }
  const built = buildParallelMentionDispatches({ threadId, messageId, mentions })
  if (!built.ok) {
    return built
  }
  const dispatches = built.value
  const settled = await Promise.allSettled(
    dispatches.map((dispatch) =>
      args.deliverToTarget({
        threadId,
        messageId,
        targetAgent: dispatch.targetAgent,
        operationId: dispatch.operationId,
        content: args.content
      })
    )
  )
  const resolutions: TriadDeliveryResolution[] = []
  const finalDispatches: TriadThreadTargetDispatch[] = []
  for (const [index, dispatch] of dispatches.entries()) {
    const outcome = settled[index]
    if (outcome !== undefined && outcome.status === 'fulfilled') {
      resolutions.push(outcome.value)
      finalDispatches.push({ ...dispatch, status: outcome.value.status })
      continue
    }
    const reason =
      outcome !== undefined && outcome.status === 'rejected'
        ? errorMessage(outcome.reason)
        : undefined
    resolutions.push(unconfirmedResolution(reason))
    finalDispatches.push({ ...dispatch, status: 'unconfirmed' })
  }
  let message: TriadThreadMessage | null = null
  if (args.threadStore !== undefined) {
    const candidate: TriadThreadMessage = {
      id: messageId,
      threadId,
      role: args.role ?? 'user',
      author: args.author ?? 'user',
      content: args.content,
      mentions: [...mentions],
      dispatches: finalDispatches,
      createdAt: args.now ?? Date.now()
    }
    const appended = await args.threadStore.appendMessage(candidate)
    if (!appended.ok) {
      return {
        ok: true,
        value: {
          mentions,
          dispatches: finalDispatches,
          resolutions,
          message: null,
          persistenceError: appended.message
        }
      }
    }
    message = candidate
  }
  return { ok: true, value: { mentions, dispatches: finalDispatches, resolutions, message } }
}
