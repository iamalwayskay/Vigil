/**
 * Journal → Table: every entry as one row of a database table (Facet Table),
 * with the properties you choose as columns beside what the tracker observed
 * for that day, week or month. A row opens the entry in Day.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { Columns3, Download, Plus, Search } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Calendar } from '@/components/ui/calendar'
import { Checkbox } from '@/components/ui/checkbox'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import type { JournalCadence, JournalEntry, JournalField, JournalTemplate, JournalValue, PeriodSummary, RendererBridge, SystemBridge } from '../../bridge'
import { fmtShort, isoDate } from '../day/format'
import { AddQuestion, TemplatePicker, downloadMarkdown } from './JournalDayView'
import {
  CADENCES, cadenceLabel, defaultTemplate, fieldValue, formatValue, isEmptyValue, journalBatchMarkdown,
  mediumDate, periodEnd, periodTotals, shortDate, type ObservedTotals,
} from './model'

const COLUMNS_KEY = 'vigil.journal.columns.v2'
const METRICS = [['observed', 'Observed'], ['focus', 'Focus'], ['distraction', 'Distraction']] as const
type Metric = typeof METRICS[number][0]
interface Column { key: string; label: string; field?: JournalField; metric?: Metric }

type Visible = Partial<Record<JournalCadence | 'all', string[]>>
/** Chosen columns per filter (All, Daily, Weekly…), so each view keeps its own set. */
function savedColumns(): Visible {
  try {
    const value = JSON.parse(window.localStorage.getItem(COLUMNS_KEY) ?? '{}')
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
    return Object.fromEntries(Object.entries(value).filter(([key, list]) => (key === 'all' || CADENCES.some(c => c.id === key)) && Array.isArray(list) && list.every(v => typeof v === 'string')).map(([key, list]) => [key, (list as string[]).slice(0, 64)]))
  } catch { return {} }
}
/** Rating, dial and choice blocks are the natural columns; text stays in the excerpt. */
const defaultVisible = (field: JournalField) => ['rating', 'slider', 'select'].includes(field.type)

function Cell({ field, value }: { field: JournalField; value: JournalValue }) {
  if (isEmptyValue(value)) return <span className="jr-cell-empty">–</span>
  if (field.type === 'slider' && typeof value === 'number') {
    const min = field.min ?? 0, max = field.max ?? 100
    return <span className="jr-cell-dial"><span className="jr-cell-dial__bar"><span style={{ width: `${Math.max(0, Math.min(100, ((value - min) / (max - min || 1)) * 100))}%` }} /></span><span className="tabular-nums">{formatValue(field, value)}</span></span>
  }
  if (field.type === 'rating' && typeof value === 'number') return <span className="tabular-nums">{value}<span className="jr-muted"> / {field.max ?? 5}</span></span>
  if (field.type === 'boolean') return <span>{value === true ? 'Yes' : 'No'}</span>
  if (field.type === 'select' || field.type === 'multiselect') return <span className="jr-cell-tags">{(Array.isArray(value) ? value : [String(value)]).map(v => <Badge key={v} variant="outline">{v}</Badge>)}</span>
  return <span className="jr-cell-text" title={formatValue(field, value)}>{formatValue(field, value)}</span>
}

function excerpt(entry: JournalEntry, template: JournalTemplate | undefined): string {
  const long = (template?.fields ?? []).filter(f => f.type === 'textarea' || f.type === 'text')
  for (const id of ['notes', ...long.map(f => f.id), 'wins', 'friction']) {
    const field = long.find(f => f.id === id) ?? { id, type: 'textarea' } as JournalField
    const value = fieldValue(entry, field)
    if (typeof value === 'string' && value.trim()) return value.replace(/[#*_>`-]+/g, ' ').replace(/\s+/g, ' ').trim()
  }
  return ''
}

export function JournalTableView({ system, bridge, templates, today, revision, onOpen, onTemplates }: {
  system: SystemBridge
  bridge: RendererBridge
  templates: JournalTemplate[]
  today: string
  revision: number
  onOpen(day: string, templateId: string): void
  onTemplates(templates: JournalTemplate[]): void
}) {
  const [query, setQuery] = useState('')
  const [cadence, setCadence] = useState<JournalCadence | 'all'>('all')
  const [entries, setEntries] = useState<JournalEntry[] | null>(null)
  const [error, setError] = useState('')
  const [chosen, setChosen] = useState<Visible>(savedColumns)
  const [periods, setPeriods] = useState<PeriodSummary[]>([])
  const [creating, setCreating] = useState(false)
  const [newTemplate, setNewTemplate] = useState(() => defaultTemplate(templates)?.id ?? '')
  const periodCache = useRef(new Map<string, PeriodSummary>())

  useEffect(() => {
    let active = true
    const timer = setTimeout(() => {
      system.journalList({ limit: 100, ...(query ? { q: query } : {}), ...(cadence !== 'all' ? { cadence } : {}) })
        .then(value => { if (active) { setEntries(value.entries); setError('') } }, () => { if (active) setError('Entries could not be loaded.') })
    }, query ? 200 : 0)
    return () => { active = false; clearTimeout(timer) }
  }, [query, cadence, revision, system])

  // Observed totals come from month summaries: at most six, read one at a time and kept for this visit.
  useEffect(() => {
    if (!entries?.length) return
    let active = true
    const months = [...new Set(entries.flatMap(e => [e.day.slice(0, 7), periodEnd(e.cadence, e.day).slice(0, 7)]))].sort().reverse().slice(0, 6)
    void (async () => {
      for (const month of months) {
        if (!active) return
        if (!periodCache.current.has(month)) {
          try { periodCache.current.set(month, await bridge.getPeriod('month', month === today.slice(0, 7) ? today : `${month}-01`)) } catch { continue }
        }
      }
      if (active) setPeriods([...periodCache.current.values()])
    })()
    return () => { active = false }
  }, [entries, bridge, today])

  const byId = useMemo(() => new Map(templates.map(t => [t.id, t])), [templates])
  const shown = useMemo(() => cadence === 'all' ? templates : templates.filter(t => t.cadence === cadence), [templates, cadence])
  const columns = useMemo<Column[]>(() => {
    const seen = new Map<string, Column>()
    for (const t of shown) for (const field of t.fields) if (field.type !== 'textarea' && !seen.has(field.id)) seen.set(field.id, { key: `field:${field.id}`, label: field.label, field })
    return [...seen.values(), { key: 'excerpt', label: 'Excerpt' }, ...METRICS.map(([metric, label]) => ({ key: `metric:${metric}`, label, metric }))]
  }, [shown])
  // Until chosen, a filter shows its default template's rating, dial and choice blocks, the excerpt and the observed totals.
  const lead = defaultTemplate(templates, cadence === 'all' ? 'daily' : cadence)
  const visible = chosen[cadence] ?? ['excerpt', ...METRICS.map(([m]) => `metric:${m}`), ...(lead?.fields ?? []).filter(defaultVisible).map(f => `field:${f.id}`)]
  const isVisible = (column: Column) => visible.includes(column.key)
  const choose = (keys: string[]) => {
    const next = { ...chosen, [cadence]: [...new Set(keys)].slice(0, 64) }
    setChosen(next)
    try { window.localStorage.setItem(COLUMNS_KEY, JSON.stringify(next)) } catch { /* this tab only */ }
  }
  const toggle = (column: Column) => choose(visible.includes(column.key) ? visible.filter(k => k !== column.key) : [...visible, column.key])
  const active = columns.filter(isVisible)
  const observed = (entry: JournalEntry): ObservedTotals | null => periodTotals(periods, entry.day, periodEnd(entry.cadence, entry.day))
  const target = cadence === 'all' ? defaultTemplate(templates) : defaultTemplate(templates, cadence)
  const list = entries ?? []

  return <div className="jr-table">
    <div className="jr-toolbar">
      <div className="jr-search"><Search aria-hidden="true" /><Input aria-label="Search entries" placeholder="Search entries" value={query} onChange={e => setQuery(e.target.value)} /></div>
      <ToggleGroup type="single" variant="outline" size="sm" className="jr-filter" value={cadence} aria-label="Cadence" onValueChange={value => { if (value) setCadence(value as JournalCadence | 'all') }}>
        <ToggleGroupItem value="all">All</ToggleGroupItem>
        {CADENCES.filter(c => templates.some(t => t.cadence === c.id)).map(c => <ToggleGroupItem key={c.id} value={c.id}>{c.label}</ToggleGroupItem>)}
      </ToggleGroup>
      <div className="jr-toolbar__end">
        <Popover>
          <PopoverTrigger asChild><Button variant="outline" size="sm"><Columns3 />Columns</Button></PopoverTrigger>
          <PopoverContent align="end" className="jr-pop jr-columns w-[260px]">
            <p className="jr-pop__title">Columns</p>
            <ul>{columns.map(column => <li key={column.key}><label className="jr-columns__row"><Checkbox checked={isVisible(column)} onCheckedChange={() => toggle(column)} aria-label={column.label} /><span>{column.label}</span>{column.metric && <span className="jr-muted">observed</span>}</label></li>)}</ul>
          </PopoverContent>
        </Popover>
        {target && <AddQuestion template={target} system={system} label="Add property" onSaved={(next, field) => {
          onTemplates(next)
          choose([...visible, `field:${field.id}`])
        }} />}
        <Popover open={creating} onOpenChange={setCreating}>
          <PopoverTrigger asChild><Button variant="outline" size="sm"><Plus />New entry</Button></PopoverTrigger>
          <PopoverContent align="end" className="jr-pop jr-new w-auto">
            <p className="jr-pop__title">New entry</p>
            <TemplatePicker id="jr-new-template" templates={templates} value={newTemplate || templates[0]!.id} onChange={setNewTemplate} />
            <Calendar mode="single" weekStartsOn={1} disabled={{ after: new Date() }} onSelect={value => { if (value) { setCreating(false); onOpen(isoDate(value), newTemplate || templates[0]!.id) } }} />
            <Button size="sm" onClick={() => { setCreating(false); onOpen(today, newTemplate || templates[0]!.id) }}>Write today’s</Button>
          </PopoverContent>
        </Popover>
        <Button size="sm" variant="outline" disabled={!list.length} onClick={() => downloadMarkdown(`vigil-journal-${cadence}-${today}.md`, journalBatchMarkdown(list, templates, observed))}><Download />Export all (.md)</Button>
      </div>
    </div>
    {error ? <p className="jr-error" role="alert">{error}</p>
      : entries && !list.length ? <Empty className="jr-empty"><EmptyHeader><EmptyTitle>{query ? 'No entry matches' : 'No entries yet'}</EmptyTitle>
        <EmptyDescription>{query ? 'Try another word, or clear the search.' : 'Write today’s entry and it shows up here.'}</EmptyDescription></EmptyHeader>
        {!query && <Button size="sm" onClick={() => onOpen(today, target?.id ?? templates[0]!.id)}>Write today’s</Button>}</Empty>
      : <div className="jr-table__frame">
        <Table aria-label="Journal entries" aria-busy={!entries}>
          <TableHeader><TableRow>
            <TableHead className="jr-col-date">Date</TableHead>
            <TableHead>Template</TableHead>
            {active.map(c => <TableHead key={c.key} className={c.metric ? 'jr-col-num' : c.key === 'excerpt' ? 'jr-col-excerpt' : undefined}>{c.label}</TableHead>)}
          </TableRow></TableHeader>
          <TableBody>
            {list.map(entry => {
              const template = byId.get(entry.template_id)
              const totals = active.some(c => c.metric) ? observed(entry) : null
              const open = () => onOpen(entry.day, entry.template_id)
              return <TableRow key={`${entry.day}|${entry.template_id}`} className="jr-row" onClick={open}>
                <TableCell className="jr-col-date"><button type="button" className="jr-row__open tabular-nums" onClick={e => { e.stopPropagation(); open() }}>
                  {entry.cadence === 'weekly' ? `${shortDate(entry.day)} – ${shortDate(periodEnd('weekly', entry.day))}` : entry.cadence === 'monthly' ? mediumDate(entry.day).replace(/^1 /, '') : mediumDate(entry.day)}</button></TableCell>
                <TableCell><span className="jr-row__tpl">{template?.name ?? 'Deleted template'}</span>{entry.cadence !== 'daily' && <Badge variant="outline" className="jr-badge">{cadenceLabel(entry.cadence)}</Badge>}</TableCell>
                {active.map(c => {
                  if (c.metric) {
                    const minutes = totals ? (c.metric === 'observed' ? totals.observedMinutes : c.metric === 'focus' ? totals.focusMinutes : totals.distractionMinutes) : null
                    return <TableCell key={c.key} className="jr-col-num tabular-nums">{minutes === null ? <span className="jr-cell-empty">–</span> : fmtShort(minutes)}</TableCell>
                  }
                  if (c.key === 'excerpt') return <TableCell key={c.key} className="jr-col-excerpt"><span className="jr-cell-text" title={excerpt(entry, template)}>{excerpt(entry, template) || <span className="jr-cell-empty">–</span>}</span></TableCell>
                  const field = template?.fields.find(f => f.id === c.field!.id) ?? c.field!
                  return <TableCell key={c.key}><Cell field={field} value={fieldValue(entry, field)} /></TableCell>
                })}
              </TableRow>
            })}
          </TableBody>
        </Table>
        {entries && <p className="jr-table__count jr-muted tabular-nums">{list.length === 100 ? 'Latest 100 entries' : `${list.length} ${list.length === 1 ? 'entry' : 'entries'}`}</p>}
      </div>}
  </div>
}
