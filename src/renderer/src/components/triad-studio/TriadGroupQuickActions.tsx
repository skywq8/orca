import { ArrowRightLeft, MessageSquareText, ShieldAlert, ShieldCheck } from 'lucide-react'
import { Suspense, useState } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useShallow } from '@/store/shallow'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTriadGroupStore } from '@/store/triad-studio/triad-group-store'
import { useTriadStudioStore } from '@/store/triad-studio/triad-studio-store'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import type { AgentSessionContinuationRequest } from '../../../../shared/agent-session/conversation-context/agent-session-continuation'
import type {
  TriadGroupRecord,
  TriadGroupStatus,
  TriadScopeAuditResult
} from '../../../../shared/triad-studio/triad-group-contract'
import { LazyContinuationDialog } from './triad-display-labels'
import { resolveTriadNodeAgentLabel } from './triad-flow-mapper'
import type { TriadProjectOption } from './triad-studio-selectors'

export const TRIAD_GROUP_STATUS_DOT: Record<TriadGroupStatus, string> = {
  draft: 'bg-triad-text-3',
  queued: 'bg-triad-text-3',
  running: 'animate-pulse bg-triad-beam motion-reduce:animate-none',
  awaiting_gate: 'bg-triad-beam',
  completed: 'bg-triad-signal',
  merged: 'bg-triad-signal',
  failed: 'bg-triad-ember',
  circuit_broken: 'bg-triad-danger'
}

export function useTriadGroupActions() {
  return useTriadGroupStore(
    useShallow((s) => ({
      setCap: s.setConcurrencyCap,
      select: s.selectGroup,
      load: s.loadGroups,
      refreshDiffs: s.refreshGroupDiffs,
      create: s.createGroup,
      start: s.startGroup,
      cancel: s.cancelGroup,
      remove: s.deleteGroup,
      audit: s.auditGroupScope
    }))
  )
}

export function formatTriadGroupAudit(t: Translate, audit: TriadScopeAuditResult): string {
  if (audit.blockedSecrets.length > 0) {
    return t('triad.groups.scopeBlocked', 'Blocked secrets: {{count}}', {
      count: audit.blockedSecrets.length
    })
  }
  if (audit.outOfScope.length > 0) {
    return t('triad.groups.scopeOutOfScope', 'Out of scope: {{count}}', {
      count: audit.outOfScope.length
    })
  }
  return t('triad.groups.scopeClean', 'Scope clean ({{count}})', { count: audit.inScope.length })
}

export type TriadGroupQuickActionsProps = {
  project: TriadProjectOption | null
  activeWorktreeId: string | null
  activeGoal: string
  activeAgent: string | null
  onPromoteToDiscuss?: () => void
  onSessionStarted?: () => void
}

function buildReviewContext(
  goal: string,
  group: TriadGroupRecord | null,
  isRedTeam: boolean
): string {
  const header = isRedTeam
    ? 'Perform an adversarial /cross-review of the current worktree diff. Return at most 5 findings tagged [P0]/[P1]/[P2] with exact file:line evidence. Do not rubber-stamp.'
    : 'Continue this Triad Studio task cleanly from the current worktree state and verify with targeted checks.'
  const parts = [header]
  if (group) {
    parts.push(`Demand group: ${group.title} (${group.tier})`)
  }
  if (goal.trim()) {
    parts.push(`Goal: ${goal.trim()}`)
  }
  if (group?.allowedPaths?.length) {
    parts.push(`Allowed paths: ${group.allowedPaths.join(', ')}`)
  }
  return parts.join('\n')
}

export function TriadGroupQuickActions(props: TriadGroupQuickActionsProps): React.JSX.Element {
  const { project, activeWorktreeId, activeGoal, activeAgent } = props
  const { onPromoteToDiscuss, onSessionStarted } = props
  const t = useTranslate()
  const [dialogRequest, setDialogRequest] = useState<AgentSessionContinuationRequest | null>(null)
  const [hint, setHint] = useState<string | null>(null)
  const roles = useTriadStudioStore((s) => s.snapshot?.config.roles)
  const worktreesByRepo = useAppStoreKey('worktreesByRepo')
  const groups = useTriadGroupStore((s) => s.groups)
  const selectedGroupId = useTriadGroupStore((s) => s.selectedGroupId)
  const auditScope = useTriadGroupStore((s) => s.auditGroupScope)
  const audits = useTriadGroupStore((s) => s.scopeAuditsByGroupId)
  const activeGroup = groups.find((item) => item.id === selectedGroupId) ?? null
  const audit = activeGroup ? audits[activeGroup.id] : undefined
  const worktreeId = activeGroup?.pinnedWorktreeId ?? activeWorktreeId
  const effectiveGoal = activeGoal.trim() || activeGroup?.goal || ''
  const resolvedWtPath =
    worktreeId && project
      ? (worktreesByRepo[project.id]?.find((w) => w.id === worktreeId)?.path ?? project.path)
      : (project?.path ?? '')

  const openContinuation = (avoidSourceAgent: boolean): void => {
    if (!worktreeId || !project) {
      setHint(
        t('triad.quickActions.noWorktree', 'Run or select a group with an active worktree first.')
      )
      return
    }
    setHint(null)
    const resolved = resolveTriadNodeAgentLabel(activeAgent ?? undefined, roles)
    const sourceAgent = resolved && isTuiAgent(resolved) ? resolved : null
    setDialogRequest({
      worktreeId,
      workspacePath: resolvedWtPath,
      launchSource: 'orchestration',
      avoidSourceAgent,
      source: {
        sourceAgent,
        sourceKind: 'chat',
        capturedText: buildReviewContext(effectiveGoal, activeGroup, avoidSourceAgent),
        sourceLabel: activeGroup?.title ?? project.label
      }
    })
  }

  return (
    <div
      data-triad-quick-actions=""
      className="flex flex-wrap items-center gap-1.5 rounded-md border border-triad-border bg-triad-panel-field px-2.5 py-1.5 text-2xs"
    >
      <span className="font-medium text-triad-text-2">
        {t('triad.quickActions.label', 'Workflow actions')}
      </span>
      {onPromoteToDiscuss ? (
        <Button type="button" size="xs" variant="ghost" onClick={onPromoteToDiscuss}>
          <MessageSquareText className="size-3" />
          {t('triad.quickActions.discuss', '/discuss Align')}
        </Button>
      ) : null}
      <Button type="button" size="xs" variant="outline" onClick={() => openContinuation(true)}>
        <ShieldAlert className="size-3" />
        {t('triad.quickActions.crossReview', '/cross-review Red Team')}
      </Button>
      <Button type="button" size="xs" variant="outline" onClick={() => openContinuation(false)}>
        <ArrowRightLeft className="size-3" />
        {t('triad.quickActions.handoff', 'Cross-model handoff')}
      </Button>
      {activeGroup ? (
        <Button
          type="button"
          size="xs"
          variant="ghost"
          onClick={() => {
            setHint(null)
            void auditScope(activeGroup.id)
          }}
        >
          <ShieldCheck className="size-3" />
          {t('triad.quickActions.scopeCheck', 'Scope & secret check')}
        </Button>
      ) : null}
      {audit ? (
        <span className={audit.ok ? 'ml-auto text-triad-signal' : 'ml-auto text-triad-danger'}>
          {formatTriadGroupAudit(t, audit)}
        </span>
      ) : hint ? (
        <span role="status" className="ml-auto text-triad-ember">
          {hint}
        </span>
      ) : null}
      {dialogRequest ? (
        <Suspense fallback={null}>
          <LazyContinuationDialog
            open
            request={dialogRequest}
            onOpenChange={(open) => {
              if (!open) {
                setDialogRequest(null)
              }
            }}
            onStarted={() => {
              setDialogRequest(null)
              onSessionStarted?.()
            }}
          />
        </Suspense>
      ) : null}
    </div>
  )
}
