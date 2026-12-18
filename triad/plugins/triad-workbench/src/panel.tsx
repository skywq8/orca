import {
  atom,
  Badge,
  Button,
  Heading,
  on,
  plugin,
  read,
  Row,
  set,
  Stack,
  Text,
  update,
  type PanelContext
} from 'orca'

const defaultTier = atom('T1')
const checkedAt = atom<string | null>(null)
const workingAgents = atom<ReadonlySet<string>>(new Set())

async function refreshSummary(): Promise<void> {
  const result = await plugin.request('triad.summary', {})
  set(defaultTier, result.tier)
  set(checkedAt, result.checkedAt)
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(
    on('agent.status.changed', ({ paneKey, state }) =>
      update(workingAgents, (panes) => {
        const next = new Set(panes)
        if (state === 'working') {
          next.add(paneKey)
        } else {
          next.delete(paneKey)
        }
        return next
      })
    )
  )
  void refreshSummary().catch(() => undefined)
}

export default function Panel() {
  const activeCount = read(workingAgents).size
  const updated = read(checkedAt)
  return (
    <Stack gap="md">
      <Row justify="between">
        <Heading>Triad Workbench</Heading>
        <Badge tone={activeCount > 0 ? 'warning' : 'success'}>
          {activeCount > 0 ? `${activeCount} working` : 'Idle'}
        </Badge>
      </Row>
      <Text>Layer: L1 Official Plugin · Default Tier: {read(defaultTier)}</Text>
      {updated ? <Text tone="muted">Worker synced: {updated}</Text> : null}
      <Row gap="xs">
        <Button onClick={() => void refreshSummary()} variant="secondary">
          Refresh status
        </Button>
      </Row>
    </Stack>
  )
}
