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
import { GitBranch, RotateCcw } from 'lucide-react'
import { useMemo, useState } from 'react'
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
import type { TriadLoopEdgeCondition } from '../../../../shared/triad-studio/triad-workflow-graph'
import { createTriadBuiltinWorkflowTemplates } from '../../../../shared/triad-studio/triad-workflow-templates'
import {
  appendForwardDependencyEdge,
  applyFlowNodePositionChange,
  buildTriadFlowNodesAndEdges,
  TRIAD_FLOW_NODE_TYPE,
  type TriadFlowNode,
  type TriadFlowNodeData
} from './triad-flow-mapper'

const NODE_BASE = 'min-w-44 rounded-lg border bg-triad-surface px-3 py-2 shadow-floating'
const BORDER_TONE: Record<TriadStageStatus, string> = {
  pending: 'border-triad-border',
  running: 'border-triad-beam',
  awaiting_gate: 'border-triad-beam',
  completed: 'border-triad-signal',
  failed: 'border-triad-ember',
  cancelled: 'border-triad-border'
}
const DOT_TONE: Record<TriadStageStatus, string> = {
  pending: 'bg-triad-text-3',
  running: 'bg-triad-beam',
  awaiting_gate: 'bg-triad-beam',
  completed: 'bg-triad-signal',
  failed: 'bg-triad-ember',
  cancelled: 'bg-triad-text-3'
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

type StatusNodeProps = { data: TriadFlowNodeData; selected?: boolean }

function TriadStatusNode({ data, selected }: StatusNodeProps): React.JSX.Element {
  const t = useTranslate()
  const agentModel = [data.agent, data.model].filter(
    (item) => item !== undefined && item.length > 0
  )
  return (
    <div
      className={cn(NODE_BASE, BORDER_TONE[data.status], selected && 'ring-2 ring-triad-focus')}
      title={statusLabel(t, data.status)}
    >
      <Handle
        type="target"
        position={Position.Left}
        style={{ background: 'var(--triad-beam)', borderColor: 'var(--triad-border-strong)' }}
      />
      <div className="flex items-center gap-1.5">
        <span
          className={cn('size-2 shrink-0 rounded-full', DOT_TONE[data.status])}
          aria-hidden="true"
        />
        <span className="min-w-0 truncate text-xs font-medium text-triad-text-1">{data.label}</span>
        {data.loopCount > 0 ? (
          <span
            className="ml-auto flex items-center gap-0.5 text-2xs text-triad-ember"
            title={t('triad.flow.loopCount', 'Loop iterations')}
          >
            <RotateCcw aria-hidden="true" className="size-3" />
            {data.loopCount}
          </span>
        ) : null}
      </div>
      {data.roleLabel ? (
        <div className="mt-0.5 text-2xs text-triad-text-2">{data.roleLabel}</div>
      ) : null}
      {agentModel.length > 0 ? (
        <div className="mt-0.5 truncate text-2xs text-triad-text-3">{agentModel.join(' · ')}</div>
      ) : null}
      {data.worktreeId ? (
        <div
          className="mt-1 flex items-center gap-1 text-2xs text-triad-text-3"
          aria-label={t('triad.flow.worktree', 'Worktree')}
          title={data.worktreeId}
        >
          <GitBranch aria-hidden="true" className="size-3 shrink-0" />
          <span className="truncate">{data.worktreeId}</span>
        </div>
      ) : null}
      <Handle
        type="source"
        position={Position.Right}
        style={{ background: 'var(--triad-beam)', borderColor: 'var(--triad-border-strong)' }}
      />
    </div>
  )
}

const NODE_TYPES = { [TRIAD_FLOW_NODE_TYPE]: TriadStatusNode }

function templateOptions(current: TriadDagTemplate): TriadDagTemplate[] {
  const options = [createDefaultTriadDagTemplate(), ...createTriadBuiltinWorkflowTemplates()]
  if (!options.some((option) => option.id === current.id)) {
    options.unshift(current)
  }
  return options
}

export type TriadFlowCanvasProps = {
  template: TriadDagTemplate
  selectedNodeId: string | null
  busy?: boolean
  onChangeTemplate: (template: TriadDagTemplate) => void
  onSelectNode: (nodeId: string | null) => void
}

export function TriadFlowCanvas({
  template,
  selectedNodeId,
  busy,
  onChangeTemplate,
  onSelectNode
}: TriadFlowCanvasProps): React.JSX.Element {
  const t = useTranslate()
  const [fitRevision, setFitRevision] = useState(0)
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
        loopConditionLabel: (condition) => conditionLabel(t, condition)
      }),
    [template, dagStates, nodeSummaries, nodeWorktreeIds, nodeSessionIds, t]
  )
  const nodes = useMemo<TriadFlowNode[]>(
    () => graph.nodes.map((node) => ({ ...node, selected: node.id === selectedNodeId })),
    [graph.nodes, selectedNodeId]
  )
  const label = t('triad.flow.templateSelect', 'Workflow template')
  const options = templateOptions(template)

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
      </div>
      <div className="h-[560px] min-h-0 w-full overflow-hidden rounded-lg border border-triad-border bg-triad-bg">
        <ReactFlow<TriadFlowNode, Edge>
          key={fitRevision}
          nodes={nodes}
          edges={graph.edges}
          nodeTypes={NODE_TYPES}
          fitView
          fitViewOptions={{ padding: 0.24 }}
          minZoom={0.35}
          maxZoom={1.75}
          nodesDraggable={!busy}
          nodesConnectable={!busy}
          onNodesChange={handleNodesChange}
          onConnect={handleConnect}
          onNodeClick={(_, node) => onSelectNode(node.id)}
          onPaneClick={() => onSelectNode(null)}
        >
          <Background
            variant={BackgroundVariant.Dots}
            gap={18}
            size={1}
            color="var(--triad-border-strong)"
          />
          {nodes.length >= 6 ? (
            <MiniMap
              pannable
              zoomable
              nodeColor="var(--triad-beam)"
              maskColor="var(--triad-panel)"
            />
          ) : null}
          <Controls showInteractive={false} />
        </ReactFlow>
      </div>
    </div>
  )
}
