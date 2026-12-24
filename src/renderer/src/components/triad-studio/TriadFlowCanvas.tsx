import {
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  MiniMap,
  Position,
  ReactFlow,
  type Connection,
  type Edge,
  type NodeChangeset
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { LayoutGrid, RotateCcw, Trash2, X } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import type { Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useTriadPhase2Store } from '@/store/triad-studio/triad-phase2-store'
import {
  createDefaultTriadDagTemplate,
  type TriadDagTemplate
} from '../../../../shared/triad-studio/triad-dag-contract'
import type { TriadStageStatus } from '../../../../shared/triad-studio/triad-types'
import {
  TRIAD_LOOP_MAX_ITERATIONS_CAP,
  TRIAD_LOOP_MAX_ITERATIONS_MIN,
  type TriadLoopEdgeCondition,
  type TriadLoopEdgeCountMap
} from '../../../../shared/triad-studio/triad-workflow-graph'
import { createTriadBuiltinWorkflowTemplates } from '../../../../shared/triad-studio/triad-workflow-templates'
import {
  appendForwardDependencyEdge,
  applyFlowNodePositionChange,
  buildTriadFlowNodesAndEdges,
  computeTriadAutoLayoutPositions,
  TRIAD_FLOW_LOOP_EDGE_TYPE,
  TRIAD_FLOW_NODE_TYPE,
  type TriadFlowNode,
  type TriadFlowNodeData
} from './triad-flow-mapper'
import { TriadFlowLoopEdge, TriadLoopEdgeSelectContext } from './TriadFlowLoopEdge'

const NODE_BASE = 'w-56 rounded-lg border bg-triad-surface px-3 py-2 shadow-floating'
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
const ROLE_CLASS = 'mt-1 text-2xs font-medium text-triad-text-2'
const META_CLASS = 'mt-0.5 truncate text-2xs text-triad-text-3'
const WORKTREE_CLASS = 'mt-0.5 truncate text-2xs text-triad-text-3'
const SUMMARY_CLASS = 'mt-1 truncate border-t border-triad-border pt-1 text-2xs text-triad-text-3'
const BORDER_COLOR = 'var(--triad-border-strong)'
const BEAM_COLOR = 'var(--triad-beam)'
const PANEL_COLOR = 'var(--triad-panel)'
const HANDLE_STYLE = { background: BEAM_COLOR, borderColor: BORDER_COLOR }
const DOTS = BackgroundVariant.Dots
const LOOP_CONDITIONS: readonly TriadLoopEdgeCondition[] = ['manual', 'on-reject', 'on-failure']
const ITERATIONS = Array.from(
  { length: TRIAD_LOOP_MAX_ITERATIONS_CAP - TRIAD_LOOP_MAX_ITERATIONS_MIN + 1 },
  (_, index) => String(TRIAD_LOOP_MAX_ITERATIONS_MIN + index)
)

type Choice = { v: string; l: string }
type PickProps = { l: string; v: string; o: readonly Choice[]; d?: boolean; s: (v: string) => void }
type LoopPatch = { condition?: TriadLoopEdgeCondition; maxIterations?: number }

function isLoopCondition(value: string): value is TriadLoopEdgeCondition {
  return LOOP_CONDITIONS.some((condition) => condition === value)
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

function conditionLabel(t: Translate, condition: TriadLoopEdgeCondition): string {
  const labels: Record<TriadLoopEdgeCondition, string> = {
    manual: t('triad.flow.conditionManual', 'Manual'),
    'on-reject': t('triad.flow.conditionOnReject', 'On reject'),
    'on-failure': t('triad.flow.conditionOnFailure', 'On failure')
  }
  return labels[condition]
}

function worktreeLabel(t: Translate, policy: TriadFlowNodeData['worktreePolicy']): string {
  return policy === 'shared'
    ? t('triad.flow.worktreeShared', 'Shared')
    : policy === 'isolated'
      ? t('triad.flow.worktreeIsolated', 'Isolated')
      : ''
}

function Pick(p: PickProps): React.JSX.Element {
  return (
    <Select value={p.v} disabled={p.d} onValueChange={p.s}>
      <SelectTrigger size="sm" aria-label={p.l}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {p.o.map((o) => (
          <SelectItem key={o.v} value={o.v}>
            {o.l}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

type StatusNodeProps = { data: TriadFlowNodeData; selected?: boolean }

function TriadStatusNode({ data, selected }: StatusNodeProps): React.JSX.Element {
  const t = useTranslate()
  const status = statusLabel(t, data.status)
  const tone = TONE[data.status]
  const meta = [data.agent, data.model, data.reasoningEffort].filter(
    (item) => item !== undefined && item.length > 0
  )
  const worktree = [worktreeLabel(t, data.worktreePolicy), data.worktreeId ?? '']
    .filter((item) => item.length > 0)
    .join(' · ')
  const duration = data.durationMs === undefined ? '' : formatDuration(data.durationMs)
  const cls = cn(
    NODE_BASE,
    tone.border,
    selected && 'ring-2 ring-triad-focus',
    data.status === 'running' && 'triad-node-running'
  )
  return (
    <div className={cls} title={status}>
      <Handle type="target" position={Position.Left} style={HANDLE_STYLE} />
      <div className="flex flex-wrap items-center gap-1.5">
        <span className={cn(DOT, tone.dot)} aria-hidden="true" />
        <span className={TITLE}>{data.label}</span>
        <span className={STATUS_BADGE}>{status}</span>
        {duration ? <span className={DURATION}>{duration}</span> : null}
        {data.loopCount > 0 ? (
          <span className={LOOP_BADGE} title={t('triad.flow.loopCount', 'Loop iterations')}>
            <RotateCcw aria-hidden="true" className="size-3" />
            {data.loopCount}
          </span>
        ) : null}
      </div>
      {data.roleLabel ? <div className={ROLE_CLASS}>{data.roleLabel}</div> : null}
      {meta.length > 0 ? <div className={META_CLASS}>{meta.join(' · ')}</div> : null}
      {worktree.length > 0 ? <div className={WORKTREE_CLASS}>{worktree}</div> : null}
      {data.summary ? <div className={SUMMARY_CLASS}>{data.summary}</div> : null}
      <Handle type="source" position={Position.Right} style={HANDLE_STYLE} />
    </div>
  )
}

const NODE_TYPES = { [TRIAD_FLOW_NODE_TYPE]: TriadStatusNode }
const EDGE_TYPES = { [TRIAD_FLOW_LOOP_EDGE_TYPE]: TriadFlowLoopEdge }

function templateOptions(current: TriadDagTemplate): TriadDagTemplate[] {
  const options = [createDefaultTriadDagTemplate(), ...createTriadBuiltinWorkflowTemplates()]
  return options.some((option) => option.id === current.id) ? options : [current, ...options]
}

export type TriadFlowCanvasProps = {
  template: TriadDagTemplate
  selectedNodeId: string | null
  busy?: boolean
  loopCounts?: Readonly<TriadLoopEdgeCountMap>
  durationsMs?: Readonly<Record<string, number>>
  onChangeTemplate: (template: TriadDagTemplate) => void
  onSelectNode: (nodeId: string | null) => void
}

export function TriadFlowCanvas({
  template,
  selectedNodeId,
  busy,
  loopCounts,
  durationsMs,
  onChangeTemplate,
  onSelectNode
}: TriadFlowCanvasProps): React.JSX.Element {
  const t = useTranslate()
  const [fitRevision, setFitRevision] = useState(0)
  const [editingLoopId, setEditingLoopId] = useState<string | null>(null)
  const dagStates = useTriadPhase2Store((state) => state.dagStates)
  const nodeSummaries = useTriadPhase2Store((state) => state.nodeSummaries)
  const nodeWorktreeIds = useTriadPhase2Store((state) => state.nodeWorktreeIds)
  const nodeSessionIds = useTriadPhase2Store((state) => state.nodeSessionIds)
  const graph = useMemo(
    () =>
      buildTriadFlowNodesAndEdges(template, {
        states: dagStates,
        summaries: nodeSummaries,
        worktreeIds: nodeWorktreeIds,
        sessionIds: nodeSessionIds,
        durationsMs,
        loopCounts,
        loopConditionLabel: (condition) => conditionLabel(t, condition)
      }),
    [
      template,
      dagStates,
      nodeSummaries,
      nodeWorktreeIds,
      nodeSessionIds,
      durationsMs,
      loopCounts,
      t
    ]
  )
  const nodes = useMemo<TriadFlowNode[]>(
    () => graph.nodes.map((node) => ({ ...node, selected: node.id === selectedNodeId })),
    [graph.nodes, selectedNodeId]
  )
  const label = t('triad.flow.templateSelect', 'Workflow template')
  const options = templateOptions(template)
  const editing = template.loopEdges?.find((edge) => edge.id === editingLoopId)
  const loopId = editing?.id ?? ''
  const condOpts = LOOP_CONDITIONS.map((c) => ({ v: c, l: conditionLabel(t, c) }))
  const iterOpts = ITERATIONS.map((value) => ({ v: value, l: value }))
  const lc = t('triad.inspector.loopCondition', 'Condition')
  const li = t('triad.inspector.loopMaxIterations', 'Max iterations')
  const dl = t('triad.inspector.removeLoopEdge', 'Remove loop edge')
  const xl = t('triad.flow.closeLoopEditor', 'Close loop editor')
  const autoLayout = (): void => {
    onChangeTemplate(computeTriadAutoLayoutPositions(template))
    setFitRevision((revision) => revision + 1)
  }
  const close = (): void => setEditingLoopId(null)

  const setLoops = (loopEdges: TriadDagTemplate['loopEdges']): void =>
    onChangeTemplate({ ...template, loopEdges })
  const updateLoop = (id: string, patch: LoopPatch): void =>
    setLoops((template.loopEdges ?? []).map((e) => (e.id === id ? { ...e, ...patch } : e)))
  const removeLoop = (id: string): void => {
    setLoops(template.loopEdges?.filter((e) => e.id !== id))
    setEditingLoopId(null)
  }
  const del = (): void => removeLoop(loopId)
  const setCond = (value: string): void =>
    isLoopCondition(value) ? updateLoop(loopId, { condition: value }) : undefined
  const setIter = (value: string): void => updateLoop(loopId, { maxIterations: Number(value) })

  const pickNode = (nodeId: string | null): void => {
    setEditingLoopId(null)
    onSelectNode(nodeId)
  }

  const selectLoop = (loopEdgeId: string): void => {
    setEditingLoopId(loopEdgeId)
    onSelectNode(null)
  }
  const handleEdgeClick = (_: unknown, edge: Edge): void =>
    edge.id.startsWith('loop-') ? selectLoop(edge.id.slice(5)) : undefined

  const handleNodesChange = (changes: NodeChangeset<TriadFlowNode>): void => {
    let nextNodes = nodes
    for (const change of changes.getByType('position')) {
      if (change.position !== undefined) {
        nextNodes = applyFlowNodePositionChange(nextNodes, change.id, change.position)
      }
    }
    let nextTemplate = template
    for (const node of nextNodes) {
      const original = template.nodes.find((item) => item.id === node.id)
      if (
        original !== undefined &&
        (original.position?.x !== node.position.x || original.position?.y !== node.position.y)
      ) {
        nextTemplate = {
          ...nextTemplate,
          nodes: nextTemplate.nodes.map((item) =>
            item.id === node.id ? { ...item, position: { ...node.position } } : item
          )
        }
      }
    }
    if (nextTemplate !== template) {
      onChangeTemplate(nextTemplate)
    }
  }

  const handleConnect = (connection: Connection): void => {
    const next = appendForwardDependencyEdge(template, connection.source, connection.target)
    if (next !== template) {
      onChangeTemplate(next)
    }
  }

  const handlePickTemplate = (templateId: string): void => {
    const picked = options.find((option) => option.id === templateId)
    if (picked === undefined || picked.id === template.id) {
      return
    }
    onChangeTemplate(picked)
    onSelectNode(picked.nodes[0]?.id ?? null)
    setEditingLoopId(null)
    setFitRevision((revision) => revision + 1)
  }

  return (
    <div className="flex h-full min-h-[360px] w-full flex-col gap-2">
      <div className="flex items-center gap-2">
        <span className="text-2xs text-triad-text-2">{label}</span>
        <Select value={template.id} disabled={busy} onValueChange={handlePickTemplate}>
          <SelectTrigger size="sm" aria-label={label}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {options.map((option) => (
              <SelectItem key={option.id} value={option.id}>
                {option.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button size="xs" variant="outline" disabled={busy} onClick={autoLayout}>
          <LayoutGrid aria-hidden="true" />
          {t('triad.flow.autoLayout', 'Auto layout')}
        </Button>
      </div>
      {editing === undefined ? null : (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-triad-border bg-triad-surface px-2 py-1.5">
          <span className="text-2xs font-medium text-triad-text-2">
            {`${editing.fromNodeId} → ${editing.toNodeId}`}
          </span>
          <Pick l={lc} v={editing.condition} o={condOpts} d={busy} s={setCond} />
          <Pick l={li} v={String(editing.maxIterations)} o={iterOpts} d={busy} s={setIter} />
          <Button size="icon-xs" variant="ghost" disabled={busy} aria-label={dl} onClick={del}>
            <Trash2 aria-hidden="true" />
          </Button>
          <Button size="icon-xs" variant="ghost" aria-label={xl} onClick={close}>
            <X aria-hidden="true" />
          </Button>
        </div>
      )}
      <div className="h-[560px] min-h-0 w-full overflow-hidden rounded-lg border border-triad-border bg-triad-bg">
        <TriadLoopEdgeSelectContext value={selectLoop}>
          <ReactFlow<TriadFlowNode, Edge>
            key={fitRevision}
            nodes={nodes}
            edges={graph.edges}
            nodeTypes={NODE_TYPES}
            edgeTypes={EDGE_TYPES}
            noDragClassName="orca-triad-flow-nodrag"
            noPanClassName="orca-triad-flow-nopan"
            fitView
            fitViewOptions={{ padding: 0.34 }}
            minZoom={0.35}
            maxZoom={1.75}
            nodesDraggable={!busy}
            nodesConnectable={!busy}
            onNodesChange={handleNodesChange}
            onConnect={handleConnect}
            onEdgeClick={handleEdgeClick}
            onNodeClick={(_, node) => pickNode(node.id)}
            onPaneClick={() => pickNode(null)}
          >
            <Background variant={DOTS} gap={18} size={1} color={BORDER_COLOR} />
            {nodes.length >= 6 ? (
              <MiniMap pannable zoomable nodeColor={BEAM_COLOR} maskColor={PANEL_COLOR} />
            ) : null}
            <Controls showInteractive={false} />
          </ReactFlow>
        </TriadLoopEdgeSelectContext>
      </div>
    </div>
  )
}
