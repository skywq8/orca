import { BaseEdge, EdgeLabelRenderer, type EdgeProps } from '@xyflow/react'
import { createContext, useContext } from 'react'
import { cn } from '@/lib/class-names'

export const TriadLoopEdgeSelectContext = createContext<(loopEdgeId: string) => void>(
  () => undefined
)

type LoopEdgeData = {
  loopEdgeId: string
  conditionLabel: string
  count: number
  maxIterations: number
  laneIndex: number
  active: boolean
}

function readNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function readLoopData(raw: EdgeProps['data']): LoopEdgeData {
  const data: Record<string, unknown> = typeof raw === 'object' && raw !== null ? raw : {}
  return {
    loopEdgeId: typeof data.loopEdgeId === 'string' ? data.loopEdgeId : '',
    conditionLabel: typeof data.conditionLabel === 'string' ? data.conditionLabel : '',
    count: Math.max(0, readNumber(data.count, 0)),
    maxIterations: Math.max(1, readNumber(data.maxIterations, 1)),
    laneIndex: Math.max(0, readNumber(data.laneIndex, 0)),
    active: data.active === true
  }
}

function loopEdgePath(
  sourceX: number,
  sourceY: number,
  targetX: number,
  targetY: number,
  laneIndex: number
): { path: string; labelX: number; labelY: number } {
  const goTop = sourceY < targetY
  const offset = 112 + Math.floor(laneIndex / 2) * 28
  const side = 18
  const radius = 12
  const entryX = sourceX + side
  const exitX = targetX - side
  const railY = goTop ? Math.min(sourceY, targetY) - offset : Math.max(sourceY, targetY) + offset
  const dir = goTop ? -1 : 1
  const path = [
    `M ${sourceX} ${sourceY}`,
    `L ${entryX - radius} ${sourceY}`,
    `Q ${entryX} ${sourceY} ${entryX} ${sourceY + dir * radius}`,
    `L ${entryX} ${railY - dir * radius}`,
    `Q ${entryX} ${railY} ${entryX - radius} ${railY}`,
    `L ${exitX + radius} ${railY}`,
    `Q ${exitX} ${railY} ${exitX} ${railY - dir * radius}`,
    `L ${exitX} ${targetY + dir * radius}`,
    `Q ${exitX} ${targetY} ${exitX + radius} ${targetY}`,
    `L ${targetX} ${targetY}`
  ].join(' ')
  return { path, labelX: (entryX + exitX) / 2, labelY: railY }
}

export function TriadFlowLoopEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  selected,
  style,
  markerEnd,
  data
}: EdgeProps): React.JSX.Element {
  const selectLoopEdge = useContext(TriadLoopEdgeSelectContext)
  const loop = readLoopData(data)
  const loopEdgeId = loop.loopEdgeId.length > 0 ? loop.loopEdgeId : id
  const { path, labelX, labelY } = loopEdgePath(sourceX, sourceY, targetX, targetY, loop.laneIndex)
  const label = `${loop.conditionLabel} ${loop.count}/${loop.maxIterations}`
  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        style={style}
        markerEnd={markerEnd}
        interactionWidth={20}
        className={cn(loop.active && 'triad-edge-loop-active')}
      />
      <EdgeLabelRenderer>
        <button
          type="button"
          className={cn(
            'pointer-events-auto orca-triad-flow-nodrag orca-triad-flow-nopan absolute inline-flex items-center gap-1 whitespace-nowrap rounded-full border bg-triad-surface px-2 py-0.5 text-2xs text-triad-text-2 shadow-floating',
            loop.active ? 'triad-edge-loop-active border-triad-ember' : 'border-triad-border',
            selected && 'ring-2 ring-triad-focus'
          )}
          style={{
            transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`
          }}
          onClick={(event) => {
            event.stopPropagation()
            selectLoopEdge(loopEdgeId)
          }}
        >
          {label}
        </button>
      </EdgeLabelRenderer>
    </>
  )
}
