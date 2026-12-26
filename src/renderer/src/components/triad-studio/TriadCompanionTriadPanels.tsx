import { Copy } from 'lucide-react'
import { useState } from 'react'
import CommentMarkdown from '@/components/comment-markdown/CommentMarkdown'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useClipboardTextCopyFeedback } from '@/hooks/clipboard/use-clipboard-text-copy-feedback'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useTriadDagRunStore } from '@/store/triad-studio/triad-dag-run-store'
import { useTriadPhase2Store } from '@/store/triad-studio/triad-phase2-store'
import type { TriadDagTemplate } from '../../../../shared/triad-studio/triad-dag-contract'
import type { TriadStageStatus } from '../../../../shared/triad-studio/triad-types'
import {
  buildTriadArtifactEntries,
  buildTriadTaskEntries,
  type TriadArtifactEntry,
  type TriadTaskEntry
} from './triad-companion-model'
import { buildTriadRunClosureSummary } from './triad-run-closure'

export type TriadCompanionTriadTab = 'sub-agents' | 'artifacts' | 'tasks'

export type TriadCompanionTriadPanelsProps = {
  tab: TriadCompanionTriadTab
  template: TriadDagTemplate
}

const LIST_CLASS = 'flex flex-col gap-2 p-3'
const CARD_CLASS = 'rounded-md border border-triad-border bg-triad-raised p-2.5'
const PREVIEW_CLASS =
  'mt-1.5 max-h-40 overflow-auto rounded-md border border-triad-border bg-triad-panel-field p-2 font-mono text-2xs break-words whitespace-pre-wrap text-triad-text-2'
const EMPTY_CLASS = 'p-4 text-center text-xs text-triad-text-3'

function statusLabel(t: Translate, status: TriadStageStatus): string {
  switch (status) {
    case 'pending':
      return t('triad.status.pending', 'Pending')
    case 'running':
      return t('triad.status.running', 'Running')
    case 'awaiting_gate':
      return t('triad.status.awaitingGate', 'Awaiting approval')
    case 'completed':
      return t('triad.status.completed', 'Completed')
    case 'failed':
      return t('triad.status.failed', 'Failed')
    case 'cancelled':
      return t('triad.status.cancelled', 'Cancelled')
  }
}

function TaskList({
  entries,
  emptyText
}: {
  entries: readonly TriadTaskEntry[]
  emptyText: string
}): React.JSX.Element {
  const t = useTranslate()
  if (entries.length === 0) {
    return (
      <p className={EMPTY_CLASS} data-triad-companion-empty="">
        {emptyText}
      </p>
    )
  }
  return (
    <div className={LIST_CLASS}>
      {entries.map((entry) => (
        <article key={entry.id} data-triad-task-entry={entry.nodeId} className={CARD_CLASS}>
          <div className="flex items-center justify-between gap-2">
            <span className="min-w-0 flex-1 truncate text-xs font-medium text-triad-text-1">
              {entry.label}
            </span>
            <Badge variant="compactOutline" className="whitespace-nowrap">
              {statusLabel(t, entry.status)}
            </Badge>
          </div>
          {entry.summary.length > 0 ? (
            <p className="mt-1.5 text-xs break-words whitespace-pre-wrap text-triad-text-2">
              {entry.summary}
            </p>
          ) : null}
          {entry.liveOutput.length > 0 ? (
            <pre className={PREVIEW_CLASS}>{entry.liveOutput}</pre>
          ) : null}
        </article>
      ))}
    </div>
  )
}

function ArtifactList({
  entries,
  emptyText
}: {
  entries: readonly TriadArtifactEntry[]
  emptyText: string
}): React.JSX.Element {
  const t = useTranslate()
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const selected = entries.find((entry) => entry.id === selectedId) ?? entries[0] ?? null
  const { copyText, status } = useClipboardTextCopyFeedback(selected?.content ?? '')
  if (entries.length === 0 || selected === null) {
    return (
      <p className={EMPTY_CLASS} data-triad-companion-empty="">
        {emptyText}
      </p>
    )
  }
  return (
    <div className={LIST_CLASS}>
      <div className="flex flex-wrap gap-1">
        {entries.map((entry) => (
          <Button
            key={entry.id}
            type="button"
            size="xs"
            variant={entry.id === selected.id ? 'secondary' : 'ghost'}
            aria-pressed={entry.id === selected.id}
            onClick={() => setSelectedId(entry.id)}
          >
            {entry.title}
          </Button>
        ))}
      </div>
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0 flex-1 truncate text-xs font-medium text-triad-text-1">
          {selected.title}
        </span>
        <Button
          type="button"
          size="xs"
          variant="outline"
          data-triad-artifact-copy=""
          disabled={selected.content.trim().length === 0}
          onClick={() => void copyText()}
        >
          <Copy aria-hidden="true" />
          {status === 'copied'
            ? t('triad.overview.copied', 'Copied')
            : t('triad.overview.copyArtifact', 'Copy artifact')}
        </Button>
      </div>
      <div
        data-triad-artifact-preview=""
        className="rounded-md border border-triad-border bg-triad-panel-field p-3"
      >
        <CommentMarkdown
          content={selected.content}
          variant="document"
          className="text-xs text-triad-text-1"
        />
      </div>
    </div>
  )
}

export function TriadCompanionTriadPanels({
  tab,
  template
}: TriadCompanionTriadPanelsProps): React.JSX.Element {
  const t = useTranslate()
  const nodeSummaries = useTriadPhase2Store((state) => state.nodeSummaries)
  const nodeWorktreeIds = useTriadPhase2Store((state) => state.nodeWorktreeIds)
  const nodeSessionIds = useTriadPhase2Store((state) => state.nodeSessionIds)
  const liveDeltas = useTriadPhase2Store((state) => state.liveDeltas)
  const dagStates = useTriadPhase2Store((state) => state.dagStates)
  const diffByWorktreeId = useTriadDagRunStore((state) => state.diffByWorktreeId)
  const closure = buildTriadRunClosureSummary({
    template,
    states: dagStates,
    nodeSummaries,
    nodeWorktreeIds,
    diffByWorktreeId
  })
  const taskEntries = buildTriadTaskEntries({
    template,
    states: dagStates,
    nodeSummaries,
    nodeSessionIds,
    liveDeltas
  })
  if (tab === 'sub-agents') {
    return (
      <TaskList
        entries={taskEntries.filter((entry) => entry.kind === 'agent')}
        emptyText={t('triad.overview.noTasks', 'No task output yet.')}
      />
    )
  }
  if (tab === 'tasks') {
    return (
      <TaskList
        entries={taskEntries}
        emptyText={t('triad.overview.noTasks', 'No task output yet.')}
      />
    )
  }
  return (
    <ArtifactList
      entries={buildTriadArtifactEntries({ template, nodeSummaries, closure })}
      emptyText={t('triad.overview.noArtifacts', 'No artifacts yet.')}
    />
  )
}
