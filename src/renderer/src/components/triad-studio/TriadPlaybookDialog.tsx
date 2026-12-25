import { useState } from 'react'
import { errorMessage } from '../../../../shared/errors/error-message'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import type { TriadDagTemplate } from '../../../../shared/triad-studio/triad-dag-contract'
import {
  exportTriadPlaybookJson,
  normalizeTriadPlaybookMeta,
  parseTriadPlaybookJson,
  type TriadPlaybookDocument,
  type TriadPlaybookMeta
} from '../../../../shared/triad-studio/triad-playbook-meta'

export type TriadPlaybookDialogMode = 'edit-meta' | 'import-export'
export type TriadPlaybookDialogPage = 'export' | 'import'

export type TriadPlaybookDialogProps = {
  open: boolean
  mode: TriadPlaybookDialogMode
  template?: TriadDagTemplate | undefined
  meta?: TriadPlaybookMeta | undefined
  initialPage?: TriadPlaybookDialogPage | undefined
  onOpenChange: (open: boolean) => void
  onSave: (template: TriadDagTemplate, meta: TriadPlaybookMeta | undefined) => void | Promise<void>
  onImport: (document: TriadPlaybookDocument) => void | Promise<void>
}

type BodyProps = Omit<TriadPlaybookDialogProps, 'open'>
const ALERT = 'text-2xs break-words text-triad-danger'
const CHECKBOX_ID = 'triad-playbook-default'
const FIELD = 'block space-y-1'
const LABEL = 'block text-2xs font-medium text-triad-text-2'

function Field(props: { l: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <label className={FIELD}>
      <span className={LABEL}>{props.l}</span>
      {props.children}
    </label>
  )
}

function stripDefault(meta?: TriadPlaybookMeta): TriadPlaybookMeta | undefined {
  const copy: TriadPlaybookMeta = meta === undefined ? {} : { ...meta }
  // Imported playbooks must not claim the local default slot.
  delete copy.isDefault
  return Object.keys(copy).length > 0 ? copy : undefined
}

function TriadPlaybookDialogBody(props: BodyProps): React.JSX.Element {
  const { mode, template, meta, initialPage, onOpenChange, onSave, onImport } = props
  const t = useTranslate()
  const editMeta = mode === 'edit-meta'
  const [page, setPage] = useState<TriadPlaybookDialogPage>(initialPage ?? 'export')
  const [name, setName] = useState(template?.name ?? '')
  const [desc, setDesc] = useState(meta?.description ?? '')
  const [tags, setTags] = useState((meta?.tags ?? []).join(', '))
  const [isDefault, setIsDefault] = useState(meta?.isDefault === true)
  const [importText, setImportText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const exported =
    editMeta || template === undefined ? undefined : exportTriadPlaybookJson(template, meta)
  const title = editMeta
    ? t('triad.playbook.editTitle', 'Edit playbook details')
    : t('triad.playbook.importExportTitle', 'Import / export playbook')
  const descText = t(
    'triad.playbook.dialogDescription',
    'Edit details or move this workflow as JSON.'
  )
  const jsonLabel = t('triad.playbook.jsonLabel', 'Playbook JSON')
  const closeLabel = t('triad.playbook.close', 'Close')
  const saveLabel = t('triad.playbook.save', 'Save')
  const importLabel = t('triad.playbook.importButton', 'Import playbook')
  const copyLabel = t('triad.playbook.copyJson', 'Copy JSON')
  const text = page === 'export' && exported?.ok === true ? exported.value : importText
  const shownError = error ?? (exported?.ok === false ? exported.message : null)
  const canImport = importText.trim().length > 0

  const run = (work: () => void | Promise<void>): void => {
    void Promise.resolve()
      .then(work)
      .then(
        () => onOpenChange(false),
        (caught: unknown) => setError(errorMessage(caught))
      )
  }

  const submitMeta = (): void => {
    if (template === undefined) {
      return
    }
    const trimmed = name.trim()
    if (trimmed.length === 0) {
      setError(t('triad.playbook.nameRequired', 'Playbook name is required.'))
      return
    }
    const tagList = tags
      .split(/[,，]/)
      .map((tag) => tag.trim())
      .filter((tag) => tag.length > 0)
    const normalized = normalizeTriadPlaybookMeta({
      description: desc,
      tags: tagList,
      isDefault,
      updatedAt: Date.now()
    })
    if (!normalized.ok) {
      setError(normalized.message)
      return
    }
    run(() => onSave({ ...template, name: trimmed }, normalized.value))
  }

  const runImport = (): void => {
    const raw = importText.trim()
    const parsed = parseTriadPlaybookJson(raw)
    if (!parsed.ok) {
      setError(parsed.message)
      return
    }
    const clean = stripDefault(parsed.value.meta)
    const document =
      clean === undefined
        ? { template: parsed.value.template }
        : { template: parsed.value.template, meta: clean }
    run(() => onImport(document))
  }

  const loadFile = async (event: React.ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0]
    if (file !== undefined) {
      setImportText(await file.text())
      setError(null)
    }
  }

  const pickPage = (value: string): void => {
    setPage(value === 'import' ? 'import' : 'export')
    setError(null)
  }
  const close = (): void => onOpenChange(false)
  const onDefault = (checked: boolean | 'indeterminate'): void => setIsDefault(checked === true)
  return (
    <>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{descText}</DialogDescription>
      </DialogHeader>
      {editMeta ? (
        <div className="space-y-2">
          <Field l={t('triad.playbook.name', 'Name')}>
            <Input value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field l={t('triad.playbook.description', 'Description')}>
            <Textarea rows={2} value={desc} onChange={(e) => setDesc(e.target.value)} />
          </Field>
          <Field l={t('triad.playbook.tags', 'Tags (comma-separated)')}>
            <Input value={tags} onChange={(e) => setTags(e.target.value)} />
          </Field>
          <label
            htmlFor={CHECKBOX_ID}
            className="flex items-center gap-2 text-2xs text-triad-text-2"
          >
            <Checkbox id={CHECKBOX_ID} checked={isDefault} onCheckedChange={onDefault} />
            {t('triad.playbook.defaultFlag', 'Set as default playbook')}
          </label>
        </div>
      ) : (
        <div className="space-y-2">
          <Tabs value={page} onValueChange={pickPage}>
            <TabsList size="sm" variant="line" className="self-start">
              <TabsTrigger value="export">{t('triad.playbook.tabExport', 'Export')}</TabsTrigger>
              <TabsTrigger value="import">{t('triad.playbook.tabImport', 'Import')}</TabsTrigger>
            </TabsList>
          </Tabs>
          {page === 'import' ? (
            <Field l={t('triad.playbook.fileLabel', 'Load from .json file')}>
              <Input type="file" accept=".json" onChange={(e) => void loadFile(e)} />
            </Field>
          ) : null}
          <Textarea
            variant="code"
            rows={12}
            readOnly={page === 'export'}
            value={text}
            aria-label={jsonLabel}
            placeholder={
              page === 'import'
                ? t('triad.playbook.importPlaceholder', 'Paste JSON here')
                : undefined
            }
            onChange={(e) => setImportText(e.target.value)}
          />
          {page === 'export' && exported?.ok === true ? (
            <CopyTextButton showLabel text={exported.value} label={copyLabel} />
          ) : null}
        </div>
      )}
      {shownError === null ? null : (
        <p role="alert" className={ALERT}>
          {shownError}
        </p>
      )}
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={close}>
          {closeLabel}
        </Button>
        {editMeta ? (
          <Button type="button" disabled={template === undefined} onClick={submitMeta}>
            {saveLabel}
          </Button>
        ) : null}
        {!editMeta && page === 'import' ? (
          <Button type="button" disabled={!canImport} onClick={runImport}>
            {importLabel}
          </Button>
        ) : null}
      </DialogFooter>
    </>
  )
}

export function TriadPlaybookDialog(props: TriadPlaybookDialogProps): React.JSX.Element {
  const { open, ...body } = props
  const key = `${body.mode}:${body.template?.id ?? ''}:${body.initialPage ?? 'export'}`
  return (
    <Dialog open={open} onOpenChange={body.onOpenChange}>
      <DialogContent size="form" scrollable className="sm:max-w-[560px]">
        <TriadPlaybookDialogBody key={key} {...body} />
      </DialogContent>
    </Dialog>
  )
}
