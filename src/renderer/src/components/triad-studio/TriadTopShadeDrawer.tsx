import {
  ChevronDown,
  ChevronUp,
  ExternalLink,
  GitBranch,
  Maximize2,
  Minimize2,
  Settings2
} from 'lucide-react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { Translate } from '@/i18n/use-translate'
import { useTriadDagRunStore } from '@/store/triad-studio/triad-dag-run-store'
import { useTriadPhase2Store } from '@/store/triad-studio/triad-phase2-store'
import { useTriadStudioStore } from '@/store/triad-studio/triad-studio-store'
import type { AgentType } from '../../../../shared/agent-status/contracts/agent-status-types'
import type { TriadDagTemplate } from '../../../../shared/triad-studio/triad-dag-contract'
import type { TriadRoleMap, TriadStageStatus } from '../../../../shared/triad-studio/triad-types'
import { cn } from '@/lib/class-names'
import { extractTriadLivePreviewLine, pickTriadShadePreviewNode } from './triad-shade-preview'
import { TriadDiffBadge } from './TriadFlowNodeCard'
import { TriadTopShadeLivePane } from './TriadTopShadeLivePane'

const COMPACT_HEIGHT = 320
const LARGE_HEIGHT = 560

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
    return roles?.[agent].agent.trim() || 'unknown'
  }
  return agent || 'unknown'
}

export type TriadTopShadeDrawerProps = {
  template: TriadDagTemplate
  selectedNodeId: string | null
  busy?: boolean
  expanded?: boolean
  fillHeight?: boolean
  onExpandedChange?: (expanded: boolean) => void
  onInspectNode?: (nodeId: string) => void
  onSelectNode: (nodeId: string | null) => void
  onApproveGate?: (nodeId: string) => void
  onRequestRework?: (nodeId: string) => void
  defaultExpanded?: boolean
}

export function TriadTopShadeDrawer({
  template,
  selectedNodeId,
  busy,
  expanded: controlledExpanded,
  fillHeight = false,
  onExpandedChange,
  onInspectNode,
  onSelectNode,
  onApproveGate,
  onRequestRework,
  defaultExpanded = true
}: TriadTopShadeDrawerProps): React.JSX.Element {
  const t = useTranslate()
  const [uncontrolledExpanded, setUncontrolledExpanded] = useState(defaultExpanded)
  const expanded = controlledExpanded ?? uncontrolledExpanded
  const [opened, setOpened] = useState(controlledExpanded ?? defaultExpanded)
  const [heightPx, setHeightPx] = useState(COMPACT_HEIGHT)
  const dagStates = useTriadPhase2Store((state) => state.dagStates)
  const roles = useTriadStudioStore((state) => state.snapshot?.config.roles)
  const nodeSummaries = useTriadPhase2Store((state) => state.nodeSummaries)
  const nodeWorktreeIds = useTriadPhase2Store((state) => state.nodeWorktreeIds)
  const nodeSessionIds = useTriadPhase2Store((state) => state.nodeSessionIds)
  const liveDeltas = useTriadPhase2Store((state) => state.liveDeltas)
  const diffByWorktreeId = useTriadDagRunStore((state) => state.diffByWorktreeId)
  const stateById = new Map(dagStates.map((state) => [state.nodeId, state]))
  const activeNode = template.nodes.find((node) => node.id === selectedNodeId) ?? template.nodes[0]
  const previewNode = pickTriadShadePreviewNode(template.nodes, dagStates, selectedNodeId)
  const previewStatus: TriadStageStatus = stateById.get(previewNode?.id ?? '')?.status ?? 'pending'
  const previewSessionId = previewNode === undefined ? undefined : nodeSessionIds[previewNode.id]
  const previewDelta = previewSessionId === undefined ? undefined : liveDeltas[previewSessionId]
  const previewSummary = previewNode === undefined ? undefined : nodeSummaries[previewNode.id]
  const previewText = extractTriadLivePreviewLine(previewDelta, previewSummary)
  const previewDot = cn(
    'size-1.5 shrink-0 rounded-full',
    previewStatus === 'running'
      ? 'animate-pulse bg-triad-beam motion-reduce:animate-none'
      : DOT_TONE[previewStatus]
  )
  const activeStatus: TriadStageStatus = stateById.get(activeNode?.id ?? '')?.status ?? 'pending'
  const activeWorktreeId = activeNode === undefined ? undefined : nodeWorktreeIds[activeNode.id]
  const activeDiff = activeWorktreeId ? diffByWorktreeId[activeWorktreeId] : undefined
  const activeSessionId = activeNode === undefined ? undefined : nodeSessionIds[activeNode.id]
  const activeSummary = activeNode === undefined ? undefined : nodeSummaries[activeNode.id]
  const chatAgent: AgentType = resolveShadeAgent(activeNode?.agent, roles)
  const activeDot = cn('size-2 shrink-0 rounded-full', DOT_TONE[activeStatus])
  const compacting = heightPx > COMPACT_HEIGHT
  const loopFrom = (template.loopEdges ?? []).some((e) => e.fromNodeId === activeNode?.id)
  const canApprove = activeStatus === 'awaiting_gate' && onApproveGate !== undefined
  const reworkable = activeStatus === 'completed' || activeStatus === 'failed'
  const canRework = loopFrom && reworkable && onRequestRework !== undefined
  const L = {
    title: t('triad.shade.title', 'Team live session'),
    strip: t('triad.shade.teamStrip', 'Team status'),
    expand: t('triad.shade.expand', 'Expand live session'),
    collapse: t('triad.shade.collapse', 'Collapse live session'),
    openInOrca: t('triad.shade.openInOrca', 'Open in Orca terminal'),
    worktree: t('triad.flow.worktree', 'Worktree'),
    compact: t('triad.shade.compact', 'Compact'),
    large: t('triad.shade.large', 'Large'),
    settings: t('triad.shade.configureNode', 'Configure node'),
    livePreview: t('triad.shade.livePreview', 'Live output preview')
  }
  const toggleHeight = (): void => setHeightPx(compacting ? COMPACT_HEIGHT : LARGE_HEIGHT)
  const setExpansion = (next: boolean): void => {
    setOpened((value) => value || expanded || next)
    setUncontrolledExpanded(controlledExpanded === undefined ? next : uncontrolledExpanded)
    onExpandedChange?.(next)
  }
  const toggleExpanded = (): void => setExpansion(!expanded)
  const selectNode = (nodeId: string): void => {
    onSelectNode(nodeId)
    if (!expanded) {
      setExpansion(true)
    }
  }
  return (
    <section
      className={cn(
        'flex flex-col rounded-lg border border-triad-border bg-triad-surface p-3',
        fillHeight && 'min-h-0 flex-1'
      )}
    >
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
            const dot = cn('size-1.5 shrink-0 rounded-full', DOT_TONE[status])
            return (
              <button
                key={node.id}
                type="button"
                role="tab"
                aria-selected={active}
                title={statusLabel(t, status)}
                onClick={() => selectNode(node.id)}
                className={cn(
                  'flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-2xs transition-colors',
                  active
                    ? 'border-triad-beam bg-triad-selected text-triad-text-1'
                    : 'border-triad-border bg-triad-panel-field text-triad-text-2 hover:bg-triad-hover'
                )}
              >
                <span className={dot} aria-hidden="true" />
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
        {activeDiff === undefined ? null : <TriadDiffBadge diffSummary={activeDiff} />}
        {!canApprove ? null : (
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={busy}
            onClick={() => onApproveGate?.(activeNode?.id ?? '')}
          >
            {t('triad.flow.approveGate', 'Approve gate')}
          </Button>
        )}
        {!canRework ? null : (
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={busy}
            onClick={() => onRequestRework?.(activeNode?.id ?? '')}
          >
            {t('triad.flow.requestRework', 'Request rework')}
          </Button>
        )}
        {activeNode === undefined || onInspectNode === undefined ? null : (
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={L.settings}
            title={L.settings}
            onClick={() => onInspectNode(activeNode.id)}
          >
            <Settings2 aria-hidden="true" />
          </Button>
        )}
        {expanded && !fillHeight ? (
          <Button
            type="button"
            size="xs"
            variant="outline"
            aria-label={compacting ? L.compact : L.large}
            onClick={toggleHeight}
          >
            {compacting ? <Minimize2 aria-hidden="true" /> : <Maximize2 aria-hidden="true" />}
            {compacting ? L.compact : L.large}
          </Button>
        ) : null}
        {fillHeight ? null : (
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={expanded ? L.collapse : L.expand}
            aria-expanded={expanded}
            onClick={toggleExpanded}
          >
            {expanded ? <ChevronUp aria-hidden="true" /> : <ChevronDown aria-hidden="true" />}
          </Button>
        )}
      </div>
      {!expanded && previewNode !== undefined && previewText !== null ? (
        <div
          role="status"
          aria-label={L.livePreview}
          className="mt-2 flex min-w-0 items-center gap-1.5 border-t border-triad-border pt-2 text-2xs text-triad-text-2"
        >
          <span className={previewDot} aria-hidden="true" />
          <span className="shrink-0 font-medium text-triad-text-1">{previewNode.label}</span>
          <span className="min-w-0 flex-1 truncate" title={previewText}>
            {previewText}
          </span>
        </div>
      ) : null}
      {activeNode === undefined ? null : (
        <div
          className={cn(
            'flex flex-col',
            expanded ? 'mt-2 gap-2 border-t border-triad-border pt-2' : 'gap-0',
            fillHeight && 'min-h-0 flex-1'
          )}
        >
          {expanded ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className={activeDot} aria-hidden="true" />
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
          ) : null}
          <TriadTopShadeLivePane
            expanded={expanded}
            opened={opened || expanded}
            fillHeight={fillHeight}
            nodeId={activeNode.id}
            worktreeId={activeWorktreeId}
            sessionId={activeSessionId}
            chatAgent={chatAgent}
            summary={activeSummary}
            heightPx={heightPx}
            onHeightChange={setHeightPx}
          />
        </div>
      )}
    </section>
  )
}
