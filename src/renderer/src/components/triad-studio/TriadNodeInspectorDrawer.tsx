import { Plus, Trash2, Wrench } from 'lucide-react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import * as SelectUI from '@/components/ui/select'
import * as SheetUI from '@/components/ui/sheet'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import type { Translate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTriadStudioStore } from '@/store/triad-studio/triad-studio-store'
import {
  TRIAD_DEFAULT_WORKTREE_POLICY,
  type TriadDagLoopEdge,
  type TriadDagNode,
  type TriadDagTemplate
} from '../../../../shared/triad-studio/triad-dag-contract'
import {
  TRIAD_LOOP_DEFAULT_MAX_ITERATIONS,
  TRIAD_LOOP_MAX_ITERATIONS_CAP,
  TRIAD_LOOP_MAX_ITERATIONS_MIN,
  type TriadLoopEdgeCondition
} from '../../../../shared/triad-studio/triad-workflow-graph'
import type { TriadRoleMap } from '../../../../shared/triad-studio/triad-types'
import {
  isAgentPermissionChoice,
  isAgentSessionInteractionMode
} from '../../../../shared/triad-studio/triad-project-binding'
import type { AgentPermissionChoice } from '../../../../shared/triad-studio/triad-project-binding'
import { mergeTriadDetectedAgents } from './triad-flow-mapper'
import { TriadModelCatalogFields } from './TriadModelCatalogFields'
import {
  resolveTriadAgentId,
  resolveTriadPermissionChoices,
  TRIAD_DEFAULT_SELECT_VALUE
} from './triad-model-catalog-options'

type SelectOption = { value: string; label: string }
type Options = readonly SelectOption[]
type Setter = (value: string) => void
const DEFAULT_AGENTS: readonly string[] = ['coordinator', 'executor', 'advisor']
const CONDITIONS: readonly TriadLoopEdgeCondition[] = ['manual', 'on-reject', 'on-failure']
const LOOP_CARD = 'space-y-2 rounded-md border border-triad-border bg-triad-panel-field p-2'
const LOOP_TEXT = 'truncate text-2xs text-triad-text-2'
const ITERS: SelectOption[] = Array.from(
  { length: TRIAD_LOOP_MAX_ITERATIONS_CAP - TRIAD_LOOP_MAX_ITERATIONS_MIN + 1 },
  (_, index) => String(TRIAD_LOOP_MAX_ITERATIONS_MIN + index)
).map((value) => ({ value, label: value }))

function conditionLabel(t: Translate, condition: TriadLoopEdgeCondition): string {
  const labels: Record<TriadLoopEdgeCondition, string> = {
    manual: t('triad.flow.conditionManual', 'Manual'),
    'on-reject': t('triad.flow.conditionOnReject', 'On reject'),
    'on-failure': t('triad.flow.conditionOnFailure', 'On failure')
  }
  return labels[condition]
}

function permissionLabel(t: Translate, choice: AgentPermissionChoice): string {
  const labels: Record<AgentPermissionChoice, string> = {
    own: t('triad.permission.own', 'Agent’s own settings'),
    ask: t('triad.permission.ask', 'Ask'),
    'accept-edits': t('triad.permission.acceptEdits', 'Accept edits'),
    auto: t('triad.permission.auto', 'Auto'),
    'full-access': t('triad.permission.fullAccess', 'Full access')
  }
  return labels[choice]
}

function isCondition(value: string): value is TriadLoopEdgeCondition {
  return CONDITIONS.some((c) => c === value)
}

function patchNode(tpl: TriadDagTemplate, id: string, p: Partial<TriadDagNode>): TriadDagTemplate {
  return { ...tpl, nodes: tpl.nodes.map((node) => (node.id === id ? { ...node, ...p } : node)) }
}

function nextLoopEdgeId(edges: readonly TriadDagLoopEdge[], from: string, to: string): string {
  const base = `loop-${from}-${to}`
  let candidate = base
  for (let suffix = 2; edges.some((edge) => edge.id === candidate); suffix += 1) {
    candidate = `${base}-${suffix}`
  }
  return candidate
}

function Txt(p: { l: string; v: string; d?: boolean; s: Setter }) {
  return (
    <div className="space-y-1">
      <div className="text-2xs font-medium text-triad-text-2">{p.l}</div>
      <Input
        value={p.v}
        disabled={p.d}
        aria-label={p.l}
        placeholder={p.l}
        onChange={(e) => p.s(e.target.value)}
      />
    </div>
  )
}

function Sel(p: { l: string; v: string; d?: boolean; o: Options; s: Setter; p?: string }) {
  return (
    <div className="space-y-1">
      <div className="text-2xs font-medium text-triad-text-2">{p.l}</div>
      <SelectUI.Select value={p.v} disabled={p.d} onValueChange={p.s}>
        <SelectUI.SelectTrigger size="sm" aria-label={p.l}>
          <SelectUI.SelectValue placeholder={p.p} />
        </SelectUI.SelectTrigger>
        <SelectUI.SelectContent>
          {p.o.map((o) => (
            <SelectUI.SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectUI.SelectItem>
          ))}
        </SelectUI.SelectContent>
      </SelectUI.Select>
    </div>
  )
}

export type TriadNodeInspectorDrawerProps = {
  template: TriadDagTemplate
  nodeId: string | null
  busy?: boolean
  onClose: () => void
  onChangeTemplate: (template: TriadDagTemplate) => void
  onRework?: (nodeId: string) => void
}

type BodyProps = Omit<TriadNodeInspectorDrawerProps, 'nodeId'> & {
  node: TriadDagNode
  roles?: TriadRoleMap
  detectedAgents: readonly string[]
}

function TriadNodeInspectorBody(props: BodyProps): React.JSX.Element {
  const { template, node, roles, detectedAgents, busy, onClose, onChangeTemplate, onRework } = props
  const t = useTranslate()
  const others = template.nodes.filter((item) => item.id !== node.id)
  const edges = template.loopEdges ?? []
  const [loopFrom, setLoopFrom] = useState(node.id)
  const [loopTo, setLoopTo] = useState(others[0]?.id ?? '')
  const [loopCondition, setLoopCondition] = useState<TriadLoopEdgeCondition>('manual')
  const [loopIterations, setLoopIterations] = useState(String(TRIAD_LOOP_DEFAULT_MAX_ITERATIONS))
  const L = {
    rr: t('triad.inspector.roleLabel', 'Role label'),
    ag: t('triad.dag.nodeAgent', 'Agent'),
    pk: t('triad.config.agentPick', 'Pick agent'),
    ef: t('triad.config.effort', 'Reasoning effort'),
    pm: t('triad.inspector.permissionMode', 'Permission mode'),
    im: t('triad.inspector.interactionMode', 'Interaction mode'),
    rt: t('triad.dag.retryOnce', 'Retry once'),
    gt: t('triad.dag.gateBefore', 'Wait for approval before running this node'),
    le: t('triad.inspector.loopEdges', 'Loop edges'),
    fr: t('triad.inspector.loopFrom', 'From node'),
    to: t('triad.inspector.loopTo', 'To node'),
    cd: t('triad.inspector.loopCondition', 'Condition'),
    it: t('triad.inspector.loopMaxIterations', 'Max iterations'),
    al: t('triad.inspector.addLoopEdge', 'Add loop edge'),
    dl: t('triad.inspector.removeLoopEdge', 'Remove loop edge'),
    nl: t('triad.inspector.noLoopEdges', 'No loop edges yet.'),
    rw: t('triad.inspector.requestRework', 'Request manual rework'),
    rn: t('triad.dag.removeNode', 'Remove node')
  }
  const agents = mergeTriadDetectedAgents(
    node.agent ? [node.agent] : [],
    mergeTriadDetectedAgents(DEFAULT_AGENTS, detectedAgents)
  ).map((value) => ({ value, label: value }))
  const conditions = CONDITIONS.map((value) => ({ value, label: conditionLabel(t, value) }))
  const nodeOptions = template.nodes.map((item) => ({ value: item.id, label: item.label }))
  const policies: SelectOption[] = [
    { value: 'isolated', label: t('triad.inspector.policyIsolated', 'Isolated worktree') },
    { value: 'shared', label: t('triad.inspector.policyShared', 'Shared worktree') }
  ]
  const resolvedAgent = resolveTriadAgentId(node.agent, roles)
  const supportedPermissions = resolveTriadPermissionChoices(resolvedAgent)
  const permissionChoices =
    node.permissionMode !== undefined && !supportedPermissions.includes(node.permissionMode)
      ? [...supportedPermissions, node.permissionMode]
      : supportedPermissions
  const showPermission = permissionChoices.length > 0
  const permissionOptions: SelectOption[] = [
    {
      value: TRIAD_DEFAULT_SELECT_VALUE,
      label: t('triad.permission.inherit', 'Follow Orca default')
    },
    ...permissionChoices.map((choice) => ({
      value: choice,
      label: permissionLabel(t, choice)
    }))
  ]
  const interactionOptions: SelectOption[] = [
    { value: 'default', label: t('triad.interaction.default', 'Build') },
    { value: 'plan', label: t('triad.interaction.plan', 'Plan (read-only)') }
  ]
  const permissionValue = node.permissionMode ?? TRIAD_DEFAULT_SELECT_VALUE
  const interactionValue = node.interactionMode ?? 'default'
  const setPermission = (value: string): void =>
    patch({ permissionMode: isAgentPermissionChoice(value) ? value : undefined })
  const setInteraction = (value: string): void => {
    if (isAgentSessionInteractionMode(value)) {
      patch({ interactionMode: value })
    }
  }
  const txt = (l: string, v: string, s: Setter) => <Txt l={l} v={v} d={busy} s={s} />
  const sel = (l: string, v: string, o: Options, s: Setter, p?: string) => (
    <Sel l={l} v={v} o={o} d={busy} s={s} p={p} />
  )
  const check = (id: string, l: string, c: boolean, s: (checked: boolean) => void) => (
    <div className="flex items-center gap-2">
      <Checkbox id={id} checked={c} disabled={busy} onCheckedChange={(v) => s(v === true)} />
      <label htmlFor={id} className="text-2xs text-triad-text-2">
        {l}
      </label>
    </div>
  )
  const act = (
    l: string,
    Icon: typeof Trash2,
    size: 'icon-xs' | 'xs' | 'sm',
    variant: 'ghost' | 'outline',
    onClick: () => void,
    off = false
  ) => (
    <Button
      type="button"
      size={size}
      variant={variant}
      disabled={busy || off}
      aria-label={l}
      title={l}
      onClick={onClick}
    >
      <Icon aria-hidden="true" />
      {size === 'icon-xs' ? null : l}
    </Button>
  )
  const change = onChangeTemplate
  const patch = (next: Partial<TriadDagNode>): void => change(patchNode(template, node.id, next))
  const opt = (value: string): string | undefined => (value.length === 0 ? undefined : value)
  const setPol = (v: string): void => patch({ worktreePolicy: v === 'shared' ? v : 'isolated' })
  const setEdges = (next: TriadDagLoopEdge[]): void => change({ ...template, loopEdges: next })
  const removeEdge = (id: string): void => setEdges(edges.filter((edge) => edge.id !== id))
  const setEdge = (id: string, fn: (e: TriadDagLoopEdge) => TriadDagLoopEdge): void =>
    setEdges(edges.map((edge) => (edge.id === id ? fn(edge) : edge)))
  const withCondition = (v: string, apply: (c: TriadLoopEdgeCondition) => void): void =>
    isCondition(v) ? apply(v) : undefined
  const addLoopEdge = (): void => {
    if (loopFrom.length === 0 || loopTo.length === 0 || loopFrom === loopTo) {
      return
    }
    const id = nextLoopEdgeId(edges, loopFrom, loopTo)
    const condition = loopCondition
    const maxIterations = Number(loopIterations)
    setEdges([...edges, { id, fromNodeId: loopFrom, toNodeId: loopTo, condition, maxIterations }])
  }
  const removeNode = (): void => {
    const loopEdges = edges.filter((e) => e.fromNodeId !== node.id && e.toNodeId !== node.id)
    change({ ...template, nodes: others, loopEdges })
    onClose()
  }
  const askRework = onRework === undefined ? undefined : (): void => onRework(node.id)
  const policy = node.worktreePolicy ?? TRIAD_DEFAULT_WORKTREE_POLICY
  const addOff = busy || loopFrom === loopTo || loopTo.length === 0
  const toOptions = nodeOptions.filter((item) => item.value !== loopFrom)
  return (
    <>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4 scrollbar-sleek">
        {txt(t('triad.dag.nodeLabel', 'Label'), node.label, (label) => patch({ label }))}
        {txt(L.rr, node.roleLabel ?? '', (roleLabel) => patch({ roleLabel: opt(roleLabel) }))}
        {sel(L.ag, node.agent ?? '', agents, (agent) => patch({ agent }), L.pk)}
        <TriadModelCatalogFields
          agent={node.agent}
          roles={roles}
          model={node.model ?? ''}
          reasoningEffort={node.reasoningEffort ?? ''}
          disabled={busy}
          onModelChange={(model) => patch({ model: opt(model) })}
          onReasoningEffortChange={(reasoningEffort) =>
            patch({ reasoningEffort: opt(reasoningEffort) })
          }
        />
        {showPermission
          ? sel(
              L.pm,
              permissionValue,
              permissionOptions,
              setPermission,
              t('triad.permission.inherit', 'Follow Orca default')
            )
          : null}
        {sel(L.im, interactionValue, interactionOptions, setInteraction)}
        {sel(t('triad.arena.worktree', 'Worktree'), policy, policies, setPol)}
        <div className="space-y-1">
          <div className="text-2xs font-medium text-triad-text-2">
            {t('triad.dag.nodePrompt', 'Prompt / role instructions')}
          </div>
          <Textarea
            value={node.promptTemplate ?? ''}
            disabled={busy}
            rows={4}
            aria-label={t('triad.dag.nodePrompt', 'Prompt / role instructions')}
            placeholder={t('triad.dag.nodePrompt', 'Prompt / role instructions')}
            onChange={(e) => patch({ promptTemplate: opt(e.target.value) })}
          />
        </div>
        {check('triad-retry', L.rt, node.maxRetries === 1, (c) => patch({ maxRetries: c ? 1 : 0 }))}
        {check('triad-gate', L.gt, node.gateBefore === true, (c) => patch({ gateBefore: c }))}
        <div className="space-y-2 border-t border-triad-border pt-3">
          <h3 className="text-xs font-medium text-triad-text-1">{L.le}</h3>
          {edges.length === 0 ? <p className="text-2xs text-triad-text-3">{L.nl}</p> : null}
          <ul className="space-y-2">
            {edges.map((edge) => (
              <li key={edge.id} className={LOOP_CARD}>
                <div className="flex items-center justify-between gap-2">
                  <span className={LOOP_TEXT}>{`${edge.fromNodeId} → ${edge.toNodeId}`}</span>
                  {act(L.dl, Trash2, 'icon-xs', 'ghost', () => removeEdge(edge.id))}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {sel(L.cd, edge.condition, conditions, (v) =>
                    withCondition(v, (condition) => setEdge(edge.id, (e) => ({ ...e, condition })))
                  )}
                  {sel(L.it, String(edge.maxIterations), ITERS, (v) =>
                    setEdge(edge.id, (e) => ({ ...e, maxIterations: Number(v) }))
                  )}
                </div>
              </li>
            ))}
          </ul>
          <div className="space-y-2 rounded-md border border-dashed border-triad-border p-2">
            <div className="grid grid-cols-2 gap-2">
              {sel(L.fr, loopFrom, nodeOptions, setLoopFrom)}
              {sel(L.to, loopTo, toOptions, setLoopTo)}
            </div>
            <div className="grid grid-cols-2 gap-2">
              {sel(L.cd, loopCondition, conditions, (v) => withCondition(v, setLoopCondition))}
              {sel(L.it, loopIterations, ITERS, setLoopIterations)}
            </div>
            {act(L.al, Plus, 'xs', 'outline', addLoopEdge, addOff)}
          </div>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t border-triad-border p-3">
        {askRework === undefined ? null : act(L.rw, Wrench, 'sm', 'outline', askRework)}
        {act(L.rn, Trash2, 'sm', 'ghost', removeNode, others.length === 0)}
      </div>
    </>
  )
}

export function TriadNodeInspectorDrawer(props: TriadNodeInspectorDrawerProps): React.JSX.Element {
  const { template, nodeId, busy, onClose, onChangeTemplate, onRework } = props
  const t = useTranslate()
  const storeAgents = useAppStoreKey('detectedAgentIds')
  const snapshotAgents = useTriadStudioStore((state) => state.snapshot?.detectedAgents)
  const roles = useTriadStudioStore((state) => state.snapshot?.config.roles)
  const detectedAgents = mergeTriadDetectedAgents(storeAgents, snapshotAgents)
  const node = nodeId === null ? undefined : template.nodes.find((item) => item.id === nodeId)
  return (
    <SheetUI.Sheet open={node !== undefined} onOpenChange={(open) => open || onClose()}>
      <SheetUI.SheetContent side="right" className="w-[440px] max-w-[92vw]">
        <SheetUI.SheetHeader>
          <SheetUI.SheetTitle>{t('triad.inspector.title', 'Node inspector')}</SheetUI.SheetTitle>
          <SheetUI.SheetDescription>
            {t('triad.inspector.description', 'Inspect and edit the selected workflow node.')}
          </SheetUI.SheetDescription>
        </SheetUI.SheetHeader>
        {node === undefined ? null : (
          <TriadNodeInspectorBody
            key={node.id}
            template={template}
            node={node}
            roles={roles}
            busy={busy}
            detectedAgents={detectedAgents}
            onClose={onClose}
            onChangeTemplate={onChangeTemplate}
            {...(onRework === undefined ? {} : { onRework })}
          />
        )}
      </SheetUI.SheetContent>
    </SheetUI.Sheet>
  )
}
