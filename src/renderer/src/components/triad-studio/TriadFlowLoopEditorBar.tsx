import { Trash2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import {
  TRIAD_LOOP_MAX_ITERATIONS_CAP,
  TRIAD_LOOP_MAX_ITERATIONS_MIN,
  type TriadDagLoopEdge,
  type TriadLoopEdgeCondition
} from '../../../../shared/triad-studio/triad-workflow-graph'

const LOOP_CONDITIONS: readonly TriadLoopEdgeCondition[] = ['manual', 'on-reject', 'on-failure']
const ITERATIONS = Array.from(
  { length: TRIAD_LOOP_MAX_ITERATIONS_CAP - TRIAD_LOOP_MAX_ITERATIONS_MIN + 1 },
  (_, index) => String(TRIAD_LOOP_MAX_ITERATIONS_MIN + index)
)
const ROW =
  'flex flex-wrap items-center gap-2 rounded-md border border-triad-border bg-triad-surface px-2 py-1.5'
const ROUTE = 'text-2xs font-medium text-triad-text-2'

type Props = {
  edge: TriadDagLoopEdge
  busy?: boolean
  onConditionChange: (condition: TriadLoopEdgeCondition) => void
  onMaxIterationsChange: (maxIterations: number) => void
  onRemove: () => void
  onClose: () => void
}

export function triadLoopLabel(t: Translate, condition: TriadLoopEdgeCondition): string {
  const labels: Record<TriadLoopEdgeCondition, string> = {
    manual: t('triad.flow.conditionManual', 'Manual'),
    'on-reject': t('triad.flow.conditionOnReject', 'On reject'),
    'on-failure': t('triad.flow.conditionOnFailure', 'On failure')
  }
  return labels[condition]
}

export function TriadFlowLoopEditorBar(props: Props): React.JSX.Element {
  const t = useTranslate()
  const { edge, busy } = props
  const removeLabel = t('triad.inspector.removeLoopEdge', 'Remove loop edge')
  const closeLabel = t('triad.flow.closeLoopEditor', 'Close loop editor')
  return (
    <div className={ROW}>
      <span className={ROUTE}>
        {edge.fromNodeId} → {edge.toNodeId}
      </span>
      {LOOP_CONDITIONS.map((condition) => (
        <Button
          key={condition}
          size="xs"
          variant={condition === edge.condition ? 'default' : 'outline'}
          disabled={busy}
          onClick={() => props.onConditionChange(condition)}
        >
          {triadLoopLabel(t, condition)}
        </Button>
      ))}
      {ITERATIONS.map((value) => (
        <Button
          key={value}
          size="xs"
          variant={value === String(edge.maxIterations) ? 'default' : 'outline'}
          disabled={busy}
          onClick={() => props.onMaxIterationsChange(Number(value))}
        >
          {value}
        </Button>
      ))}
      <Button
        size="icon-xs"
        variant="ghost"
        disabled={busy}
        aria-label={removeLabel}
        onClick={props.onRemove}
      >
        <Trash2 aria-hidden="true" />
      </Button>
      <Button size="icon-xs" variant="ghost" aria-label={closeLabel} onClick={props.onClose}>
        <X aria-hidden="true" />
      </Button>
    </div>
  )
}
