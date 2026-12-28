import { Suspense, useMemo, useRef, useState } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import CommentMarkdown from '@/components/comment-markdown/CommentMarkdown'
import { NativeChatComposerEditorOwner } from '@/components/native-chat/composer/editor/native-chat-composer-editor-owner'
import { NativeChatHostOutageOwner } from '@/components/native-chat/host-access/native-chat-host-outage-owner'
import { NativeChatPaneLifetime } from '@/components/native-chat/pane/ownership/native-chat-pane-lifetime'
import { NativeChatViewTabContext } from '@/components/native-chat/pane/ownership/native-chat-view-memory'
import { ActivityPortalContainer } from '@/components/ui/activity-portal-container'
import { useTranslate } from '@/i18n/use-translate'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { AgentType } from '../../../../shared/agent-status/contracts/agent-status-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { cn } from '@/lib/class-names'

const NativeChatView = lazy(() => import('@/components/native-chat/NativeChatView'))
const COMPACT_HEIGHT = 320
const LARGE_HEIGHT = 560
const clampHeight = (value: number): number => Math.min(640, Math.max(200, Math.round(value)))

export type TriadTopShadeLivePaneProps = {
  expanded: boolean
  opened: boolean
  fillHeight?: boolean
  nodeId?: string | undefined
  worktreeId?: string | undefined
  sessionId?: string | undefined
  chatAgent: AgentType
  summary?: string | undefined
  heightPx: number
  onHeightChange: (height: number) => void
}

export function TriadTopShadeLivePane(props: TriadTopShadeLivePaneProps): React.JSX.Element {
  const { expanded, opened, fillHeight = false, nodeId, worktreeId, sessionId } = props
  const { chatAgent, summary, heightPx, onHeightChange } = props
  const t = useTranslate()
  const [dragging, setDragging] = useState(false)
  const dragStartRef = useRef<{ y: number; height: number } | null>(null)
  const onResizeStart = (event: React.PointerEvent<HTMLDivElement>): void => {
    event.currentTarget.setPointerCapture(event.pointerId)
    dragStartRef.current = { y: event.clientY, height: heightPx }
    setDragging(true)
  }
  const onResizeMove = (event: React.PointerEvent<HTMLDivElement>): void => {
    const start = dragStartRef.current
    if (start !== null) {
      onHeightChange(clampHeight(start.height + event.clientY - start.y))
    }
  }
  const onResizeEnd = (): void => {
    dragStartRef.current = null
    setDragging(false)
  }
  const onResizeKey = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    const step = event.key === 'ArrowDown' ? 24 : event.key === 'ArrowUp' ? -24 : 0
    if (step !== 0) {
      event.preventDefault()
      onHeightChange(clampHeight(heightPx + step))
    }
  }
  const toggleHeight = (): void =>
    onHeightChange(heightPx > COMPACT_HEIGHT ? COMPACT_HEIGHT : LARGE_HEIGHT)
  const viewTab = useMemo(() => {
    if (nodeId === undefined || worktreeId === undefined || sessionId === undefined) {
      return null
    }
    return { tabId: `triad-dag-${nodeId}`, worktreeId, conversation: sessionId }
  }, [nodeId, worktreeId, sessionId])
  const executionHostId = useAppStoreKey('worktreesByRepo', (byRepo) => {
    if (worktreeId === undefined) {
      return LOCAL_EXECUTION_HOST_ID
    }
    for (const rows of Object.values(byRepo)) {
      const hit = rows.find((item) => item.id === worktreeId)
      if (hit) {
        return hit.hostId
      }
    }
    return LOCAL_EXECUTION_HOST_ID
  })
  const target = useMemo(
    () => structuredAgentSessionTargetForHost(executionHostId),
    [executionHostId]
  )
  const session =
    opened && target !== null && viewTab !== null && sessionId !== undefined
      ? { target, viewTab, sessionId }
      : null
  const labels = {
    loading: t('triad.shade.loading', 'Loading session…'),
    emptyTitle: t('triad.shade.emptyTitle', 'No live session yet'),
    emptyBody: t(
      'triad.shade.emptyBody',
      'Run this node to start a session. Its latest summary appears here.'
    ),
    latestSummary: t('triad.shade.latestSummary', 'Latest summary'),
    noSummary: t('triad.shade.noSummary', 'No summary reported for this node yet.')
  }
  return (
    <>
      {session !== null ? (
        <div
          className={cn(
            'triad-shade-body min-h-0 overflow-hidden rounded-md border border-triad-border bg-triad-bg',
            fillHeight ? 'flex flex-1 flex-col' : 'shrink-0',
            dragging && 'triad-shade-dragging',
            !expanded && 'border-0 pointer-events-none opacity-0'
          )}
          style={fillHeight ? undefined : { height: expanded ? heightPx : 0 }}
          aria-hidden={!expanded}
          inert={!expanded}
        >
          <NativeChatViewTabContext value={session.viewTab}>
            <NativeChatPaneLifetime
              key={session.sessionId}
              isVisible={expanded}
              conversationKey={session.sessionId}
            >
              <NativeChatHostOutageOwner target={session.target}>
                <NativeChatComposerEditorOwner>
                  <ActivityPortalContainer visible={expanded}>
                    <Suspense
                      fallback={
                        <div className="p-3 text-2xs text-triad-text-3">{labels.loading}</div>
                      }
                    >
                      <NativeChatView
                        mode="structured"
                        tabId={session.viewTab.tabId}
                        sessionId={session.sessionId}
                        target={session.target}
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
      ) : expanded ? (
        <div
          className={cn(
            'triad-shade-body flex min-h-0 flex-col gap-1 overflow-y-auto rounded-md border border-dashed border-triad-border bg-triad-panel-field p-3 scrollbar-sleek',
            fillHeight ? 'flex-1' : 'shrink-0',
            dragging && 'triad-shade-dragging'
          )}
          style={fillHeight ? undefined : { height: heightPx }}
        >
          <div className="text-xs font-medium text-triad-text-1">{labels.emptyTitle}</div>
          <p className="text-2xs text-triad-text-2">{labels.emptyBody}</p>
          <div className="pt-1 text-2xs font-medium text-triad-text-2">{labels.latestSummary}</div>
          {summary ? (
            <CommentMarkdown
              content={summary}
              variant="document"
              className="text-xs text-triad-text-2"
            />
          ) : (
            <p className="text-2xs text-triad-text-3">{labels.noSummary}</p>
          )}
        </div>
      ) : null}
      {expanded && !fillHeight ? (
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label={t('triad.shade.resize', 'Resize live session')}
          aria-valuenow={heightPx}
          tabIndex={0}
          onPointerDown={onResizeStart}
          onPointerMove={onResizeMove}
          onPointerUp={onResizeEnd}
          onPointerCancel={onResizeEnd}
          onDoubleClick={toggleHeight}
          onKeyDown={onResizeKey}
          className="flex h-4 shrink-0 cursor-row-resize touch-none items-center justify-center rounded-sm text-triad-text-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-triad-focus"
        >
          <span className="h-1 w-10 rounded-full bg-triad-border" aria-hidden="true" />
        </div>
      ) : null}
    </>
  )
}
