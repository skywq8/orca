import {
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow
} from '@xyflow/react'
import type { Connection, Edge, NodeChangeset } from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { LayoutGrid, Plus, Trash2, X } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useMediaQuery } from '@/hooks/use-media-query'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTriadDagRunStore } from '@/store/triad-studio/triad-dag-run-store'
import { useTriadPhase2Store } from '@/store/triad-studio/triad-phase2-store'
import { useTriadStudioStore } from '@/store/triad-studio/triad-studio-store'
import {
  createDefaultTriadDagTemplate,
  type TriadDagTemplate
} from '../../../../shared/triad-studio/triad-dag-contract'
import {
  TRIAD_LOOP_MAX_ITERATIONS_CAP,
  TRIAD_LOOP_MAX_ITERATIONS_MIN,
  type TriadLoopEdgeCondition,
  type TriadLoopEdgeCountMap
} from '../../../../shared/triad-studio/triad-workflow-graph'
import { createTriadBuiltinWorkflowTemplates } from '../../../../shared/triad-studio/triad-workflow-templates'
import { TriadFlowLoopEdge, TriadLoopEdgeSelectContext } from './TriadFlowLoopEdge'
import { presetCopy, TriadFlowNodeActionsContext, TriadStatusNode } from './TriadFlowNodeCard'
import {
  buildTriadFlowNodesAndEdges as buildFlow,
  computeTriadAutoLayoutPositions,
  connectTriadFlowNodes,
  mergeTriadDetectedAgents,
  removeTriadFlowElements,
  TRIAD_FLOW_LOOP_EDGE_TYPE,
  TRIAD_FLOW_NODE_TYPE
} from './triad-flow-mapper'
import type { TriadFlowNode } from './triad-flow-mapper'
import { countMissingTriadNodeAgents } from './triad-auto-loop'
import { appendTriadRolePresetNode, TRIAD_ROLE_PRESETS } from './triad-flow-presets'
import type { TriadRolePresetId } from './triad-flow-presets'

const BORDER_COLOR = 'var(--triad-border-strong)'
const BEAM_COLOR = 'var(--triad-beam)'
const PANEL_COLOR = 'var(--triad-panel)'
const DOTS = BackgroundVariant.Dots
const SNAP_GRID: [number, number] = [16, 16]
const FIT_PADDING = 0.34
const VIEW_FIT = { fitView: true, snapToGrid: true, snapGrid: SNAP_GRID }
const VIEW_ZOOM = { fitViewOptions: { padding: FIT_PADDING }, minZoom: 0.35, maxZoom: 1.75 }
const LOOP_CONDITIONS: readonly TriadLoopEdgeCondition[] = ['manual', 'on-reject', 'on-failure']
const ITERATIONS = Array.from(
  { length: TRIAD_LOOP_MAX_ITERATIONS_CAP - TRIAD_LOOP_MAX_ITERATIONS_MIN + 1 },
  (_, index) => String(TRIAD_LOOP_MAX_ITERATIONS_MIN + index)
)

type Choice = { v: string; l: string }
type PickProps = { v: string; o: readonly Choice[]; d?: boolean; s: (value: string) => void }
type LoopPatch = { condition?: TriadLoopEdgeCondition; maxIterations?: number }

function isLoopCondition(value: string): value is TriadLoopEdgeCondition {
  return LOOP_CONDITIONS.some((condition) => condition === value)
}

function conditionLabel(t: Translate, condition: TriadLoopEdgeCondition): string {
  return condition === 'manual'
    ? t('triad.flow.conditionManual', 'Manual')
    : condition === 'on-reject'
      ? t('triad.flow.conditionOnReject', 'On reject')
      : t('triad.flow.conditionOnFailure', 'On failure')
}

function pickButtons(p: PickProps): React.JSX.Element[] {
  return p.o.map((o) => (
    <Button
      key={o.v}
      size="xs"
      variant={o.v === p.v ? 'default' : 'outline'}
      disabled={p.d}
      onClick={() => p.s(o.v)}
    >
      {o.l}
    </Button>
  ))
}

const NODE_TYPES = { [TRIAD_FLOW_NODE_TYPE]: TriadStatusNode }
const EDGE_TYPES = { [TRIAD_FLOW_LOOP_EDGE_TYPE]: TriadFlowLoopEdge }
const markSelected = (nodes: TriadFlowNode[], selectedNodeId: string | null): TriadFlowNode[] =>
  nodes.map((node) => ({ ...node, selected: node.id === selectedNodeId }))

export type TriadFlowCanvasProps = {
  template: TriadDagTemplate
  selectedNodeId: string | null
  busy?: boolean
  loopCounts?: Readonly<TriadLoopEdgeCountMap>
  durationsMs?: Readonly<Record<string, number>>
  onChangeTemplate: (template: TriadDagTemplate) => void
  onSelectNode: (nodeId: string | null) => void
  onInspectNode?: (nodeId: string) => void
  onApproveGate?: (nodeId: string) => void
  onRequestRework?: (nodeId: string) => void
}

export function useTriadDetectedAgents(): string[] {
  const storeAgents = useAppStoreKey('detectedAgentIds')
  const snapshotAgents = useTriadStudioStore((state) => state.snapshot?.detectedAgents)
  return mergeTriadDetectedAgents(storeAgents, snapshotAgents)
}

export function useTriadMissingAgentCount(nodes: TriadDagTemplate['nodes']): number {
  const roles = useTriadStudioStore((state) => state.snapshot?.config.roles)
  const detectedAgents = useTriadDetectedAgents()
  return countMissingTriadNodeAgents(nodes, roles, detectedAgents)
}

export function TriadFlowCanvas(props: TriadFlowCanvasProps): React.JSX.Element {
  return (
    <ReactFlowProvider>
      <TriadFlowCanvasInner {...props} />
    </ReactFlowProvider>
  )
}

function TriadFlowCanvasInner(props: TriadFlowCanvasProps): React.JSX.Element {
  const { template, selectedNodeId, busy, loopCounts, durationsMs } = props
  const { onChangeTemplate, onSelectNode, onInspectNode, onApproveGate, onRequestRework } = props
  const t = useTranslate()
  const { fitView } = useReactFlow()
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)')
  const [editingLoopId, setEditingLoopId] = useState<string | null>(null)
  const [fitTick, setFitTick] = useState(0)
  useEffect(() => {
    if (fitTick === 0) {
      return
    }
    const frameId = requestAnimationFrame(() => {
      void fitView({ duration: reducedMotion ? 0 : 260, padding: FIT_PADDING })
    })
    return () => cancelAnimationFrame(frameId)
  }, [fitTick, fitView, reducedMotion])
  const dagStates = useTriadPhase2Store((state) => state.dagStates)
  const nodeSummaries = useTriadPhase2Store((state) => state.nodeSummaries)
  const nodeWorktreeIds = useTriadPhase2Store((state) => state.nodeWorktreeIds)
  const nodeSessionIds = useTriadPhase2Store((state) => state.nodeSessionIds)
  const diffByWorktreeId = useTriadDagRunStore((s) => s.diffByWorktreeId)
  const roles = useTriadStudioStore((state) => state.snapshot?.config.roles)
  const detectedAgents = useTriadDetectedAgents()
  const projection = useMemo(
    () => ({
      states: dagStates,
      summaries: nodeSummaries,
      worktreeIds: nodeWorktreeIds,
      diffByWorktreeId,
      sessionIds: nodeSessionIds,
      durationsMs,
      loopCounts,
      roles,
      detectedAgents,
      loopConditionLabel: (condition: TriadLoopEdgeCondition) => conditionLabel(t, condition)
    }),
    [
      dagStates,
      nodeSummaries,
      nodeWorktreeIds,
      diffByWorktreeId,
      nodeSessionIds,
      durationsMs,
      loopCounts,
      roles,
      detectedAgents,
      t
    ]
  )
  const graph = useMemo(() => buildFlow(template, projection), [template, projection])
  const nodes = useMemo(
    () => markSelected(graph.nodes, selectedNodeId),
    [graph.nodes, selectedNodeId]
  )
  const nodeActions = useMemo(
    () => ({ busy, onApproveGate, onRequestRework, onInspectNode }),
    [busy, onApproveGate, onRequestRework, onInspectNode]
  )
  const copies = presetCopy(t)
  const label = t('triad.flow.templateSelect', 'Workflow template')
  const base = [createDefaultTriadDagTemplate(), ...createTriadBuiltinWorkflowTemplates()]
  const options = base.some((o) => o.id === template.id) ? base : [template, ...base]
  const editing = template.loopEdges?.find((edge) => edge.id === editingLoopId)
  const loopId = editing?.id ?? ''
  const condOpts = LOOP_CONDITIONS.map((c) => ({ v: c, l: conditionLabel(t, c) }))
  const iterOpts = ITERATIONS.map((value) => ({ v: value, l: value }))
  const dl = t('triad.inspector.removeLoopEdge', 'Remove loop edge')
  const xl = t('triad.flow.closeLoopEditor', 'Close loop editor')
  const route = editing === undefined ? '' : `${editing.fromNodeId} → ${editing.toNodeId}`

  const commitTemplate = (next: TriadDagTemplate): void => onChangeTemplate(next)
  const requestFit = (): void => setFitTick((tick) => tick + 1)
  const autoLayout = (): void => {
    commitTemplate(computeTriadAutoLayoutPositions(template))
    requestFit()
  }

  const setLoops = (loopEdges: TriadDagTemplate['loopEdges']): void =>
    commitTemplate({ ...template, loopEdges })
  const updateLoop = (id: string, patch: LoopPatch): void =>
    setLoops((template.loopEdges ?? []).map((e) => (e.id === id ? { ...e, ...patch } : e)))
  const removeLoop = (id: string): void => {
    setLoops(template.loopEdges?.filter((e) => e.id !== id))
    setEditingLoopId(null)
  }
  const setCond = (value: string): void => {
    if (isLoopCondition(value)) {
      updateLoop(loopId, { condition: value })
    }
  }
  const setIter = (value: string): void => updateLoop(loopId, { maxIterations: Number(value) })
  const del = (): void => removeLoop(loopId)
  const close = (): void => setEditingLoopId(null)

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
    let next = template
    for (const change of changes.getByType('position')) {
      const pos = change.position
      const node = pos === undefined ? undefined : next.nodes.find((item) => item.id === change.id)
      if (pos === undefined || node === undefined) {
        continue
      }
      if (node.position?.x === pos.x && node.position?.y === pos.y) {
        continue
      }
      next = {
        ...next,
        nodes: next.nodes.map((item) =>
          item.id === change.id ? { ...item, position: { ...pos } } : item
        )
      }
    }
    if (next !== template) {
      commitTemplate(next)
    }
  }

  const handleDelete = ({ nodes, edges }: { nodes: TriadFlowNode[]; edges: Edge[] }): void => {
    const nodeIds = nodes.map((node) => node.id)
    const next = removeTriadFlowElements(
      template,
      nodeIds,
      edges.map((edge) => edge.id)
    )
    if (next !== template) {
      commitTemplate(next)
      if (nodeIds.some((id) => id === selectedNodeId)) {
        onSelectNode(null)
      }
      if (!(next.loopEdges ?? []).some((edge) => edge.id === editingLoopId)) {
        setEditingLoopId(null)
      }
    }
  }

  const handleConnect = (connection: Connection): void => {
    const next = connectTriadFlowNodes(template, connection.source, connection.target)
    if (next.kind === 'noop') {
      return
    }
    commitTemplate(next.template)
    if (next.kind === 'loop' && next.loopEdgeId !== undefined) {
      selectLoop(next.loopEdgeId)
    }
  }

  const addPreset = (presetId: TriadRolePresetId): void => {
    const next = appendTriadRolePresetNode(template, presetId, copies[presetId])
    const added = next.nodes.at(-1)
    if (next === template || added === undefined) {
      return
    }
    commitTemplate(next)
    setEditingLoopId(null)
    onInspectNode?.(added.id)
    requestFit()
  }

  const handlePickTemplate = (templateId: string): void => {
    const picked = options.find((option) => option.id === templateId)
    if (picked !== undefined && picked.id !== template.id) {
      commitTemplate(picked)
      pickNode(null)
      requestFit()
    }
  }

  return (
    <div className="flex min-h-0 w-full flex-1 flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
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
        {TRIAD_ROLE_PRESETS.map((preset) => (
          <Button
            key={preset.id}
            size="xs"
            variant="outline"
            disabled={busy}
            onClick={() => addPreset(preset.id)}
          >
            <Plus aria-hidden="true" />
            {copies[preset.id].label}
          </Button>
        ))}
      </div>
      {editing === undefined ? null : (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-triad-border bg-triad-surface px-2 py-1.5">
          <span className="text-2xs font-medium text-triad-text-2">{route}</span>
          {pickButtons({ v: editing.condition, o: condOpts, d: busy, s: setCond })}
          {pickButtons({ v: `${editing.maxIterations}`, o: iterOpts, d: busy, s: setIter })}
          <Button size="icon-xs" variant="ghost" disabled={busy} aria-label={dl} onClick={del}>
            <Trash2 aria-hidden="true" />
          </Button>
          <Button size="icon-xs" variant="ghost" aria-label={xl} onClick={close}>
            <X aria-hidden="true" />
          </Button>
        </div>
      )}
      <div className="min-h-[260px] w-full flex-1 overflow-hidden rounded-lg border border-triad-border bg-triad-bg">
        <TriadLoopEdgeSelectContext value={selectLoop}>
          <TriadFlowNodeActionsContext value={nodeActions}>
            <ReactFlow<TriadFlowNode, Edge>
              nodes={nodes}
              edges={graph.edges}
              nodeTypes={NODE_TYPES}
              edgeTypes={EDGE_TYPES}
              noDragClassName="orca-triad-flow-nodrag"
              noPanClassName="orca-triad-flow-nopan"
              {...VIEW_FIT}
              {...VIEW_ZOOM}
              deleteKeyCode={busy ? null : ['Delete', 'Backspace']}
              nodesDraggable={!busy}
              nodesConnectable={!busy}
              onNodesChange={handleNodesChange}
              onDelete={handleDelete}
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
          </TriadFlowNodeActionsContext>
        </TriadLoopEdgeSelectContext>
      </div>
    </div>
  )
}
