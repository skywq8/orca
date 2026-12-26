import { Handle, Position } from '@xyflow/react'
import { AlertTriangle, Check, RotateCcw, Settings2, Undo2 } from 'lucide-react'
import { createContext, useContext } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { TriadWorktreeDiffSummary } from '../../../../shared/triad-studio/triad-dag-run-channels'
import type { TriadStageStatus } from '../../../../shared/triad-studio/triad-types'
import type { TriadRolePresetCopy, TriadRolePresetId } from './triad-flow-presets'
import type { TriadFlowNodeData } from './triad-flow-mapper'

const NODE_BASE = 'w-56 rounded-lg border bg-triad-surface px-3 py-2 shadow-floating'
const HANDLE_STYLE = {
  background: 'var(--triad-beam)',
  borderColor: 'var(--triad-border-strong)'
}
const TONE: Record<TriadStageStatus, { border: string; dot: string }> = {
  pending: { border: 'border-triad-border', dot: 'bg-triad-text-3' },
  running: { border: 'border-triad-beam', dot: 'bg-triad-beam' },
  awaiting_gate: { border: 'border-triad-beam', dot: 'bg-triad-beam' },
  completed: { border: 'border-triad-signal', dot: 'bg-triad-signal' },
  failed: { border: 'border-triad-ember', dot: 'bg-triad-ember' },
  cancelled: { border: 'border-triad-border', dot: 'bg-triad-text-3' }
}
const DOT = 'size-2 shrink-0 rounded-full'
const TITLE = 'min-w-0 flex-1 truncate text-xs font-medium text-triad-text-1'
const STATUS_BADGE = 'rounded-full border border-triad-border px-1.5 text-2xs text-triad-text-2'
const DURATION = 'text-2xs text-triad-text-3'
const LOOP_BADGE = 'flex items-center gap-0.5 text-2xs text-triad-ember'
const HEALTH_BADGE = 'flex items-center gap-0.5 text-triad-ember'
const ROLE_CLASS = 'mt-1 flex flex-wrap items-center gap-1 text-2xs font-medium text-triad-text-2'
const META_CLASS = 'mt-0.5 truncate text-2xs text-triad-text-3'
const WORKTREE_CLASS = 'mt-0.5 truncate text-2xs text-triad-text-3'
const SUMMARY_CLASS = 'mt-1 truncate border-t border-triad-border pt-1 text-2xs text-triad-text-3'
const ACTION_ROW =
  'orca-triad-flow-nodrag orca-triad-flow-nopan mt-1.5 flex flex-wrap items-center gap-1.5 border-t border-triad-border pt-1.5'

export type TriadFlowNodeActions = {
  busy?: boolean
  onApproveGate?: (nodeId: string) => void
  onRequestRework?: (nodeId: string) => void
  onInspectNode?: (nodeId: string) => void
}

export const TriadFlowNodeActionsContext = createContext<TriadFlowNodeActions>({})

export type TriadStatusNodeProps = {
  id: string
  data: TriadFlowNodeData
  selected?: boolean
}

function isFiniteDuration(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function formatDuration(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`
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

function worktreeLabel(t: Translate, policy: TriadFlowNodeData['worktreePolicy']): string {
  return policy === 'shared'
    ? t('triad.flow.worktreeShared', 'Shared')
    : policy === 'isolated'
      ? t('triad.flow.worktreeIsolated', 'Isolated')
      : ''
}

function permissionBadgeLabel(
  t: Translate,
  mode: NonNullable<TriadFlowNodeData['permissionMode']>
): string {
  const labels: Record<NonNullable<TriadFlowNodeData['permissionMode']>, string> = {
    own: t('triad.permission.own', 'Agent’s own settings'),
    ask: t('triad.permission.ask', 'Ask'),
    'accept-edits': t('triad.permission.acceptEdits', 'Accept edits'),
    auto: t('triad.permission.auto', 'Auto'),
    'full-access': t('triad.permission.fullAccess', 'Full access')
  }
  return labels[mode]
}

export type TriadDiffBadgeProps = {
  diffSummary: TriadWorktreeDiffSummary
}

export function TriadDiffBadge({ diffSummary }: TriadDiffBadgeProps): React.JSX.Element | null {
  const t = useTranslate()
  if (!diffSummary.available || diffSummary.fileCount <= 0) {
    return null
  }
  const files = t('triad.diff.files', '{{count}} files', { count: diffSummary.fileCount })
  const label = t('triad.diff.openInOrca', 'Open diff in Orca')
  return (
    <Badge asChild variant="compactOutline">
      <button
        type="button"
        className="orca-triad-flow-nodrag orca-triad-flow-nopan cursor-pointer"
        aria-label={label}
        title={label}
        onClick={(event) => {
          event.stopPropagation()
          void window.api?.triad?.openInOrca({ worktreeId: diffSummary.worktreeId })
        }}
      >
        <span className="text-triad-signal">{`+${diffSummary.added}`}</span>
        <span className="text-triad-ember">{`-${diffSummary.removed}`}</span>
        <span>{`· ${files}${diffSummary.truncated === true ? '+' : ''}`}</span>
      </button>
    </Badge>
  )
}

export function TriadStatusNode({ id, data, selected }: TriadStatusNodeProps): React.JSX.Element {
  const t = useTranslate()
  const actions = useContext(TriadFlowNodeActionsContext)
  const tone = TONE[data.status]
  const roleLine = [data.roleLabel, data.resolvedAgent]
    .filter((item) => item !== undefined && item.length > 0)
    .join(' · ')
  const meta = [data.model, data.reasoningEffort]
    .filter((item) => item !== undefined && item.length > 0)
    .join(' · ')
  const worktree = [worktreeLabel(t, data.worktreePolicy), data.worktreeId ?? '']
    .filter((item) => item.length > 0)
    .join(' · ')
  const duration = isFiniteDuration(data.durationMs) ? formatDuration(data.durationMs) : ''
  const approve = data.status === 'awaiting_gate' ? actions.onApproveGate : undefined
  const reworkable = data.status === 'completed' || data.status === 'failed'
  const rework = data.hasLoopEdge === true && reworkable ? actions.onRequestRework : undefined
  const healthLabel = t('triad.health.missingAgent', 'Not detected')
  const healthTitle = t(
    'triad.health.missingAgentTooltip',
    'This agent CLI is not detected on this machine.'
  )
  const cls = cn(
    NODE_BASE,
    tone.border,
    selected && 'ring-2 ring-triad-focus',
    data.status === 'running' && 'triad-node-running'
  )
  return (
    <div className={cls} title={statusLabel(t, data.status)}>
      <Handle type="target" position={Position.Left} style={HANDLE_STYLE} />
      <div className="flex flex-wrap items-center gap-1.5">
        <span className={cn(DOT, tone.dot)} aria-hidden="true" />
        <span className={TITLE}>{data.label}</span>
        <span className={STATUS_BADGE}>{statusLabel(t, data.status)}</span>
        {duration ? <span className={DURATION}>{duration}</span> : null}
        {data.loopCount > 0 ? (
          <span className={LOOP_BADGE} title={t('triad.flow.loopCount', 'Loop iterations')}>
            <RotateCcw aria-hidden="true" className="size-3" />
            {data.loopCount}
          </span>
        ) : null}
        {data.diffSummary?.available === true && data.diffSummary.fileCount > 0 ? (
          <TriadDiffBadge diffSummary={data.diffSummary} />
        ) : null}
        <span className="orca-triad-flow-nodrag orca-triad-flow-nopan ml-auto inline-flex shrink-0">
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={t('triad.flow.nodeSettings', 'Node settings')}
            title={t('triad.flow.nodeSettings', 'Node settings')}
            onClick={(event) => {
              event.stopPropagation()
              actions.onInspectNode?.(id)
            }}
          >
            <Settings2 aria-hidden="true" />
          </Button>
        </span>
      </div>
      {roleLine.length > 0 || data.agentHealth === 'missing' ? (
        <div className={ROLE_CLASS}>
          {roleLine}
          {data.agentHealth === 'missing' ? (
            <span className={HEALTH_BADGE} title={healthTitle}>
              <AlertTriangle aria-hidden="true" className="size-3" />
              {healthLabel}
            </span>
          ) : null}
        </div>
      ) : null}
      {data.interactionMode === 'plan' || data.permissionMode !== undefined ? (
        <div className="mt-1 flex flex-wrap items-center gap-1">
          {data.interactionMode === 'plan' ? (
            <Badge variant="compactOutline">{t('triad.interaction.planBadge', 'Plan')}</Badge>
          ) : null}
          {data.permissionMode === undefined ? null : (
            <Badge variant="compactOutline">{permissionBadgeLabel(t, data.permissionMode)}</Badge>
          )}
        </div>
      ) : null}
      {meta.length > 0 ? <div className={META_CLASS}>{meta}</div> : null}
      {worktree.length > 0 ? <div className={WORKTREE_CLASS}>{worktree}</div> : null}
      {data.summary ? <div className={SUMMARY_CLASS}>{data.summary}</div> : null}
      {approve === undefined && rework === undefined ? null : (
        <div className={ACTION_ROW}>
          {approve === undefined ? null : (
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={actions.busy}
              onClick={(event) => {
                event.stopPropagation()
                approve(id)
              }}
            >
              <Check aria-hidden="true" />
              {t('triad.flow.approveGate', 'Approve gate')}
            </Button>
          )}
          {rework === undefined ? null : (
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={actions.busy}
              onClick={(event) => {
                event.stopPropagation()
                rework(id)
              }}
            >
              <Undo2 aria-hidden="true" />
              {t('triad.flow.requestRework', 'Request rework')}
            </Button>
          )}
        </div>
      )}
      <Handle type="source" position={Position.Right} style={HANDLE_STYLE} />
    </div>
  )
}

export function presetCopy(t: Translate): Record<TriadRolePresetId, TriadRolePresetCopy> {
  return {
    planner: {
      label: t('triad.presets.plannerLabel', 'Planner'),
      roleLabel: t('triad.presets.plannerRole', 'Coordinator'),
      promptTemplate: t(
        'triad.presets.plannerPrompt',
        'Break the goal into clear steps, assign owners, and list acceptance checks before execution.'
      )
    },
    executor: {
      label: t('triad.presets.executorLabel', 'Executor'),
      roleLabel: t('triad.presets.executorRole', 'Executor'),
      promptTemplate: t(
        'triad.presets.executorPrompt',
        'Implement the assigned steps in your worktree, then report changed files and how you verified them.'
      )
    },
    redteam: {
      label: t('triad.presets.redteamLabel', 'Red Team'),
      roleLabel: t('triad.presets.redteamRole', 'Advisor'),
      promptTemplate: t(
        'triad.presets.redteamPrompt',
        'Challenge the plan and implementation: list the weakest assumptions, concrete risks, and missing tests. End with [VERDICT: APPROVE] or [VERDICT: REJECT] and mark blocking issues as [P0].'
      )
    },
    auditor: {
      label: t('triad.presets.auditorLabel', 'Auditor'),
      roleLabel: t('triad.presets.auditorRole', 'Advisor'),
      promptTemplate: t(
        'triad.presets.auditorPrompt',
        'Audit the final result against the acceptance checks and summarize residual risks. End with [VERDICT: APPROVE] or [VERDICT: REJECT] and mark blocking issues as [P0].'
      )
    }
  }
}
