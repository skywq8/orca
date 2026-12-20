import { useEffect } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { Switch } from '@/components/ui/switch'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { shortcutPlatform } from '@/app-shell/chrome/app-window-chrome'
import { getKeybindingContext } from '@/lib/app-commands/app-command-handlers'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { isModalBackdropShown } from '@/lib/overlay-interaction/visible-overlay'
import { isSecondaryAppWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store/index'
import { useTriadStudioStore } from '@/store/triad-studio/triad-studio-store'
import { TRIAD_DEFAULT_KEYBINDING } from '../../../../shared/triad-studio/triad-channels'
import { keybindingMatchesInput } from '../../../../shared/keybindings/matching-input'

const SHORTCUT_LABEL = shortcutPlatform === 'darwin' ? 'Cmd+Alt+M' : 'Ctrl+Alt+M'

export function useTriadModeShortcut(): void {
  useEffect(() => {
    if (isSecondaryAppWindow()) {
      return
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (
        event.defaultPrevented ||
        event.repeat ||
        event.isComposing ||
        event.key === 'Process' ||
        event.getModifierState('AltGraph') ||
        isModalBackdropShown()
      ) {
        return
      }
      if (
        event.target instanceof Element &&
        event.target.closest('[data-shortcut-recorder-active]') !== null
      ) {
        return
      }
      const policy = useAppStore.getState().settings?.terminalShortcutPolicy ?? 'orca-first'
      if (getKeybindingContext(event.target) === 'terminal' && policy === 'terminal-first') {
        return
      }
      if (!keybindingMatchesInput(TRIAD_DEFAULT_KEYBINDING, event, shortcutPlatform)) {
        return
      }
      event.preventDefault()
      event.stopImmediatePropagation()
      useTriadStudioStore.getState().toggleTriadMode()
    }
    addAppKeyListener('keydown', onKeyDown)
    return () => removeAppKeyListener('keydown', onKeyDown)
  }, [])
}

export function TriadModeSwitch(): React.JSX.Element | null {
  const t = useTranslate()
  const triadModeOpen = useTriadStudioStore((s) => s.triadModeOpen)
  const setTriadModeOpen = useTriadStudioStore((s) => s.setTriadModeOpen)

  if (isSecondaryAppWindow()) {
    return null
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div className="right-sidebar-header-no-drag flex shrink-0 items-center gap-1.5 px-1.5">
          <span className="text-[11px] font-medium text-muted-foreground select-none">
            {t('triad.switch.label', 'Triad')}
          </span>
          <Switch
            size="compact"
            checked={triadModeOpen}
            onCheckedChange={setTriadModeOpen}
            aria-label={
              triadModeOpen
                ? t('triad.switch.exitAria', 'Exit Triad Mode')
                : t('triad.switch.enterAria', 'Enter Triad Mode')
            }
          />
        </div>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6}>
        {triadModeOpen
          ? t('triad.switch.exitTooltip', 'Exit Triad Mode ({{shortcut}})', {
              shortcut: SHORTCUT_LABEL
            })
          : t('triad.switch.enterTooltip', 'Enter Triad Mode ({{shortcut}})', {
              shortcut: SHORTCUT_LABEL
            })}
      </TooltipContent>
    </Tooltip>
  )
}
