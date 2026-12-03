/**
 * Journal → Day: the reflection on the left (template picker, every block with
 * its own control, the diary) and the observed day on the right, so the entry
 * is written against what really happened. `+ Cite` drops a session into the diary.
 */
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type MutableRefObject } from 'react'
import { Plus } from 'lucide-react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import type { JournalEntryWrite, JournalField, JournalFieldType, JournalTemplate, JournalValue, PeriodSummary, SystemBridge } from '../../bridge'
import type { DaySummary } from '../day/types'
import type { TimelineSession } from '../day/timeline-model'
import { JournalCheckinsCard } from '../pomodoro/CheckinsPanel'
import { JournalAnalyticsCard } from './JournalAnalyticsCard'
import { JournalFieldControl } from './JournalFieldControl'
import { clearDraft, draftKey, readDraft, writeDraft } from './drafts'
import {
  CADENCES, FIELD_TYPES, appendLine, blankField, canonicalTemplate, citeLine, dayTotals, diaryField, emptyJournal,
  fieldValue, journalMarkdown, periodEnd, periodStart, periodTotals, withFieldValue,
} from './model'

export function downloadMarkdown(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }))
  const a = document.createElement('a'); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000)
}
const clock = (ms: number) => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` }

export function TemplatePicker({ templates, value, onChange, id = 'jr-template' }: { templates: JournalTemplate[]; value: string; onChange(id: string): void; id?: string }) {
  return <Select value={value} onValueChange={onChange}>
    <SelectTrigger id={id} className="jr-template-select" aria-label="Template"><SelectValue placeholder="Template" /></SelectTrigger>
    <SelectContent>
      {CADENCES.map(c => {
        const list = templates.filter(t => t.cadence === c.id)
        return list.length ? <SelectGroup key={c.id}><SelectLabel>{c.label}</SelectLabel>{list.map(t => <SelectItem key={t.id} value={t.id}>{t.name}</SelectItem>)}</SelectGroup> : null
      })}
    </SelectContent>
  </Select>
}

/** `+ Add question`: one new block straight onto the active template. */
export function AddQuestion({ template, system, onSaved, label = 'Add question', variant = 'outline' }: {
  template: JournalTemplate; system: SystemBridge; onSaved(templates: JournalTemplate[], field: JournalField): void; label?: string; variant?: 'outline' | 'ghost' | 'default'
}) {
  const [open, setOpen] = useState(false)
  const [question, setQuestion] = useState('')
  const [type, setType] = useState<JournalFieldType>('rating')
  const [choices, setChoices] = useState('')
  const [scale, setScale] = useState('5')
  const [unit, setUnit] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const full = template.fields.length >= 32
  const options = choices.split(',').map(c => c.trim()).filter(Boolean)
  const ready = question.trim() && !full && (!(type === 'select' || type === 'multiselect') || options.length > 0)
  async function add() {
    if (!ready) return
    setBusy(true); setError('')
    let field = blankField(type, question.trim().slice(0, 80), template.fields.map(f => f.id))
    if (type === 'select' || type === 'multiselect') field = { ...field, options: [...new Set(options.map(o => o.slice(0, 48)))].slice(0, 24) }
    if (type === 'rating') field = { ...field, min: 1, max: Number(scale) }
    if (type === 'number' && unit.trim()) field = { ...field, unit: unit.trim().slice(0, 16) }
    // New blocks go above the diary, which stays last.
    const diary = template.fields.findIndex(f => f.id === 'notes')
    const fields = [...template.fields]; fields.splice(diary < 0 ? fields.length : diary, 0, field)
    try {
      const { templates } = await system.journalTemplateSave(canonicalTemplate({ ...template, fields }))
      onSaved(templates, field); setOpen(false); setQuestion(''); setChoices(''); setUnit('')
    } catch { setError('The block could not be added. Check the choices and try again.') }
    finally { setBusy(false) }
  }
  return <Popover open={open} onOpenChange={next => { setOpen(next); setError('') }}>
    <PopoverTrigger asChild><Button variant={variant} size="sm" className="jr-add" disabled={full}><Plus />{label}</Button></PopoverTrigger>
    <PopoverContent align="end" className="jr-pop w-[320px]">
      <form className="jr-pop__form" onSubmit={e => { e.preventDefault(); void add() }}>
        <p className="jr-pop__title">New block in {template.name}</p>
        <div className="jr-pop__row"><Label htmlFor="jr-new-question">Question or label</Label>
          <Input id="jr-new-question" autoFocus maxLength={80} placeholder="Did I train today?" value={question} onChange={e => setQuestion(e.target.value)} /></div>
        <div className="jr-pop__row"><Label htmlFor="jr-new-type">Answer as</Label>
          <Select value={type} onValueChange={value => setType(value as JournalFieldType)}>
            <SelectTrigger id="jr-new-type" className="w-full"><SelectValue /></SelectTrigger>
            <SelectContent>{FIELD_TYPES.map(t => <SelectItem key={t.id} value={t.id}>{t.label}</SelectItem>)}</SelectContent>
          </Select></div>
        {(type === 'select' || type === 'multiselect') && <div className="jr-pop__row"><Label htmlFor="jr-new-choices">Choices, separated by commas</Label>
          <Input id="jr-new-choices" placeholder="Gym, Run, Rest" value={choices} onChange={e => setChoices(e.target.value)} /></div>}
        {type === 'rating' && <div className="jr-pop__row"><span className="jr-pop__label">Scale</span>
          <ToggleGroup type="single" variant="outline" size="sm" value={scale} onValueChange={value => { if (value) setScale(value) }} aria-label="Rating scale">
            <ToggleGroupItem value="5">1–5</ToggleGroupItem><ToggleGroupItem value="10">1–10</ToggleGroupItem>
          </ToggleGroup></div>}
        {type === 'number' && <div className="jr-pop__row"><Label htmlFor="jr-new-unit">Unit (optional)</Label>
          <Input id="jr-new-unit" maxLength={16} placeholder="km, pages, €" value={unit} onChange={e => setUnit(e.target.value)} /></div>}
        {error && <p className="jr-error" role="alert">{error}</p>}
        <div className="jr-pop__actions"><Button type="button" variant="ghost" size="sm" onClick={() => setOpen(false)}>Cancel</Button><Button type="submit" size="sm" disabled={!ready || busy}>{busy ? 'Adding…' : 'Add block'}</Button></div>
      </form>
    </PopoverContent>
  </Popover>
}

export function JournalDayView({ date, template, templates, system, day, dayError, period, periodError, onTemplate, onTemplates, onSaved, exportRef }: {
  date: string
  template: JournalTemplate
  templates: JournalTemplate[]
  system: SystemBridge
  day: DaySummary | null
  dayError: string
  period: PeriodSummary | null
  periodError: string
  onTemplate(id: string): void
  onTemplates(templates: JournalTemplate[]): void
  onSaved(): void
  exportRef: MutableRefObject<(() => void) | null>
}) {
  const entryDay = periodStart(template.cadence, date)
  const key = draftKey(entryDay, template.id)
  const [entry, setEntry] = useState<JournalEntryWrite>(() => emptyJournal(entryDay, template))
  const [loading, setLoading] = useState(true)
  const [readable, setReadable] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const generation = useRef(0)
  const dirty = useRef(false)
  const edits = useRef(0)
  const entryRef = useRef(entry)
  entryRef.current = entry

  useEffect(() => {
    const request = ++generation.current
    setLoading(true); setBusy(false); setReadable(false); setError(''); setStatus(''); dirty.current = false
    system.journalRead({ day: entryDay, template_id: template.id }).then(({ updated_at_ms, ...value }) => {
      if (request !== generation.current) return
      const draft = readDraft(key)
      setEntry(draft ?? value); dirty.current = !!draft; setReadable(true)
      setStatus(draft ? 'Unsaved changes' : updated_at_ms ? `Saved ${clock(updated_at_ms)}` : '')
    }, () => { if (request === generation.current) setError('This entry could not be loaded. Reopen the day to retry.') })
      .finally(() => { if (request === generation.current) setLoading(false) })
    return () => { generation.current++ }
  }, [entryDay, key, template.id, system])
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (dirty.current) { e.preventDefault(); e.returnValue = '' } }
    window.addEventListener('beforeunload', warn); return () => window.removeEventListener('beforeunload', warn)
  }, [])

  const change = useCallback((field: JournalField, value: JournalValue) => {
    setEntry(current => { const next = withFieldValue(current, field, value); writeDraft(key, next); return next })
    edits.current++; dirty.current = true; setStatus('Unsaved changes')
  }, [key])

  async function save() {
    if (!readable || busy) return
    const request = generation.current, revision = edits.current
    setBusy(true); setError('')
    try {
      const saved = await system.journalSave({ ...entryRef.current, day: entryDay, template_id: template.id, cadence: template.cadence, values: entryRef.current.values ?? {} })
      if (request !== generation.current) return
      if (revision === edits.current) { dirty.current = false; clearDraft(key); setStatus(`Saved ${clock(saved.updated_at_ms)}`) }
      onSaved()
    } catch { if (request === generation.current) setError('This entry could not be saved. Your text is still here.') }
    finally { if (request === generation.current) setBusy(false) }
  }
  const ranged = template.cadence === 'weekly' || template.cadence === 'monthly'
  const observed = ranged ? (period ? periodTotals([period], entryDay, periodEnd(template.cadence, date)) : null) : day && day.date === date ? dayTotals(day) : null
  exportRef.current = readable ? () => downloadMarkdown(`vigil-journal-${entryDay}-${template.id}.md`, journalMarkdown(entryRef.current, template, observed, ranged ? null : day)) : null

  const diary = diaryField(template)
  const cite = useCallback((session: TimelineSession) => {
    if (!diary) return
    const current = fieldValue(entryRef.current, diary)
    change(diary, appendLine(typeof current === 'string' ? current : '', citeLine(session)))
    setStatus(`Cited into ${diary.label} · unsaved`)
  }, [change, diary])

  const onKey = (event: KeyboardEvent) => { if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') { event.preventDefault(); void save() } }
  return <div className="jr-day">
    <section className="jr-sheet" aria-label={`${template.name} entry`} onKeyDown={onKey}>
      <div className="jr-sheet__bar">
        <TemplatePicker templates={templates} value={template.id} onChange={onTemplate} />
        <span className="jr-muted jr-sheet__desc">{template.description}</span>
        <AddQuestion template={template} system={system} onSaved={templates => onTemplates(templates)} />
      </div>
      <JournalCheckinsCard day={date} />
      {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
      {loading ? <div className="jr-sheet__loading"><Skeleton className="h-[64px] w-full" /><Skeleton className="h-[64px] w-full" /><Skeleton className="h-[160px] w-full" /></div>
        : <form className="jr-fields" onSubmit={e => { e.preventDefault(); void save() }}>
          {template.fields.map(field => <JournalFieldControl key={field.id} field={field} value={fieldValue(entry, field)} onChange={change} />)}
          <div className="jr-sheet__foot">
            <Button type="submit" disabled={busy || !readable}>{busy ? 'Saving…' : 'Save entry'}</Button>
            <span className="jr-status" role="status">{status}</span>
            <kbd className="jr-kbd">Ctrl S</kbd>
          </div>
        </form>}
    </section>
    <JournalAnalyticsCard date={date} cadence={template.cadence} day={day} dayError={dayError} period={period} periodError={periodError}
      onCite={diary && readable ? cite : undefined} citeLabel={diary?.label} />
  </div>
}
