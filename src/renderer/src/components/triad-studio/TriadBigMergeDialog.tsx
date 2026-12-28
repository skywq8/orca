import { Check, Copy, ExternalLink, GitMerge, SearchCheck, ShieldAlert } from 'lucide-react'
import { Suspense, useState } from 'react'
import { ConflictSummaryCard } from '@/components/right-sidebar/source-control/listing/conflict-status-cards'
import { BaseRefPicker } from '@/components/source-control/BaseRefPicker'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import * as Dlg from '@/components/ui/dialog'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useShallow } from '@/store/shallow'
import { useTriadMergeStore } from '@/store/triad-studio/triad-merge-store'
import { useTriadStudioStore } from '@/store/triad-studio/triad-studio-store'
import type { AgentSessionContinuationRequest } from '../../../../shared/agent-session/conversation-context/agent-session-continuation'
import { buildResolveConflictsPrompt } from '../../../../shared/source-control/recovery/source-control-conflict-prompts'
import type { TriadGroupRecord } from '../../../../shared/triad-studio/triad-group-contract'
import type * as mc from '../../../../shared/triad-studio/triad-merge-contract'
import { LazyContinuationDialog } from './triad-display-labels'
import type { TriadProjectOption } from './triad-studio-selectors'

export type TriadBigMergeDialogProps = {
  open: boolean
  project: TriadProjectOption
  groups: readonly TriadGroupRecord[]
  onOpenChange: (open: boolean) => void
  onMerged?: () => void
}

const BOX = 'rounded-md border border-triad-border bg-triad-panel-field'
const ROW = `flex cursor-pointer items-start gap-2 p-2 text-2xs ${BOX}`
const ALERT = 'rounded-md border border-triad-ember/60 p-2 text-2xs text-triad-danger'
const OK_BOX =
  'space-y-2 rounded-md border border-triad-signal/40 bg-triad-panel-field p-2.5 text-2xs'
const PRE =
  'max-h-48 overflow-auto rounded border border-triad-border bg-triad-bg p-2 whitespace-pre-wrap text-triad-text-1 scrollbar-sleek'

function makeContReq(
  s: mc.TriadMergeSessionState,
  mode: 'conflicts' | 'audit'
): AgentSessionContinuationRequest {
  const capturedText =
    mode === 'conflicts'
      ? buildResolveConflictsPrompt({
          conflictOperation: 'merge',
          entries: s.conflictedFiles,
          worktreePath: s.integrationWorktreePath
        })
      : `Final heterogeneous /cross-review for ${s.integrationBranch} (${s.baseRef}).\n\n${s.handoffMarkdown ?? ''}`
  return {
    worktreeId: s.integrationWorktreeId,
    workspacePath: s.integrationWorktreePath,
    launchSource: 'orchestration',
    avoidSourceAgent: mode === 'audit',
    source: {
      sourceAgent: null,
      sourceKind: 'chat',
      capturedText,
      sourceLabel: s.integrationBranch
    }
  }
}

function PreviewBadges({ t, pre }: { t: Translate; pre: mc.TriadMergePreviewGroupItem }) {
  const sec = pre.blockedSecrets.join(', ')
  const conf = pre.conflictFiles.join(', ')
  const cls = sec ? 'text-triad-danger' : conf ? 'text-triad-ember' : 'text-triad-signal'
  const msg = sec
    ? t('triad.bigMerge.previewSecrets', 'Blocked secrets: {{files}}', { files: sec })
    : conf
      ? t('triad.bigMerge.previewConflicts', 'Predicted conflicts: {{files}}', { files: conf })
      : t('triad.bigMerge.previewClean', 'Clean')
  const dirty = pre.dirtyFiles.length
  return (
    <div className="flex flex-wrap gap-2">
      <span className={cls}>{msg}</span>
      {dirty > 0 && (
        <span className="text-triad-text-3">
          {t('triad.bigMerge.previewDirty', '{{count}} uncommitted', { count: dirty })}
        </span>
      )}
    </div>
  )
}

export function TriadBigMergeDialog(props: TriadBigMergeDialogProps): React.JSX.Element {
  const { open, project, groups, onOpenChange, onMerged } = props
  const t = useTranslate()
  const eligible = groups.filter((g) => Boolean(g.pinnedWorktreeId) && g.status !== 'merged')
  const [sel, setSel] = useState<string[]>(() => eligible.map((g) => g.id))
  const [ref, setRef] = useState<string | undefined>(undefined)
  const [snap, setSnap] = useState(true)
  const [copied, setCopied] = useState(false)
  const [copyErr, setCopyErr] = useState(false)
  const [navErr, setNavErr] = useState<string | null>(null)
  const [lastPreKey, setLastPreKey] = useState<string | null>(null)
  const [contReq, setContReq] = useState<AgentSessionContinuationRequest | null>(null)
  const setTriadModeOpen = useTriadStudioStore((s) => s.setTriadModeOpen)
  const m = useTriadMergeStore(
    useShallow((s) => ({
      pre: s.preview,
      ses: s.session,
      busy: s.busyAction,
      err: s.error,
      runPre: s.previewBigMerge,
      runExec: s.executeBigMerge,
      runDone: s.completeBigMerge,
      runAb: s.abortBigMerge,
      reset: s.resetMergeState
    }))
  )

  const preKey = `${[...sel].sort().join(',')}|${ref ?? ''}`
  const openInOrca = async (worktreeId: string): Promise<void> => {
    const res = await window.api?.triad?.openInOrca({ worktreeId })
    if (res?.ok) {
      setNavErr(null)
      onOpenChange(false)
      setTriadModeOpen(false)
    } else {
      setNavErr(
        res?.message ?? t('triad.web.desktopOnly', 'Triad Mode requires the Orca desktop app.')
      )
    }
  }
  const onDlgChange = (next: boolean): void => {
    if (!next) {
      m.reset()
    }
    onOpenChange(next)
  }
  const onPre = () => {
    setLastPreKey(preKey)
    void m.runPre({ projectId: project.id, groupIds: sel, ...(ref && { baseRef: ref }) })
  }
  const onExec = () =>
    void m
      .runExec({
        projectId: project.id,
        groupIds: sel,
        snapshotDirtyGroups: snap,
        ...(ref && { baseRef: ref })
      })
      .then((r) => {
        if (r?.status === 'merged') {
          setSel([])
          onMerged?.()
        }
      })
  const onDone = () => {
    const s = m.ses
    if (!s) {
      return
    }
    void m
      .runDone({
        projectId: s.projectId,
        integrationWorktreeId: s.integrationWorktreeId,
        integrationBranch: s.integrationBranch,
        baseRef: s.baseRef,
        mergedGroupIds: s.mergedGroupIds,
        remainingGroupIds: s.remainingGroupIds,
        ...(s.conflictedGroupId && { conflictedGroupId: s.conflictedGroupId }),
        snapshotDirtyGroups: snap
      })
      .then((r) => {
        if (r?.status === 'merged') {
          setSel([])
          onMerged?.()
        }
      })
  }
  const onAb = () => {
    const s = m.ses
    if (s) {
      void m.runAb({
        projectId: s.projectId,
        integrationWorktreeId: s.integrationWorktreeId,
        removeWorktree: true
      })
    }
  }
  const onCopy = () => {
    if (!m.ses?.handoffMarkdown) {
      return
    }
    void navigator.clipboard.writeText(m.ses.handoffMarkdown).then(
      () => {
        setCopyErr(false)
        setCopied(true)
      },
      () => {
        setCopied(false)
        setCopyErr(true)
      }
    )
  }

  const freshPre = lastPreKey === preKey ? m.pre : null
  const preMap = new Map((freshPre?.groups ?? []).map((i) => [i.groupId, i]))
  const busy = m.busy !== null
  const ses = m.ses
  const locked = busy || ses?.status === 'conflicted' || ses?.status === 'merged'
  const blocked = (freshPre?.blockedSecretCount ?? 0) > 0
  const workTxt = t('triad.bigMerge.working', 'Working...')
  const descTxt = t(
    'triad.bigMerge.description',
    'Creates a fresh integration worktree without touching your current main checkout. Secrets (.env / keys) are always hard-blocked.'
  )
  const snapTxt = t(
    'triad.bigMerge.snapshotDirty',
    'Auto-snapshot clean uncommitted files per group before merge'
  )
  const emptyTxt = t(
    'triad.bigMerge.noEligibleGroups',
    'No demand groups with an isolated worktree yet.'
  )
  const copyTxt = copied
    ? t('triad.bigMerge.copiedHandoff', 'Copied')
    : t('triad.bigMerge.copyHandoff', 'Copy handoff')
  const openSes = () => ses && void openInOrca(ses.integrationWorktreeId)
  const onResolve = () => ses && setContReq(makeContReq(ses, 'conflicts'))
  const onAudit = () => ses && setContReq(makeContReq(ses, 'audit'))
  const preBtn =
    m.busy === 'preview'
      ? workTxt
      : t('triad.bigMerge.previewBtn', 'Dry-run conflicts (merge-tree)')
  const execBtn =
    m.busy === 'execute'
      ? workTxt
      : t('triad.bigMerge.executeBtn', 'Create integration branch & merge')
  const noSel = locked || sel.length === 0

  return (
    <>
      <Dlg.Dialog open={open} onOpenChange={onDlgChange}>
        <Dlg.DialogContent size="list" scrollable data-triad-big-merge-dialog="">
          <Dlg.DialogHeader>
            <Dlg.DialogTitle>
              <span className="inline-flex items-center gap-2">
                <GitMerge className="size-4" />
                {t('triad.bigMerge.title', 'Clean Integration Big Merge')}
              </span>
            </Dlg.DialogTitle>
            <Dlg.DialogDescription>{descTxt}</Dlg.DialogDescription>
          </Dlg.DialogHeader>

          <div className="space-y-3">
            <div className={`space-y-2 p-2.5 ${BOX}`}>
              <div className="text-2xs font-medium text-triad-text-2">
                {t('triad.bigMerge.baseRefLabel', 'Target base branch')}
              </div>
              <BaseRefPicker
                repoId={project.id}
                currentBaseRef={ref}
                onSelect={setRef}
                onUsePrimary={() => setRef(undefined)}
              />
            </div>

            {ses?.status === 'merged' ? null : (
              <div className="space-y-1.5">
                <div className="text-2xs font-medium text-triad-text-2">
                  {t('triad.bigMerge.selectGroups', 'Demand groups to merge')}
                </div>
                {eligible.length === 0 ? (
                  <p className="rounded-md border border-dashed border-triad-border p-3 text-2xs text-triad-text-3">
                    {emptyTxt}
                  </p>
                ) : (
                  <div className="max-h-44 space-y-1.5 overflow-y-auto scrollbar-sleek">
                    {eligible.map((item) => {
                      const pre = preMap.get(item.id)
                      const onCheck = (v: boolean | 'indeterminate') =>
                        setSel((p) =>
                          v === true
                            ? [...new Set([...p, item.id])]
                            : p.filter((x) => x !== item.id)
                        )
                      return (
                        <label key={item.id} data-triad-merge-group-row={item.id} className={ROW}>
                          <Checkbox
                            size="sm"
                            checked={sel.includes(item.id)}
                            disabled={locked}
                            onCheckedChange={onCheck}
                          />
                          <div className="min-w-0 flex-1 space-y-0.5">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate font-medium text-triad-text-1">
                                {item.title}
                              </span>
                              <span className="shrink-0 rounded bg-triad-bg px-1 text-triad-text-3">
                                {item.tier.slice(0, 2).toUpperCase()}
                              </span>
                            </div>
                            {item.branchName && (
                              <div className="truncate text-triad-text-3">{item.branchName}</div>
                            )}
                            {pre ? <PreviewBadges t={t} pre={pre} /> : null}
                          </div>
                        </label>
                      )
                    })}
                  </div>
                )}
              </div>
            )}

            <label className="flex cursor-pointer items-center gap-2 text-2xs text-triad-text-2">
              <Checkbox
                size="sm"
                checked={snap}
                disabled={busy || ses?.status === 'merged'}
                onCheckedChange={(v) => setSnap(v === true)}
              />
              <span>{snapTxt}</span>
            </label>

            {(m.err ?? navErr) && (
              <p role="alert" className={ALERT}>
                {m.err ?? navErr}
              </p>
            )}

            {ses?.status === 'conflicted' && (
              <div data-triad-merge-conflict-box="" className="space-y-2">
                <ConflictSummaryCard
                  unresolvedCount={ses.conflictedFiles.length}
                  sourceControlAiActionsVisible
                  isRecoveryBusy={busy}
                  onResolveWithAI={onResolve}
                  onReview={openSes}
                />
                <div className="flex flex-wrap gap-2">
                  <Button type="button" size="xs" disabled={busy} onClick={onDone}>
                    {t('triad.bigMerge.completeBtn', 'Verify & continue merge')}
                  </Button>
                  <Button type="button" size="xs" variant="outline" disabled={busy} onClick={onAb}>
                    {t('triad.bigMerge.abortBtn', 'Abort safely')}
                  </Button>
                </div>
              </div>
            )}

            {ses?.status === 'merged' && (
              <div data-triad-merge-success-box="" className={OK_BOX}>
                <div className="font-medium text-triad-signal">
                  {t('triad.bigMerge.mergedBanner', 'Merged into {{branch}}', {
                    branch: ses.integrationBranch
                  })}
                </div>
                {ses.handoffMarkdown && (
                  <>
                    <div className="text-triad-text-3">
                      {t('triad.bigMerge.handoffLabel', 'Handoff summary (<=20 lines)')}
                    </div>
                    <pre className={PRE}>{ses.handoffMarkdown}</pre>
                  </>
                )}
                <div className="flex flex-wrap gap-1.5">
                  <Button type="button" size="xs" variant="outline" onClick={onCopy}>
                    {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
                    {copyTxt}
                  </Button>
                  <Button type="button" size="xs" variant="outline" onClick={openSes}>
                    <ExternalLink className="size-3" />
                    {t('triad.bigMerge.openIntegration', 'Open in Orca')}
                  </Button>
                  <Button type="button" size="xs" variant="secondary" onClick={onAudit}>
                    <ShieldAlert className="size-3" />
                    {t('triad.bigMerge.finalAudit', 'Final /cross-review')}
                  </Button>
                </div>
                {copyErr && (
                  <p role="alert" className="text-triad-danger">
                    {t('triad.bigMerge.copyFailed', 'Failed to copy handoff summary.')}
                  </p>
                )}
                {ses.warnings && ses.warnings.length > 0 && (
                  <div role="alert" className="space-y-0.5 text-triad-ember">
                    {ses.warnings.map((warn) => (
                      <p key={warn}>{warn}</p>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          <Dlg.DialogFooter>
            <Button type="button" size="sm" variant="outline" disabled={noSel} onClick={onPre}>
              <SearchCheck className="size-3.5" />
              {preBtn}
            </Button>
            <Button type="button" size="sm" disabled={noSel || blocked} onClick={onExec}>
              <GitMerge className="size-3.5" />
              {execBtn}
            </Button>
          </Dlg.DialogFooter>
        </Dlg.DialogContent>
      </Dlg.Dialog>

      {contReq && (
        <Suspense fallback={null}>
          <LazyContinuationDialog
            open
            request={contReq}
            onOpenChange={(n) => !n && setContReq(null)}
            onStarted={() => setContReq(null)}
          />
        </Suspense>
      )}
    </>
  )
}
