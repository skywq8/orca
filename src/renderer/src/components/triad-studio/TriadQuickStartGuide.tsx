import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'

const STORAGE_KEY = 'triad.quickStartDismissed'

function readDismissed(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

export function TriadQuickStartGuide(): React.JSX.Element | null {
  const t = useTranslate()
  const [dismissed, setDismissed] = useState(readDismissed)
  if (dismissed) {
    return null
  }
  const dismiss = (): void => {
    setDismissed(true)
    try {
      window.localStorage.setItem(STORAGE_KEY, '1')
    } catch {
      // Ignore storage failures in restricted contexts.
    }
  }
  return (
    <div
      data-triad-quick-start=""
      className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-triad-border bg-triad-panel-field px-3 py-1.5 text-2xs text-triad-text-2"
    >
      <span>
        {t(
          'triad.guide.steps',
          'Quick start: ① Select a project above → ② Enter your goal → ③ Click Run team'
        )}
      </span>
      <Button type="button" size="xs" variant="ghost" onClick={dismiss}>
        {t('triad.guide.dismiss', 'Got it')}
      </Button>
    </div>
  )
}
