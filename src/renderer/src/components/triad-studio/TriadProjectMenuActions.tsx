import { ChevronDown, FolderPlus, MessageSquarePlus, Plus, Users } from 'lucide-react'
import type { AddRepoDialogEntryRequest } from '@/components/sidebar/project-admission/dialog/add-repo-dialog-types'
import { AddProjectMenu } from '@/components/sidebar/project-admission/menu/AddProjectMenu'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'

export type TriadProjectMenuActionsProps = {
  onOpenAddProjectRequest: (request: AddRepoDialogEntryRequest) => void
  onNewTriadDiscuss: () => void
  onNewOrcaChat: () => void
}

export function TriadProjectMenuActions(props: TriadProjectMenuActionsProps): React.JSX.Element {
  const { onOpenAddProjectRequest, onNewTriadDiscuss, onNewOrcaChat } = props
  const t = useTranslate()
  const addLabel = t('triad.topbar.addProject', 'Add project')
  const newChatLabel = t('triad.topbar.newChat', 'New chat')
  const triadChatLabel = t('triad.topbar.newTriadChat', 'New Triad group chat')
  const triadChatHint = t('triad.topbar.newTriadChatHint', 'Multi-model Triad discussion')
  const orcaChatLabel = t('triad.topbar.newOrcaChat', 'New Orca workspace chat')
  const orcaChatHint = t('triad.topbar.newOrcaChatHint', 'Opens the Orca composer')
  return (
    <>
      <AddProjectMenu onOpenEntryRequest={onOpenAddProjectRequest}>
        <Button type="button" variant="outline" size="xs" aria-label={addLabel} title={addLabel}>
          <FolderPlus aria-hidden="true" />
          <span className="hidden lg:inline">{addLabel}</span>
        </Button>
      </AddProjectMenu>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="xs"
            aria-label={newChatLabel}
            title={newChatLabel}
          >
            <Plus aria-hidden="true" />
            <span className="hidden lg:inline">{newChatLabel}</span>
            <ChevronDown aria-hidden="true" className="size-3 opacity-70" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" sideOffset={6} className="w-56">
          <DropdownMenuItem onSelect={onNewTriadDiscuss}>
            <Users aria-hidden="true" className="size-3.5" />
            <span className="flex min-w-0 flex-col">
              <span>{triadChatLabel}</span>
              <span className="text-2xs text-triad-text-3">{triadChatHint}</span>
            </span>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={onNewOrcaChat}>
            <MessageSquarePlus aria-hidden="true" className="size-3.5" />
            <span className="flex min-w-0 flex-col">
              <span>{orcaChatLabel}</span>
              <span className="text-2xs text-triad-text-3">{orcaChatHint}</span>
            </span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  )
}
