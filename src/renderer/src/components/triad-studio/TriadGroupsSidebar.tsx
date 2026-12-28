import { GitMerge, Play, ShieldCheck, Square, Trash2 } from 'lucide-react'
import { Suspense, useEffect, useState } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useShallow } from '@/store/shallow'
import { useTriadGroupStore } from '@/store/triad-studio/triad-group-store'
import type {
  TriadGroupRecord,
  TriadGroupTier
} from '../../../../shared/triad-studio/triad-group-contract'
import * as qa from './TriadGroupQuickActions'
import type { TriadProjectOption } from './triad-studio-selectors'

const CAPS = [1, 2, 3, 4, 5, 6] as const

const TriadBigMergeDialog = lazyWithRetry(
  () => import('./TriadBigMergeDialog').then((m) => ({ default: m.TriadBigMergeDialog })),
  { reloadKey: 'triad-big-merge-dialog' }
)

export type TriadGroupsSidebarProps = {
  project: TriadProjectOption | null
  onSelectGroupRecord?: (group: TriadGroupRecord) => void
}

export function TriadGroupsSidebar(props: TriadGroupsSidebarProps): React.JSX.Element {
  const { project, onSelectGroupRecord } = props
  const t = useTranslate()
  const [goal, setGoal] = useState('')
  const [tier, setTier] = useState<TriadGroupTier>('t1-duo')
  const [pathsText, setPathsText] = useState('')
  const [mergeOpen, setMergeOpen] = useState(false)
  const data = useTriadGroupStore(
    useShallow((s) => ({
      groups: s.groups,
      sel: s.selectedGroupId,
      cap: s.concurrencyCap,
      audits: s.scopeAuditsByGroupId,
      diffs: s.diffsByGroupId,
      error: s.error
    }))
  )
  const actions = qa.useTriadGroupActions()
  const { load, refreshDiffs } = actions
  const isFolder = project?.workspaceKind === 'folder'
  useEffect(() => {
    void load(project?.id)
    if (project?.id) {
      void refreshDiffs(project.id)
    }
  }, [load, project?.id, refreshDiffs])

  const tiers: readonly { id: TriadGroupTier; label: string }[] = [
    { id: 't0-solo', label: t('triad.groups.tierT0', 'T0 Solo') },
    { id: 't1-duo', label: t('triad.groups.tierT1', 'T1 Duo') },
    { id: 't2-squad', label: t('triad.groups.tierT2', 'T2 Squad') }
  ]
  const goalHint = t('triad.groups.goalPlaceholder', 'New isolated demand goal...')
  const pathsHint = t(
    'triad.groups.allowedPlaceholder',
    'Allowed paths (optional, comma-separated)'
  )

  const handleCreate = async (): Promise<void> => {
    if (!project || !goal.trim()) {
      return
    }
    const created = await actions.create({
      projectId: project.id,
      goal,
      tier,
      allowedPaths: pathsText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
      isFolderWorkspace: isFolder,
      autoStart: true
    })
    if (created) {
      setGoal('')
      setPathsText('')
      onSelectGroupRecord?.(created)
    }
  }
  const renderCard = (group: TriadGroupRecord) => {
    const active = group.id === data.sel
    const running = group.status === 'running' || group.status === 'awaiting_gate'
    const diff = data.diffs[group.id]
    const audit = data.audits[group.id]
    const wt = group.branchName ?? group.pinnedWorktreeId
    const tone = active
      ? 'border-triad-beam bg-triad-selected'
      : 'border-triad-border bg-triad-panel-field hover:bg-triad-hover'
    return (
      <div
        key={group.id}
        data-triad-group-card={group.id}
        className={cn('space-y-1.5 rounded-md border p-2 text-2xs transition-colors', tone)}
      >
        <button
          type="button"
          className="flex w-full items-center gap-1.5 text-left"
          onClick={() => {
            actions.select(group.id)
            onSelectGroupRecord?.(group)
          }}
        >
          <span
            className={cn('size-2 shrink-0 rounded-full', qa.TRIAD_GROUP_STATUS_DOT[group.status])}
          />
          <span className="min-w-0 flex-1 truncate font-medium text-triad-text-1">
            {group.title}
          </span>
          <span className="shrink-0 rounded bg-triad-bg px-1 text-triad-text-3">
            {group.tier.slice(0, 2).toUpperCase()}
          </span>
        </button>
        {(wt || diff?.available) && (
          <div className="flex flex-wrap items-center gap-1.5 text-triad-text-3">
            {wt && <span className="max-w-36 truncate">{wt}</span>}
            {diff?.available && (
              <span className="tabular-nums">{`+${diff.added} / -${diff.removed}`}</span>
            )}
          </div>
        )}
        {audit && (
          <p className={audit.ok ? 'text-triad-signal' : 'text-triad-danger'}>
            {qa.formatTriadGroupAudit(t, audit)}
          </p>
        )}
        {group.error && (
          <p role="alert" className="break-words text-triad-danger">
            {group.error}
          </p>
        )}
        <div className="flex items-center gap-1">
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={() =>
              void (running ? actions.cancel(group.id) : actions.start(group.id, isFolder))
            }
          >
            {running ? <Square className="size-3" /> : <Play className="size-3" />}
            {running ? t('triad.groups.cancel', 'Stop') : t('triad.groups.start', 'Run')}
          </Button>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={() => void actions.audit(group.id)}
          >
            <ShieldCheck className="size-3" />
            {t('triad.groups.audit', 'Scope')}
          </Button>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            className="ml-auto"
            aria-label={t('triad.groups.remove', 'Delete')}
            onClick={() => void actions.remove(group.id)}
          >
            <Trash2 className="size-3" />
          </Button>
        </div>
      </div>
    )
  }
  const emptyCls =
    'rounded-md border border-dashed border-triad-border p-3 text-2xs text-triad-text-3'
  const mergeableCount = data.groups.filter(
    (g) => Boolean(g.pinnedWorktreeId) && g.status !== 'merged'
  ).length
  return (
    <div data-triad-groups-sidebar="" className="flex min-h-0 flex-1 flex-col gap-2 px-2 pb-2">
      {project === null ? (
        <p className={emptyCls}>{t('triad.groups.noProject', 'Select a project above first.')}</p>
      ) : (
        <div className="space-y-1.5 rounded-md border border-triad-border bg-triad-panel-field p-2">
          <Textarea
            rows={2}
            className="resize-none"
            value={goal}
            aria-label={goalHint}
            placeholder={goalHint}
            onChange={(e) => setGoal(e.target.value)}
          />
          <div className="flex items-center gap-1">
            {tiers.map((item) => (
              <Button
                key={item.id}
                type="button"
                size="xs"
                className="flex-1"
                variant={tier === item.id ? 'secondary' : 'ghost'}
                aria-pressed={tier === item.id}
                onClick={() => setTier(item.id)}
              >
                {item.label}
              </Button>
            ))}
          </div>
          <Input
            density="compact"
            value={pathsText}
            aria-label={pathsHint}
            placeholder={pathsHint}
            onChange={(e) => setPathsText(e.target.value)}
          />
          <div className="flex items-center justify-between gap-1 text-2xs text-triad-text-3">
            {isFolder ? (
              <span className="text-triad-ember">
                {t('triad.groups.folderLocked', 'Folder project locked to 1')}
              </span>
            ) : (
              <>
                <span>{t('triad.groups.concurrency', 'Max parallel')}</span>
                <div className="inline-flex gap-0.5">
                  {CAPS.map((n) => (
                    <Button
                      key={n}
                      type="button"
                      size="icon-xs"
                      variant={data.cap === n ? 'secondary' : 'ghost'}
                      aria-pressed={data.cap === n}
                      onClick={() => actions.setCap(n)}
                    >
                      {n}
                    </Button>
                  ))}
                </div>
              </>
            )}
          </div>
          <Button
            type="button"
            size="xs"
            className="w-full"
            disabled={!goal.trim()}
            onClick={() => void handleCreate()}
          >
            {t('triad.groups.createAndRun', 'New & isolate run')}
          </Button>
          <Button
            type="button"
            size="xs"
            variant="outline"
            className="w-full"
            data-triad-big-merge-btn=""
            disabled={isFolder || mergeableCount === 0}
            title={
              isFolder
                ? t('triad.bigMerge.folderDisabledHint', 'Big merge requires a Git repository')
                : undefined
            }
            onClick={() => setMergeOpen(true)}
          >
            <GitMerge className="size-3" />
            {t('triad.bigMerge.openButton', 'Big merge ({{count}})', { count: mergeableCount })}
          </Button>
        </div>
      )}
      {data.error && (
        <p
          role="alert"
          className="rounded-md border border-triad-ember/60 p-2 text-2xs text-triad-danger"
        >
          {data.error}
        </p>
      )}
      <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto scrollbar-sleek">
        {data.groups.length === 0 ? (
          <p className={emptyCls}>
            {t(
              'triad.groups.empty',
              'No demand groups yet. Create one above to run in an isolated worktree.'
            )}
          </p>
        ) : (
          data.groups.map(renderCard)
        )}
      </div>
      {mergeOpen && project && !isFolder ? (
        <Suspense fallback={null}>
          <TriadBigMergeDialog
            open
            project={project}
            groups={data.groups}
            onOpenChange={setMergeOpen}
            onMerged={() => {
              void load(project.id)
              void refreshDiffs(project.id)
            }}
          />
        </Suspense>
      ) : null}
    </div>
  )
}
