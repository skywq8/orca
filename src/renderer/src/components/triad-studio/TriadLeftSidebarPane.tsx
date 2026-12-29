import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { TriadGroupRecord } from '../../../../shared/triad-studio/triad-group-contract'
import type { TriadWorkflowSidebarProps } from './TriadWorkflowSidebar'
import { TriadAutonomyPanel } from './TriadAutonomyPanel'
import { TriadGroupsSidebar } from './TriadGroupsSidebar'
import { TriadRunSidebar } from './TriadRunSidebar'
import { TriadWorkflowSidebar } from './TriadWorkflowSidebar'
import type { TriadProjectOption } from './triad-studio-selectors'

export function resolveTriadSheetMeta(
  t: Translate,
  sheet: 'runs' | 'config' | 'companion' | null,
  view: string
): [string, string] {
  if (sheet === 'companion') {
    return [t('triad.overview.title', 'Overview'), t('triad.overview.workspaceLabel', 'Workspace')]
  }
  if (sheet === 'config') {
    return [
      t('triad.sheet.configTitle', 'Configuration'),
      t('triad.sheet.configDescription', 'Triad roles, flow, and appearance')
    ]
  }
  return view === 'runs'
    ? [
        t('triad.sheet.runsTitle', 'Runs'),
        t('triad.sheet.runsDescription', 'Run history and launcher')
      ]
    : [
        t('triad.sidebar.title', 'Workflows'),
        t('triad.sidebar.subtitle', 'Workflow templates and actions')
      ]
}

export type TriadLeftSidebarPaneProps = TriadWorkflowSidebarProps & {
  view: string
  project: TriadProjectOption | null
  selectedRunId: string | null
  onSelectRun: (runId: string) => void
  onSelectGroupRecord: (group: TriadGroupRecord) => void
}

export function TriadLeftSidebarPane(props: TriadLeftSidebarPaneProps): React.JSX.Element {
  const { view, project, selectedRunId, onSelectRun, onSelectGroupRecord, ...wf } = props
  const t = useTranslate()
  const [pane, setPane] = useState<'groups' | 'playbooks' | 'autonomy'>('groups')
  if (view === 'runs') {
    return (
      <TriadRunSidebar
        selectedProject={project}
        detectedAgents={wf.detectedAgents}
        selectedRunId={selectedRunId}
        onSelectRun={onSelectRun}
      />
    )
  }
  const tabs: readonly { id: 'groups' | 'playbooks' | 'autonomy'; label: string }[] = [
    { id: 'groups', label: t('triad.groups.tabGroups', 'Demand groups') },
    { id: 'playbooks', label: t('triad.groups.tabPlaybooks', 'Playbooks') },
    { id: 'autonomy', label: t('triad.groups.tabAutonomy', 'Autonomy') }
  ]
  return (
    <div className="triad-panel-frost flex h-full min-h-0 flex-col border-r border-triad-panel-edge bg-triad-panel">
      <div
        role="group"
        data-triad-left-pane-tabs={pane}
        className="flex shrink-0 items-center gap-1 border-b border-triad-border p-2"
      >
        {tabs.map((item) => (
          <Button
            key={item.id}
            type="button"
            size="xs"
            className="flex-1"
            variant={pane === item.id ? 'secondary' : 'ghost'}
            aria-pressed={pane === item.id}
            onClick={() => setPane(item.id)}
          >
            {item.label}
          </Button>
        ))}
      </div>
      {pane === 'groups' ? (
        <TriadGroupsSidebar project={project} onSelectGroupRecord={onSelectGroupRecord} />
      ) : pane === 'playbooks' ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <TriadWorkflowSidebar {...wf} />
        </div>
      ) : (
        <TriadAutonomyPanel project={project} detectedAgents={wf.detectedAgents} />
      )}
    </div>
  )
}
