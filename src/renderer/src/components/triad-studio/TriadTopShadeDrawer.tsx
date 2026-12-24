import { ChevronDown, ChevronUp, ExternalLink, GitBranch } from 'lucide-react'
import { Suspense, useMemo, useState } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { NativeChatComposerEditorOwner } from '@/components/native-chat/composer/editor/native-chat-composer-editor-owner'
import { NativeChatHostOutageOwner } from '@/components/native-chat/host-access/native-chat-host-outage-owner'
import { NativeChatPaneLifetime } from '@/components/native-chat/pane/ownership/native-chat-pane-lifetime'
import { NativeChatViewTabContext } from '@/components/native-chat/pane/ownership/native-chat-view-memory'
import { ActivityPortalContainer } from '@/components/ui/activity-portal-container'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { Translate } from '@/i18n/use-translate'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { useTriadPhase2Store } from '@/store/triad-studio/triad-phase2-store'
import { useTriadStudioStore } from '@/store/triad-studio/triad-studio-store'
import type { AgentType } from '../../../../shared/agent-status/contracts/agent-status-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type {
  TriadDagNode,
  TriadDagTemplate
} from '../../../../shared/triad-studio/triad-dag-contract'
import type { TriadRoleMap, TriadStageStatus } from '../../../../shared/triad-studio/triad-types'
import { cn } from '@/lib/class-names'

const NativeChatView = lazy(() => import('@/components/native-chat/NativeChatView'))

const DOT_TONE: Record<TriadStageStatus, string> = {
  pending: 'bg-triad-text-3',
  running: 'bg-triad-beam',
  awaiting_gate: 'bg-triad-beam',
  completed: 'bg-triad-signal',
  failed: 'bg-triad-ember',
  cancelled: 'bg-triad-text-3'
}

function statusLabel(t: Translate, status: TriadStageStatus): string {
  const labels: Record<TriadStageStatus, string> = {
    pending: t('triad.status.pending', 'Pending'),
    running: t('triad.status.running', 'Running'),
    awaiting_gate: t('triad.status.awaitingGate', 'Awaiting approval'),
    completed: t('triad.status.completed', 'Completed'),
    failed: t('triad.status.failed', 'Failed'),
    cancelled: t('triad.status.cancelled', 'Cancelled')
  }
  return labels[status]
}

function resolveShadeAgent(raw: string | undefined, roles: TriadRoleMap | undefined): AgentType {
  const agent = raw?.trim()
  if (agent === 'coordinator' || agent === 'executor' || agent === 'advisor') {
    const mapped = roles?.[agent].agent.trim()
    return mapped || 'unknown'
  }
  return agent || 'unknown'
}

export type TriadTopShadeDrawerProps = {
  template: TriadDagTemplate
  selectedNodeId: string | null
  onSelectNode: (nodeId: string | null) => void
  defaultExpanded?: boolean
}

export function TriadTopShadeDrawer({
  template,
  selectedNodeId,
  onSelectNode,
  defaultExpanded = true
}: TriadTopShadeDrawerProps): React.JSX.Element {
  const t = useTranslate()
  const [expanded, setExpanded] = useState(defaultExpanded)
  const dagStates = useTriadPhase2Store((state) => state.dagStates)
  const roles = useTriadStudioStore((state) => state.snapshot?.config.roles)
  const nodeSummaries = useTriadPhase2Store((state) => state.nodeSummaries)
  const nodeWorktreeIds = useTriadPhase2Store((state) => state.nodeWorktreeIds)
  const nodeSessionIds = useTriadPhase2Store((state) => state.nodeSessionIds)
  const stateById = useMemo(
    () => new Map(dagStates.map((state) => [state.nodeId, state])),
    [dagStates]
  )
  const activeNode = useMemo<TriadDagNode | undefined>(() => {
    const selected =
      selectedNodeId === null
        ? undefined
        : template.nodes.find((node) => node.id === selectedNodeId)
    return selected ?? template.nodes[0]
  }, [template.nodes, selectedNodeId])
  const activeStatus: TriadStageStatus =
    activeNode === undefined ? 'pending' : (stateById.get(activeNode.id)?.status ?? 'pending')
  const activeWorktreeId = activeNode === undefined ? undefined : nodeWorktreeIds[activeNode.id]
  const activeSessionId = activeNode === undefined ? undefined : nodeSessionIds[activeNode.id]
  const activeSummary = activeNode === undefined ? undefined : nodeSummaries[activeNode.id]
  const target = useMemo(() => structuredAgentSessionTargetForHost(LOCAL_EXECUTION_HOST_ID), [])
  const viewTab = useMemo(() => {
    if (
      activeNode === undefined ||
      activeWorktreeId === undefined ||
      activeSessionId === undefined
    ) {
      return null
    }
    return {
      tabId: `triad-dag-${activeNode.id}`,
      worktreeId: activeWorktreeId,
      conversation: activeSessionId
    }
  }, [activeNode, activeWorktreeId, activeSessionId])
  const canMountSession =
    expanded &&
    activeNode !== undefined &&
    activeSessionId !== undefined &&
    target !== null &&
    viewTab !== null
  const chatAgent: AgentType = resolveShadeAgent(activeNode?.agent, roles)
  const L = {
    title: t('triad.shade.title', 'Team live session'),
    strip: t('triad.shade.teamStrip', 'Team status'),
    expand: t('triad.shade.expand', 'Expand live session'),
    collapse: t('triad.shade.collapse', 'Collapse live session'),
    loading: t('triad.shade.loading', 'Loading session…'),
    emptyTitle: t('triad.shade.emptyTitle', 'No live session yet'),
    emptyBody: t(
      'triad.shade.emptyBody',
      'Run this node to start a session. Its latest summary appears here.'
    ),
    latestSummary: t('triad.shade.latestSummary', 'Latest summary'),
    noSummary: t('triad.shade.noSummary', 'No summary reported for this node yet.'),
    openInOrca: t('triad.shade.openInOrca', 'Open in Orca terminal'),
    worktree: t('triad.flow.worktree', 'Worktree')
  }
  return (
    <section className="flex flex-col gap-2 rounded-lg border border-triad-border bg-triad-surface p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-xs font-medium text-triad-text-1">{L.title}</h2>
        <div
          role="tablist"
          aria-label={L.strip}
          className="flex min-w-0 flex-1 gap-1.5 overflow-x-auto scrollbar-sleek"
        >
          {template.nodes.map((node) => {
            const status = stateById.get(node.id)?.status ?? 'pending'
            const active = node.id === activeNode?.id
            return (
              <button
                key={node.id}
                type="button"
                role="tab"
                aria-selected={active}
                title={statusLabel(t, status)}
                onClick={() => onSelectNode(node.id)}
                className={cn(
                  'flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-2xs transition-colors',
                  active
                    ? 'border-triad-beam bg-triad-selected text-triad-text-1'
                    : 'border-triad-border bg-triad-panel-field text-triad-text-2 hover:bg-triad-hover'
                )}
              >
                <span
                  className={cn('size-1.5 shrink-0 rounded-full', DOT_TONE[status])}
                  aria-hidden="true"
                />
                <span className="max-w-36 truncate">{node.label}</span>
              </button>
            )
          })}
        </div>
        {activeWorktreeId === undefined ? null : (
          <Button
            type="button"
            size="xs"
            variant="outline"
            aria-label={L.openInOrca}
            onClick={() => void window.api?.triad?.openInOrca({ worktreeId: activeWorktreeId })}
          >
            <ExternalLink aria-hidden="true" />
            {L.openInOrca}
          </Button>
        )}
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label={expanded ? L.collapse : L.expand}
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? <ChevronUp aria-hidden="true" /> : <ChevronDown aria-hidden="true" />}
        </Button>
      </div>
      {!expanded || activeNode === undefined ? null : (
        <div className="flex flex-col gap-2 border-t border-triad-border pt-2">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={cn('size-2 shrink-0 rounded-full', DOT_TONE[activeStatus])}
              aria-hidden="true"
            />
            <span className="text-xs font-medium text-triad-text-1">{activeNode.label}</span>
            <span className="text-2xs text-triad-text-2">{statusLabel(t, activeStatus)}</span>
            {activeWorktreeId === undefined ? null : (
              <span
                className="flex items-center gap-1 text-2xs text-triad-text-3"
                aria-label={L.worktree}
                title={activeWorktreeId}
              >
                <GitBranch aria-hidden="true" className="size-3" />
                <span className="truncate">{activeWorktreeId}</span>
              </span>
            )}
          </div>
          {canMountSession &&
          target !== null &&
          viewTab !== null &&
          activeSessionId !== undefined ? (
            <div className="h-80 min-h-0 overflow-hidden rounded-md border border-triad-border bg-triad-bg">
              <NativeChatViewTabContext value={viewTab}>
                <NativeChatPaneLifetime
                  key={activeSessionId}
                  isVisible={expanded}
                  conversationKey={activeSessionId}
                >
                  <NativeChatHostOutageOwner target={target}>
                    <NativeChatComposerEditorOwner>
                      <ActivityPortalContainer visible={expanded}>
                        <Suspense
                          fallback={
                            <div className="p-3 text-2xs text-triad-text-3">{L.loading}</div>
                          }
                        >
                          <NativeChatView
                            mode="structured"
                            tabId={viewTab.tabId}
                            sessionId={activeSessionId}
                            target={target}
                            agent={chatAgent}
                            isVisible={expanded}
                            isFocusedGroup
                          />
                        </Suspense>
                      </ActivityPortalContainer>
                    </NativeChatComposerEditorOwner>
                  </NativeChatHostOutageOwner>
                </NativeChatPaneLifetime>
              </NativeChatViewTabContext>
            </div>
          ) : (
            <div className="space-y-1 rounded-md border border-dashed border-triad-border bg-triad-panel-field p-3">
              <div className="text-xs font-medium text-triad-text-1">{L.emptyTitle}</div>
              <p className="text-2xs text-triad-text-2">{L.emptyBody}</p>
              <div className="pt-1 text-2xs font-medium text-triad-text-2">{L.latestSummary}</div>
              <p className="text-2xs text-triad-text-3">{activeSummary ?? L.noSummary}</p>
            </div>
          )}
        </div>
      )}
    </section>
  )
}
