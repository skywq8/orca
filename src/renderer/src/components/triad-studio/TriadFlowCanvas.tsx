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
import { LayoutGrid, Plus } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { useMediaQuery } from '@/hooks/use-media-query'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTriadDagRunStore } from '@/store/triad-studio/triad-dag-run-store'
import { useTriadPhase2Store } from '@/store/triad-studio/triad-phase2-store'
import { useTriadStudioStore } from '@/store/triad-studio/triad-studio-store'
import type { TriadDagTemplate } from '../../../../shared/triad-studio/triad-dag-contract'
import type {
  TriadLoopEdgeCondition,
  TriadLoopEdgeCountMap
} from '../../../../shared/triad-studio/triad-workflow-graph'
import { TriadFlowLoopEdge, TriadLoopEdgeSelectContext } from './TriadFlowLoopEdge'
import { triadLoopLabel, TriadFlowLoopEditorBar } from './TriadFlowLoopEditorBar'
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
const FIT_PADDING = 0.44
const VIEW_FIT = { fitView: true, snapToGrid: true, snapGrid: SNAP_GRID }
const VIEW_ZOOM = { fitViewOptions: { padding: FIT_PADDING }, minZoom: 0.35, maxZoom: 1.75 }
type LoopPatch = { condition?: TriadLoopEdgeCondition; maxIterations?: number }

const NODE_TYPES = { [TRIAD_FLOW_NODE_TYPE]: TriadStatusNode }
const EDGE_TYPES = { [TRIAD_FLOW_LOOP_EDGE_TYPE]: TriadFlowLoopEdge }

export type TriadFlowCanvasProps = {
  template: TriadDagTemplate
  selectedNodeId: string | null
  busy?: boolean
  editMode?: boolean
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
  const { template, selectedNodeId, busy, editMode = false, loopCounts, durationsMs } = props
  const { onChangeTemplate, onSelectNode, onInspectNode, onApproveGate, onRequestRework } = props
  const t = useTranslate()
  const { fitView } = useReactFlow()
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)')
  const containerRef = useRef<HTMLDivElement | null>(null)
  const lastSizeRef = useRef<{ width: number; height: number } | null>(null)
  const [editingLoopId, setEditingLoopId] = useState<string | null>(null)
  const [fitTick, setFitTick] = useState(0)
  useEffect(() => {
    const el = containerRef.current
    if (el === null || typeof ResizeObserver === 'undefined') {
      return
    }
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect
      if (!rect) {
        return
      }
      const prev = lastSizeRef.current
      if (
        prev === null ||
        Math.abs(rect.width - prev.width) > 40 ||
        Math.abs(rect.height - prev.height) > 40
      ) {
        lastSizeRef.current = { width: rect.width, height: rect.height }
        setFitTick((tick) => tick + 1)
      }
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    if (fitTick === 0) {
      return
    }
    const frameId = requestAnimationFrame(() => {
      void fitView({ duration: reducedMotion ? 0 : 180, padding: FIT_PADDING })
    })
    return () => cancelAnimationFrame(frameId)
  }, [fitTick, fitView, reducedMotion])
  useEffect(() => {
    setFitTick((tick) => tick + 1)
  }, [template.id, template.nodes.length])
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
      loopConditionLabel: (condition: TriadLoopEdgeCondition) => triadLoopLabel(t, condition)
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
    () => graph.nodes.map((node) => ({ ...node, selected: node.id === selectedNodeId })),
    [graph.nodes, selectedNodeId]
  )
  const nodeActions = useMemo(
    () => ({ busy, onApproveGate, onRequestRework, onInspectNode }),
    [busy, onApproveGate, onRequestRework, onInspectNode]
  )
  const editing = template.loopEdges?.find((edge) => edge.id === editingLoopId)
  const autoLayout = (): void => {
    onChangeTemplate(computeTriadAutoLayoutPositions(template))
    setFitTick((tick) => tick + 1)
  }

  const setLoops = (loopEdges: TriadDagTemplate['loopEdges']): void =>
    onChangeTemplate({ ...template, loopEdges })
  const updateLoop = (id: string, patch: LoopPatch): void =>
    setLoops((template.loopEdges ?? []).map((e) => (e.id === id ? { ...e, ...patch } : e)))
  const removeLoop = (id: string): void => {
    setLoops(template.loopEdges?.filter((e) => e.id !== id))
    setEditingLoopId(null)
  }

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
      onChangeTemplate(next)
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
      onChangeTemplate(next)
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
    onChangeTemplate(next.template)
    if (next.kind === 'loop' && next.loopEdgeId !== undefined) {
      selectLoop(next.loopEdgeId)
    }
  }

  const addPreset = (presetId: TriadRolePresetId): void => {
    const next = appendTriadRolePresetNode(template, presetId, presetCopy(t)[presetId])
    const added = next.nodes.at(-1)
    if (next === template || added === undefined) {
      return
    }
    onChangeTemplate(next)
    setEditingLoopId(null)
    onInspectNode?.(added.id)
    setFitTick((tick) => tick + 1)
  }

  return (
    <div className="flex min-h-0 w-full flex-1 flex-col gap-2">
      {editMode ? (
        <div className="flex flex-wrap items-center gap-2">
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
              {presetCopy(t)[preset.id].label}
            </Button>
          ))}
        </div>
      ) : null}
      {editing === undefined ? null : (
        <TriadFlowLoopEditorBar
          edge={editing}
          busy={busy}
          onConditionChange={(condition) => updateLoop(editing.id, { condition })}
          onMaxIterationsChange={(maxIterations) => updateLoop(editing.id, { maxIterations })}
          onRemove={() => removeLoop(editing.id)}
          onClose={() => setEditingLoopId(null)}
        />
      )}
      <div
        ref={containerRef}
        className="min-h-[340px] w-full flex-1 overflow-hidden rounded-lg border border-triad-border bg-triad-bg"
      >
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
              <Controls showInteractive={false} position="bottom-left" />
            </ReactFlow>
          </TriadFlowNodeActionsContext>
        </TriadLoopEdgeSelectContext>
      </div>
    </div>
  )
}
