import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { TriadAutoLoopPolicy } from './triad-auto-loop'

const POLICIES: readonly TriadAutoLoopPolicy[] = ['off', 'on-failure', 'failure-and-reject']

function isAutoLoopPolicy(value: string): value is TriadAutoLoopPolicy {
  return POLICIES.some((policy) => policy === value)
}

function policyLabel(t: Translate, policy: TriadAutoLoopPolicy): string {
  if (policy === 'off') {
    return t('triad.autoLoop.off', 'Off')
  }
  if (policy === 'on-failure') {
    return t('triad.autoLoop.onFailure', 'On failure')
  }
  return t('triad.autoLoop.failureAndReject', 'Failure and reject')
}

export type TriadAutoLoopPolicySelectProps = {
  value: TriadAutoLoopPolicy
  onChange: (value: TriadAutoLoopPolicy) => void
  disabled?: boolean
}

export function TriadAutoLoopPolicySelect(
  props: TriadAutoLoopPolicySelectProps
): React.JSX.Element {
  const { value, onChange, disabled } = props
  const t = useTranslate()
  const label = t('triad.autoLoop.label', 'Auto-loop')
  const handleChange = (next: string): void => {
    if (isAutoLoopPolicy(next)) {
      onChange(next)
    }
  }
  return (
    <div className="flex items-center gap-1.5">
      <span className="text-2xs text-triad-text-2">{label}</span>
      <Select value={value} disabled={disabled} onValueChange={handleChange}>
        <SelectTrigger size="sm" aria-label={label} title={label}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {POLICIES.map((policy) => (
            <SelectItem key={policy} value={policy}>
              {policyLabel(t, policy)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}
