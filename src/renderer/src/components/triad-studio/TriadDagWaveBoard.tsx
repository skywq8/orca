import { ArrowRight } from 'lucide-react'
import { Fragment } from 'react'
import * as SheetUI from '@/components/ui/sheet'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  useTriadPhase2Store,
  type DagNodeDraft as NodeDraft
} from '@/store/triad-studio/triad-phase2-store'
import { TriadDagLiveStateRow } from './TriadDagLiveStateRow'
import { Act, TriadDagNodeEditor } from './TriadDagNodeEditor'
import type { EditorOps } from './TriadDagNodeEditor'
import type { DagWaveGroup } from './triad-dag-waves'
import type { TriadDagTemplate } from '../../../../shared/triad-studio/triad-dag-contract'

const CARD = 'rounded-lg border border-triad-border triad-panel-frost bg-triad-surface/85'
const H3 = 'text-xs font-medium text-triad-text-1'

export type TriadDagWaveBoardProps = {
  nodes: readonly NodeDraft[]
  waves: readonly DagWaveGroup[]
  busy: boolean
  editingIndex: number | null
  editNode: NodeDraft | undefined
  ops: EditorOps
  onEditNode: (index: number) => void
  onCloseEditor: () => void
  onApprove: (nodeId: string) => void
  onMarkCompleted: (nodeId: string) => void
  onSave: () => void
}

export function TriadDagWaveBoard(props: TriadDagWaveBoardProps): React.JSX.Element {
  const { nodes, waves, busy, editingIndex, editNode, ops } = props
  const { onEditNode, onCloseEditor, onApprove, onMarkCompleted, onSave } = props
  const t = useTranslate()
  const dagStates = useTriadPhase2Store((s) => s.dagStates)
  const nodeSummaries = useTriadPhase2Store((s) => s.nodeSummaries)
  const nodeWorktreeIds = useTriadPhase2Store((s) => s.nodeWorktreeIds)
  const nodeSessionIds = useTriadPhase2Store((s) => s.nodeSessionIds)
  const liveDeltas = useTriadPhase2Store((s) => s.liveDeltas)
  const stateById = new Map(dagStates.map((state) => [state.nodeId, state]))

  return (
    <>
      <div className="min-w-0 space-y-2">
        <h3 className={H3}>{t('triad.dag.runHeading', 'Node states')}</h3>
        <div className="flex flex-col gap-3 overflow-x-auto scrollbar-sleek md:flex-row md:items-start">
          {waves.map((wave, waveIndex) => (
            <Fragment key={wave.waveIndex}>
              {waveIndex > 0 ? (
                <div className="hidden shrink-0 self-center text-triad-text-3 md:flex">
                  <ArrowRight aria-hidden="true" className="size-4" />
                </div>
              ) : null}
              <div className={cn(CARD, 'min-w-56 flex-1 space-y-2 p-2.5')}>
                <h4 className={H3}>
                  {t('triad.dag.waveHeading', 'Wave {{index}}', { index: wave.waveIndex + 1 })}
                </h4>
                <ul className="space-y-2">
                  {wave.nodeIds.map((nodeId) => {
                    const index = nodes.findIndex((node) => node.id.trim() === nodeId)
                    const node = nodes[index]
                    if (node === undefined) {
                      return null
                    }
                    const sessionId = nodeSessionIds[nodeId]
                    return (
                      <TriadDagLiveStateRow
                        key={`state-${node.rowKey}`}
                        nodeId={nodeId}
                        label={node.label.trim() || undefined}
                        onEdit={() => onEditNode(index)}
                        state={stateById.get(nodeId)}
                        summary={nodeSummaries[nodeId]}
                        liveDelta={sessionId === undefined ? undefined : liveDeltas[sessionId]}
                        worktreeId={nodeWorktreeIds[nodeId]}
                        busy={busy}
                        onApprove={() => onApprove(nodeId)}
                        onMarkCompleted={() => onMarkCompleted(nodeId)}
                        onOpenInOrca={(id) =>
                          void window.api?.triad?.openInOrca({ worktreeId: id })
                        }
                      />
                    )
                  })}
                </ul>
              </div>
            </Fragment>
          ))}
        </div>
      </div>
      <SheetUI.Sheet
        open={editingIndex !== null}
        onOpenChange={(open) => {
          if (!open) {
            onCloseEditor()
          }
        }}
      >
        <SheetUI.SheetContent side="right" className="w-[440px] max-w-[92vw]">
          <SheetUI.SheetHeader className="sr-only">
            <SheetUI.SheetTitle>{t('triad.dag.editNode', 'Edit node')}</SheetUI.SheetTitle>
            <SheetUI.SheetDescription>
              {t('triad.dag.editorHeading', 'Edit template')}
            </SheetUI.SheetDescription>
          </SheetUI.SheetHeader>
          {editNode === undefined || editingIndex === null ? null : (
            <>
              <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4 scrollbar-sleek">
                <h3 className={H3}>
                  {t('triad.dag.nodeHeading', 'Node {{index}}', { index: editingIndex + 1 })}
                </h3>
                <ul className="space-y-2">
                  <TriadDagNodeEditor node={editNode} index={editingIndex} ops={ops} />
                </ul>
              </div>
              <div className="flex justify-end border-t border-triad-border p-3">
                <Act p={{ d: busy, on: onSave }}>{t('triad.dag.save', 'Save template')}</Act>
              </div>
            </>
          )}
        </SheetUI.SheetContent>
      </SheetUI.Sheet>
    </>
  )
}

export type TriadDagTemplatePickerProps = {
  templates: readonly TriadDagTemplate[]
  activeTemplateId: string | undefined
  busy: boolean
  onPick: (template: TriadDagTemplate) => void
}

export function TriadDagTemplatePicker(
  props: TriadDagTemplatePickerProps
): React.JSX.Element | null {
  const { templates, activeTemplateId, busy, onPick } = props
  const t = useTranslate()
  return templates.length === 0 ? null : (
    <div className="space-y-1">
      <h3 className={H3}>{t('triad.dag.templatesHeading', 'Saved templates')}</h3>
      <ul className="flex flex-wrap gap-1.5">
        {templates.map((template) => (
          <li key={template.id}>
            <Act
              p={{
                s: 'xs',
                v: template.id === activeTemplateId ? 'default' : 'outline',
                d: busy,
                on: () => onPick(template)
              }}
            >
              {template.name}
            </Act>
          </li>
        ))}
      </ul>
    </div>
  )
}
