import { useEffect, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { useClipboardTextCopyFeedback } from '@/hooks/clipboard/use-clipboard-text-copy-feedback'
import { useTranslate } from '@/i18n/use-translate'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import {
  deriveTriadAutonomyControlState,
  type TriadAutonomyControlState,
  useTriadAutonomyStore
} from '@/store/triad-studio/triad-autonomy-store'
import { useTriadPhase2Store } from '@/store/triad-studio/triad-phase2-store'
import type { TriadAutonomyStatusSnapshot } from '../../../../shared/triad-studio/triad-autonomy-channels'
import type { TriadProjectOption } from './triad-studio-selectors'

const MODES: readonly ('evidence' | 'brainstorm')[] = ['evidence', 'brainstorm']
const POLL_MS = 500
const HEADING = 'text-xs font-semibold tracking-wide text-triad-text-1'
const CARD = 'space-y-2 rounded-md border border-triad-border bg-triad-panel-field p-2'
const EMPTY = 'rounded-md border border-dashed border-triad-border p-2 text-2xs text-triad-text-3'
const MUTED = 'text-2xs text-triad-text-3'
const ERROR = 'rounded-md border border-triad-ember/60 p-2 text-2xs text-triad-danger'
const PRE =
  'max-h-40 overflow-auto rounded-md border border-triad-border bg-triad-panel-field p-2 font-mono text-2xs break-words whitespace-pre-wrap text-triad-text-2'

export type TriadAutonomyPanelProps = {
  project: TriadProjectOption | null
  detectedAgents: readonly string[]
}

function TriadAutonomySnapshotSection(props: {
  snapshot: TriadAutonomyStatusSnapshot
  controls: TriadAutonomyControlState
  starting: boolean
  liveOutput: string
}): React.JSX.Element {
  const { snapshot, controls, starting, liveOutput } = props
  const t = useTranslate()
  const startingStale = starting && snapshot.status !== 'running'
  const pitfalls = startingStale ? [] : snapshot.pitfallCandidates
  const markdown = pitfalls
    .map((card) => `### ${card.summary}\n\n${card.evidence}\n\n- Fingerprint: ${card.fingerprint}`)
    .join('\n\n')
  const { copyText, status: copyStatus } = useClipboardTextCopyFeedback(markdown)
  const statusLabels: Record<TriadAutonomyStatusSnapshot['status'], string> = {
    idle: t('triad.autonomy.statusIdle', 'Idle'),
    running: t('triad.autonomy.statusRunning', 'Running'),
    completed: t('triad.autonomy.statusCompleted', 'Completed'),
    stopped: t('triad.autonomy.statusStopped', 'Stopped'),
    failed: t('triad.autonomy.statusFailed', 'Failed')
  }
  const activeOutput = startingStale ? '' : liveOutput
  const detailText = startingStale ? null : snapshot.detail

  return (
    <section className={CARD} aria-label={t('triad.autonomy.snapshot', 'Current run')}>
      <div className="flex items-center justify-between gap-2">
        <h3 className={HEADING}>{t('triad.autonomy.snapshot', 'Current run')}</h3>
        <div className="flex items-center gap-1">
          {controls.pausePending ? (
            <Badge variant="compactOutline">
              {t('triad.autonomy.pausePending', 'Pause requested')}
            </Badge>
          ) : null}
          <Badge variant="compactOutline">{statusLabels[controls.displayStatus]}</Badge>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-1 text-2xs text-triad-text-2">
        <p className="truncate">{`${t('triad.autonomy.tier', 'Tier')}: ${startingStale ? '-' : (snapshot.tier ?? '-')}`}</p>
        <p className="truncate">{`${t('triad.autonomy.stopReason', 'Stop reason')}: ${startingStale ? '-' : (snapshot.stopReason ?? '-')}`}</p>
        <p className="truncate">{`${t('triad.autonomy.rounds', 'Rounds')}: ${startingStale ? 0 : snapshot.completedRounds}`}</p>
        <p className="truncate">{`${t('triad.autonomy.agentCalls', 'Agent calls')}: ${startingStale ? 0 : snapshot.totalAgentCalls}`}</p>
        <p className="truncate">{`${t('triad.autonomy.integrationBranch', 'Integration branch')}: ${startingStale ? '-' : (snapshot.integrationBranch ?? '-')}`}</p>
        <p className="truncate">{`${t('triad.autonomy.refinery', 'Refinery passed')}: ${!startingStale && snapshot.refineryPassed ? t('triad.autonomy.yes', 'Yes') : t('triad.autonomy.no', 'No')}`}</p>
      </div>
      {detailText ? (
        <p data-triad-autonomy-detail="" className={ERROR}>
          {detailText}
        </p>
      ) : null}
      <h3 className={HEADING}>{t('triad.autonomy.liveOutput', 'Live output')}</h3>
      {activeOutput.length > 0 ? (
        <div data-triad-autonomy-live="" className={PRE}>
          {activeOutput}
        </div>
      ) : (
        <p className={MUTED}>{t('triad.autonomy.noLiveOutput', 'No live output yet.')}</p>
      )}
      <div className="flex items-center justify-between gap-2">
        <h3 className={HEADING}>{t('triad.autonomy.pitfalls', 'Pitfall candidates')}</h3>
        {markdown.length > 0 ? (
          <Button type="button" size="xs" variant="outline" onClick={() => void copyText()}>
            {copyStatus === 'copied'
              ? t('triad.autonomy.copied', 'Copied')
              : t('triad.autonomy.copyPitfalls', 'Copy Markdown')}
          </Button>
        ) : null}
      </div>
      <p className={MUTED}>
        {t(
          'triad.autonomy.pitfallsManualHint',
          'Read-only cards. Copy Markdown for manual review; AGENTS.md is never edited automatically.'
        )}
      </p>
      {pitfalls.length === 0 ? (
        <p className={MUTED}>{t('triad.autonomy.pitfallsEmpty', 'No pitfall candidates yet.')}</p>
      ) : (
        pitfalls.map((card) => (
          <article key={`${card.fingerprint}-${card.summary}`} className={CARD}>
            <p className="text-2xs font-medium text-triad-text-1">{card.summary}</p>
            <p className="text-2xs break-words text-triad-text-2">
              {`${card.evidence} (${card.fingerprint})`}
            </p>
          </article>
        ))
      )}
    </section>
  )
}

export function TriadAutonomyPanel(props: TriadAutonomyPanelProps): React.JSX.Element {
  const { project, detectedAgents } = props
  const t = useTranslate()
  const [goal, setGoal] = useState('')
  const [mode, setMode] = useState<'evidence' | 'brainstorm'>('evidence')
  const [continuous, setContinuous] = useState(false)
  const [parallel, setParallel] = useState(3)
  const sid = project?.id ?? ''
  const snapshot = useTriadAutonomyStore((s) => s.snapshotsByProjectId[sid])
  const starting = useTriadAutonomyStore((s) => Boolean(s.startingByProjectId[sid]))
  const pausing = useTriadAutonomyStore((s) => Boolean(s.pausingByProjectId[sid]))
  const error = useTriadAutonomyStore((s) => s.errorByProjectId[sid] ?? null)
  const refreshStatus = useTriadAutonomyStore((s) => s.refreshStatus)
  const startAutonomy = useTriadAutonomyStore((s) => s.startAutonomy)
  const pauseAutonomy = useTriadAutonomyStore((s) => s.pauseAutonomy)
  const liveOutput = useTriadPhase2Store((s) =>
    snapshot?.runId ? (s.liveDeltas[snapshot.runId] ?? '') : ''
  )
  const controls = deriveTriadAutonomyControlState({ goal, starting, pausing, snapshot })

  useEffect(() => {
    if (sid.length > 0) {
      void refreshStatus(sid, { preserveError: true })
    }
  }, [sid, refreshStatus])

  useEffect(() => {
    if (sid.length === 0 || !controls.isActive) {
      return
    }
    const poll = () => void refreshStatus(sid, { preserveError: true, skipIfBusy: true })
    poll()
    return installWindowVisibilityInterval({ run: poll, intervalMs: POLL_MS })
  }, [sid, controls.isActive, refreshStatus])

  if (!project) {
    return (
      <div data-triad-autonomy-panel="" className="flex min-h-0 flex-1 flex-col px-2 pb-2">
        <p className={EMPTY}>{t('triad.autonomy.noProject', 'Select a project above first.')}</p>
      </div>
    )
  }

  const goalHint = t('triad.autonomy.goalPlaceholder', 'Describe the autonomy goal...')
  const parallelLabel = t('triad.autonomy.parallelLabel', 'Max parallel groups')
  const startAutonomyRun = (): void => {
    const limits = { maxTotalRounds: continuous ? null : 5, maxParallelGroups: parallel }
    void startAutonomy({
      projectId: project.id,
      goal: goal.trim(),
      policy: { mode, limits },
      brainstormAgents: mode === 'brainstorm' ? detectedAgents : undefined
    })
  }

  return (
    <div
      data-triad-autonomy-panel=""
      className="min-h-0 flex-1 space-y-2 overflow-y-auto px-2 pb-3 scrollbar-sleek"
    >
      <div className={CARD}>
        <h2 className={HEADING}>{t('triad.autonomy.title', 'Autonomy cruise')}</h2>
        <Textarea
          rows={2}
          className="resize-none"
          value={goal}
          aria-label={goalHint}
          placeholder={goalHint}
          onChange={(e) => setGoal(e.target.value)}
        />
        <div className="grid grid-cols-2 gap-1">
          {MODES.map((item) => (
            <Button
              key={item}
              size="xs"
              variant={mode === item ? 'secondary' : 'ghost'}
              aria-pressed={mode === item}
              onClick={() => setMode(item)}
            >
              {item === 'evidence'
                ? t('triad.autonomy.modeEvidence', 'Evidence')
                : t('triad.autonomy.modeBrainstorm', 'Brainstorm')}
            </Button>
          ))}
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="text-2xs text-triad-text-2">
            {t('triad.autonomy.continuous', 'Continuous self-drive')}
          </span>
          <Switch checked={continuous} onCheckedChange={setContinuous} />
        </div>
        <p className={MUTED}>
          {t(
            'triad.autonomy.continuousHint',
            'Runs without the 5-round cap; pause and safety gates still stop it.'
          )}
        </p>
        <div className="flex items-center justify-between gap-2">
          <span className="text-2xs text-triad-text-2">{parallelLabel}</span>
          <Select value={String(parallel)} onValueChange={(v) => setParallel(Number(v))}>
            <SelectTrigger size="xs" aria-label={parallelLabel}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="1">1</SelectItem>
              <SelectItem value="2">2</SelectItem>
              <SelectItem value="3">3</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="grid grid-cols-2 gap-1">
          <Button
            type="button"
            size="xs"
            data-triad-autonomy-start=""
            disabled={controls.startDisabled}
            onClick={startAutonomyRun}
          >
            {t('triad.autonomy.start', 'Start autonomy')}
          </Button>
          <Button
            type="button"
            size="xs"
            variant="outline"
            data-triad-autonomy-pause=""
            disabled={controls.pauseDisabled}
            onClick={() => void pauseAutonomy(project.id)}
          >
            {t('triad.autonomy.pause', 'Pause autonomy')}
          </Button>
        </div>
      </div>

      {error ? (
        <p role="alert" className={ERROR}>
          {error}
        </p>
      ) : null}

      {snapshot ? (
        <TriadAutonomySnapshotSection
          snapshot={snapshot}
          controls={controls}
          starting={starting}
          liveOutput={liveOutput}
        />
      ) : (
        <p className={EMPTY}>
          {t('triad.autonomy.empty', 'No autonomy run yet. Set a goal above to start.')}
        </p>
      )}
    </div>
  )
}
