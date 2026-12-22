import { Languages } from 'lucide-react'
import { languageNames } from '@/components/languages/language-pack-options'
import { useUiLanguageSelection } from '@/components/languages/use-ui-language-selection'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { getUiLanguageChoiceLabel, UI_LANGUAGE_CHOICES } from '@/i18n/supported-languages'
import { useTranslate } from '@/i18n/use-translate'
import { usePluginLanguagePacks } from '@/store/plugins/localization/plugin-language-packs'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { normalizeUiLanguage } from '../../../../shared/i18n/ui-language'

type TriadLanguageOption = { value: string; label: string; lang?: string }

export function TriadLanguageSelect(): React.JSX.Element {
  const t = useTranslate()
  const uiLanguage = normalizeUiLanguage(
    useAppStoreKey('settings', (settings) => settings?.uiLanguage ?? 'system')
  )
  const packs = usePluginLanguagePacks()
  const { selecting, error, choose } = useUiLanguageSelection({
    onboarding: false,
    onClose: () => {},
    disabled: false
  })
  const label = t('settings.appearance.language.title', 'Language')
  const options: TriadLanguageOption[] = [
    ...UI_LANGUAGE_CHOICES.map((choice) => ({
      value: choice.value,
      label: getUiLanguageChoiceLabel(choice, t),
      ...(choice.value === 'system' ? {} : { lang: choice.value })
    })),
    ...packs.map((pack) => ({
      value: pack.id,
      label: languageNames(pack.locale).native,
      lang: pack.locale
    }))
  ]
  const handleChange = (value: string): void => {
    const language = normalizeUiLanguage(value)
    const option = options.find((candidate) => candidate.value === language)
    void choose(language, option?.label ?? value)
  }
  return (
    <Select value={uiLanguage} disabled={selecting !== null} onValueChange={handleChange}>
      <SelectTrigger
        size="sm"
        aria-label={label}
        title={error ?? label}
        data-triad-language-select=""
      >
        <Languages className="size-3.5 shrink-0" aria-hidden="true" />
        <span className="hidden sm:inline">
          <SelectValue />
        </span>
      </SelectTrigger>
      <SelectContent position="popper" align="end">
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value} lang={option.lang}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
