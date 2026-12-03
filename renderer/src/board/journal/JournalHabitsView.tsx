/**
 * Journal → Habits: the checkbox blocks of the daily templates as habits.
 * Top: four figures in one hairline strip (ticked on the chosen day, the
 * range's check-in rate, the running and the best streak). Below: one card
 * with the check-in pills for the chosen day, the 14 / 30 day switch and
 * `+ Add habit`, then one row of day bars per habit (after Facet's
 * status-bars: one bar per civil day, click to tick or untick, hover or focus
 * shows the date). Every tick is a normal journal save, so Day, Table and the
 * Markdown export show the same value. Streaks are non-punitive: a day not
 * ticked yet does not end the streak that ran up to yesterday.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Circle, CircleCheck, Plus } from 'lucide-react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Toggle } from '@/components/ui/toggle'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import type { JournalEntryWrite, JournalTemplate, SystemBridge } from '../../bridge'
import { draftKey, readDraft, writeDraft } from './drafts'
import {
  blankField, buildMetricHeatmap, canonicalTemplate, dailyGoalFields, dailyHabitFields, fieldValue, habitHistory, shortDate, stepJournalDate, toggleHabitEntry, withFieldValue,
  type GoalConfig,
  type HabitField, type HabitRow,
} from './model'

type Range = 14 | 30 | 'year' | 'custom'
const RANGE_KEY = 'vigil.journal.habits.range'
const storedRange = (): Range => { try { const value = window.localStorage.getItem(RANGE_KEY); return value === '14' ? 14 : value === 'year' || value === 'custom' ? value : 30 } catch { return 30 } }
const keyOf = (day: string, template: string) => `${day}|${template}`
const clock = (ms: number) => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` }
const weekday = (day: string) => { const [y, m, d] = day.split('-').map(Number); return new Date(y!, m! - 1, d!).toLocaleDateString('en-GB', { weekday: 'short' }) }
const longDay = (day: string) => `${weekday(day)} ${shortDate(day)}`
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
function strip(entry: JournalEntryWrite & { updated_at_ms?: number }): JournalEntryWrite { const { updated_at_ms: _saved, ...rest } = entry; return rest }

/** The daily template new habits go on: the one in use when it is daily, else the default daily one. */
export function habitTemplate(templates: JournalTemplate[], active: JournalTemplate | undefined): JournalTemplate | undefined {
  if (active?.cadence === 'daily') return active
  const daily = templates.filter(t => t.cadence === 'daily')
  return daily.find(t => t.is_default) ?? daily[0]
}

/** `+ Add habit`: one checkbox block on the daily template, saved with the template. */
function AddHabit({ template, system, onSaved, label = 'Add tracker', variant = 'outline' }: {
  template: JournalTemplate | undefined; system: SystemBridge; onSaved(templates: JournalTemplate[]): void; label?: string; variant?: 'outline' | 'default'
}) {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [kind, setKind] = useState('boolean')
  const [unit, setUnit] = useState('')
  const [goal, setGoal] = useState('8')
  const [direction, setDirection] = useState<'higher' | 'lower'>('higher')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const full = !template || template.fields.length >= 32
  async function add() {
    if (!template || full || !name.trim() || busy) return
    setBusy(true); setError('')
    const field = blankField(kind as 'boolean' | 'number' | 'rating' | 'slider', name.trim().slice(0, 80), template.fields.map(f => f.id))
    if (kind !== 'boolean') { field.unit = unit.trim() || null; try { localStorage.setItem(`vigil.journal.goal.${field.id}`, JSON.stringify({ goal: Number(goal), direction })) } catch { /* tab only */ } }
    // Like `+ Add question`: new blocks go above the diary, which stays last.
    const diary = template.fields.findIndex(f => f.id === 'notes')
    const fields = [...template.fields]; fields.splice(diary < 0 ? fields.length : diary, 0, field)
    try {
      const { templates } = await system.journalTemplateSave(canonicalTemplate({ ...template, fields }))
      onSaved(templates); setOpen(false); setName('')
    } catch { setError('The habit could not be added. Try again.') }
    finally { setBusy(false) }
  }
  return <Popover open={open} onOpenChange={next => { setOpen(next); setError('') }}>
    <PopoverTrigger asChild><Button variant={variant} size="sm" className="jr-add" disabled={full}><Plus />{label}</Button></PopoverTrigger>
    <PopoverContent align="end" className="jr-pop w-[300px]">
      <form className="jr-pop__form" onSubmit={e => { e.preventDefault(); void add() }}>
        <p className="jr-pop__title">New tracker in {template?.name}</p>
        <div className="jr-pop__row"><Label htmlFor="jr-new-habit">Habit</Label>
          <Input id="jr-new-habit" autoFocus maxLength={80} placeholder="Read 20 pages" value={name} onChange={e => setName(e.target.value)} /></div>
        <Label>Type</Label><Select value={kind} onValueChange={setKind}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="boolean">Yes / No habit</SelectItem><SelectItem value="number">Number</SelectItem><SelectItem value="rating">Rating</SelectItem><SelectItem value="slider">Dial</SelectItem></SelectContent></Select>
        {kind !== 'boolean' && <><Label htmlFor="jr-unit">Unit</Label><Input id="jr-unit" value={unit} onChange={e => setUnit(e.target.value)} placeholder="h" /><Label htmlFor="jr-goal">Goal target</Label><Input id="jr-goal" type="number" value={goal} onChange={e => setGoal(e.target.value)} /><Label>Direction</Label><Select value={direction} onValueChange={v => setDirection(v as 'higher' | 'lower')}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="higher">Higher is better</SelectItem><SelectItem value="lower">Lower is better</SelectItem></SelectContent></Select></>}
        {error && <p className="jr-error" role="alert">{error}</p>}
        <div className="jr-pop__actions"><Button type="button" variant="ghost" size="sm" onClick={() => setOpen(false)}>Cancel</Button><Button type="submit" size="sm" disabled={!name.trim() || busy}>{busy ? 'Adding…' : 'Add habit'}</Button></div>
      </form>
    </PopoverContent>
  </Popover>
}

function HabitBars({ row, selected, onToggle }: { row: HabitRow; selected: string; onToggle(day: string): void }) {
  const [active, setActive] = useState<number | null>(null)
  const count = row.days.length
  const shown = active === null ? null : row.days[active]
  return <div className="jr-hb__bars" style={{ gridTemplateColumns: `repeat(${count}, minmax(0, 1fr))` }} data-count={count} onPointerLeave={() => setActive(null)}>
    {row.days.map((cell, index) => {
      const open = !cell.done && cell.day === selected
      return <button key={cell.day} type="button" className={`jr-hb__bar${cell.done ? ' is-done' : open ? ' is-open' : ''}`} data-day={cell.day}
        aria-pressed={cell.done} aria-label={`${row.label}, ${longDay(cell.day)}: ${cell.done ? 'done' : open ? 'not yet' : 'missed'}`}
        onPointerEnter={() => setActive(index)} onFocus={() => setActive(index)} onBlur={() => setActive(null)} onClick={() => onToggle(cell.day)} />
    })}
    {shown && <span className="jr-hb__tip" role="presentation" style={{ left: `${(active! + 0.5) / count * 100}%` }} data-edge={active! < 3 ? 'start' : active! > count - 4 ? 'end' : undefined}>
      <span className={`jr-hb__key${shown.done ? ' is-done' : shown.day === selected ? ' is-open' : ''}`} />
      <span className="tabular-nums">{longDay(shown.day)}</span>
      <span className="jr-hb__tipstate">{shown.done ? 'Done' : shown.day === selected ? 'Not yet' : 'Missed'}</span>
    </span>}
  </div>
}

export function JournalHabitsView({ date, today, templates, template, system, onTemplates, onSaved, onOpen }: {
  date: string
  today: string
  templates: JournalTemplate[]
  /** The template chosen in Journal; new habits go on it when it is daily. */
  template: JournalTemplate | undefined
  system: SystemBridge
  onTemplates(templates: JournalTemplate[]): void
  onSaved(): void
  onOpen(day: string, template: string): void
}) {
  const habits = useMemo(() => dailyHabitFields(templates), [templates])
  const metrics = useMemo(() => dailyGoalFields(templates), [templates])
  const owners = useMemo(() => [...new Set([...habits, ...metrics].map(h => h.template_id))].sort().join(','), [habits, metrics])
  const target = habitTemplate(templates, template)
  const [range, setRange] = useState<Range>(storedRange)
  const [from, setFrom] = useState(() => stepJournalDate(date, -29))
  const [to, setTo] = useState(date)
  const [configs, setConfigs] = useState<Record<string, GoalConfig>>({})
  const [entries, setEntries] = useState<Map<string, JournalEntryWrite> | null>(null)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const queue = useRef<Promise<void>>(Promise.resolve())
  const entriesRef = useRef(entries)
  entriesRef.current = entries

  // One bounded list per template that owns a habit: its last 100 daily entries (the tracker's cap).
  useEffect(() => {
    let active = true
    const ids = owners ? owners.split(',') : []
    Promise.all(ids.map(template_id => system.journalList({ template_id, cadence: 'daily', limit: 400 }))).then(lists => {
      if (!active) return
      setEntries(new Map(lists.flatMap(list => list.entries).map(entry => [keyOf(entry.day, entry.template_id), strip(entry)])))
      setError('')
    }, () => { if (active) { setEntries(new Map()); setError('Check-ins could not be loaded. Reopen Habits to retry.') } })
    return () => { active = false }
  }, [owners, system])

  const endDay = range === 'custom' ? (to || date) : date
  const startDay = range === 'custom' ? (from || endDay) : stepJournalDate(endDay, -(range === 'year' ? 364 : range - 1))
  const count = Math.max(1, Math.min(366, Math.round((Date.parse(endDay + 'T00:00:00Z') - Date.parse(startDay + 'T00:00:00Z')) / 86400000) + 1))
  const history = useMemo(() => habitHistory(habits, entries ? [...entries.values()] : [], endDay, count), [habits, entries, endDay, count])
  const configFor = (field: HabitField): GoalConfig => {
    if (configs[field.id]) return configs[field.id]!
    try { const saved = JSON.parse(localStorage.getItem(`vigil.journal.goal.${field.id}`) || 'null'); if (saved && Number.isFinite(saved.goal) && ['higher', 'lower'].includes(saved.direction)) return saved } catch { /* defaults */ }
    return { goal: field.type === 'number' ? 8 : field.max ?? 8, direction: 'higher' }
  }
  const saveConfig = (id: string, value: GoalConfig) => { setConfigs(c => ({ ...c, [id]: value })); try { localStorage.setItem(`vigil.journal.goal.${id}`, JSON.stringify(value)) } catch { /* tab only */ } }
  const chooseRange = (value: Range) => { setRange(value); try { window.localStorage.setItem(RANGE_KEY, String(value)) } catch { /* this tab only */ } }

  const toggle = useCallback((habit: HabitField, day: string) => {
    const owner = templates.find(t => t.id === habit.template_id)
    if (!owner || !entriesRef.current) return
    const key = keyOf(day, owner.id)
    const previous = entriesRef.current.get(key)
    const optimistic = toggleHabitEntry(previous, day, owner, habit.id)
    const done = optimistic.values?.[habit.id] === true
    setEntries(current => new Map(current ?? []).set(key, optimistic))
    setStatus('Saving…'); setError('')
    // Saves run one at a time; each re-reads the entry so text written elsewhere is never lost.
    queue.current = queue.current.then(async () => {
      try {
        const fresh = strip(await system.journalRead({ day, template_id: owner.id }))
        const field = owner.fields.find(f => f.id === habit.id) ?? habit
        const next = fieldValue(fresh, field) === done ? fresh : toggleHabitEntry(fresh, day, owner, habit.id)
        const saved = next === fresh ? fresh : strip(await system.journalSave(next))
        // An unsaved Day draft of this entry gets the same tick, so saving it later keeps it.
        const draft = readDraft(draftKey(day, owner.id))
        if (draft) writeDraft(draftKey(day, owner.id), withFieldValue(draft, field, done))
        setEntries(current => new Map(current ?? []).set(key, saved))
        setStatus(`Saved ${clock(Date.now())}`)
        onSaved()
      } catch {
        setEntries(current => { const map = new Map(current ?? []); if (previous) map.set(key, previous); else map.delete(key); return map })
        setStatus(''); setError(`${habit.label} on ${shortDate(day)} could not be saved. Try again.`)
      }
    })
  }, [templates, system, onSaved])

  if (!entries) return <div className="jr-habits"><Skeleton className="h-[88px] w-full" /><Skeleton className="h-[320px] w-full" /></div>
  if (!habits.length && !metrics.length) return <div className="jr-habits">
    {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
    <Empty className="jr-empty jr-habits__empty">
      <EmptyHeader>
        <EmptyTitle>No habits yet</EmptyTitle>
        <EmptyDescription>A habit is a checkbox on your daily template. Tick it here or in Day and its streak builds day by day.</EmptyDescription>
      </EmptyHeader>
      <EmptyContent><AddHabit template={target} system={system} onSaved={onTemplates} label="Add your first habit" variant="default" /></EmptyContent>
    </Empty>
  </div>

  const fields = new Map(habits.map(h => [h.id, h]))
  const chosenLabel = date === today ? 'Today' : longDay(date)
  const checks = history.rows.reduce((n, row) => n + row.done, 0)
  const open = history.today.total - history.today.done
  const first = history.days[0]!, middle = history.days[Math.floor((history.days.length - 1) / 2)]!
  return <div className="jr-habits">
    {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
    <section className="jr-hb-kpis" aria-label="Habit summary">
      <div className="jr-hb-kpi">
        <span className="jr-metric__label">{chosenLabel}</span>
        <span className="jr-metric__value tabular-nums" data-kpi="today">{history.today.done}<span className="jr-hb-kpi__of"> / {history.today.total}</span></span>
        <span className="jr-metric__note">{open ? `${open} open` : 'All ticked'}</span>
      </div>
      <div className="jr-hb-kpi">
        <span className="jr-metric__label">Range rate</span>
        <span className="jr-metric__value tabular-nums" data-kpi="rate">{history.rate}%</span>
        <span className="jr-metric__note tabular-nums">{checks} of {history.rows.length * history.days.length} check-ins</span>
      </div>
      <div className="jr-hb-kpi">
        <span className="jr-metric__label">Active streak</span>
        <span className="jr-metric__value tabular-nums" data-kpi="streak">{plural(history.streak.days, 'day')}</span>
        <span className="jr-metric__note">{history.streak.label || 'None running'}</span>
      </div>
      <div className="jr-hb-kpi">
        <span className="jr-metric__label">Best in range</span>
        <span className="jr-metric__value tabular-nums" data-kpi="best">{plural(history.best.days, 'day')}</span>
        <span className="jr-metric__note">{history.best.label || `Last ${count} days`}</span>
      </div>
    </section>

    <section className="jr-hb" aria-label="Habit consistency">
      <div className="jr-hb__head">
        <div className="jr-hb__checkin" role="group" aria-label={`Check in for ${chosenLabel}`}>
          <span className="jr-hb__checkin-label">{chosenLabel}</span>
          {history.rows.map(row => {
            const done = entries.get(keyOf(date, row.template_id)) ? fieldValue(entries.get(keyOf(date, row.template_id))!, fields.get(row.id)!) === true : false
            return <Toggle key={row.id} variant="outline" size="sm" className="jr-hb__pill" pressed={done} data-habit={row.id}
              aria-label={`${row.label}, ${chosenLabel}`} onPressedChange={() => toggle(fields.get(row.id)!, date)}>
              {done ? <CircleCheck className="jr-hb__pillmark" strokeWidth={1.5} aria-hidden="true" /> : <Circle strokeWidth={1.5} aria-hidden="true" />}
              <span className="jr-hb__pilltext">{row.label}</span>
            </Toggle>
          })}
        </div>
        <div className="jr-hb__tools">
          <ToggleGroup type="single" variant="outline" size="sm" className="jr-filter" aria-label="Days shown" value={String(range)} onValueChange={value => { if (value) chooseRange(value === 'year' || value === 'custom' ? value : Number(value) as Range) }}>
            <ToggleGroupItem value="14">14d</ToggleGroupItem><ToggleGroupItem value="30">30d</ToggleGroupItem><ToggleGroupItem value="year">Year</ToggleGroupItem><ToggleGroupItem value="custom">Custom</ToggleGroupItem>
          </ToggleGroup>
          <AddHabit template={target} system={system} onSaved={onTemplates} />
        </div>
      </div>

      {range === 'custom' && <div className="jr-range"><Label htmlFor="jr-from">From</Label><Input id="jr-from" type="date" max={to} value={from} onChange={e => setFrom(e.target.value)} /><Label htmlFor="jr-to">To</Label><Input id="jr-to" type="date" min={from} max={today} value={to} onChange={e => setTo(e.target.value)} />{from > to && <span role="alert">From must be before To</span>}</div>}
      <div className="jr-hb__grid" role="table" aria-label={`Habits, last ${count} days to ${shortDate(date)}`}>
        <div className="jr-hb__row jr-hb__row--head" role="row">
          <span role="columnheader">Habit</span>
          <span role="columnheader" className="jr-hb__days-head">Last {count} days</span>
          <span role="columnheader" className="jr-hb__num">Streak</span>
          <span role="columnheader" className="jr-hb__num">Best</span>
          <span role="columnheader" className="jr-hb__num">Rate</span>
        </div>
        {history.rows.map(row => <div key={row.id} className="jr-hb__row" role="row" data-habit={row.id}>
          <span role="rowheader" className="jr-hb__name" title={row.label}>{row.label}</span>
          <span role="cell" className="jr-hb__cells">{range === 'year' || count > 60 ? <HeatGrid cells={row.days.map(c => ({ day: c.day, level: c.done ? 'hit' : 'none', title: `${row.label}, ${longDay(c.day)}: ${c.done ? 'done' : 'missed'}` }))} onClick={day => toggle(fields.get(row.id)!, day)} /> : <HabitBars row={row} selected={date} onToggle={day => toggle(fields.get(row.id)!, day)} />}</span>
          <span role="cell" className="jr-hb__num tabular-nums" data-col="streak">{row.streak}<span className="jr-hb__unit">d</span></span>
          <span role="cell" className="jr-hb__num tabular-nums" data-col="best">{row.best}<span className="jr-hb__unit">d</span></span>
          <span role="cell" className="jr-hb__num tabular-nums" data-col="rate">{row.rate}%</span>
        </div>)}
        <div className="jr-hb__row jr-hb__row--axis" aria-hidden="true">
          <span />
          <span className="jr-hb__axis tabular-nums"><span>{shortDate(first)}</span><span>{shortDate(middle)}</span><span>{date === today ? 'Today' : shortDate(date)}</span></span>
        </div>
      </div>
      <div className="jr-hb__foot">
        <span className="jr-hb__legend"><span className="jr-hb__key is-done" />Done<span className="jr-hb__key" />Missed<span className="jr-hb__key is-open" />Not yet</span>
        <span className="jr-status" role="status">{status}</span>
      </div>
    </section>
    <section className="jr-goals" aria-label="Goal heatmaps"><h2>Goal heatmaps</h2>
      {metrics.length === 0 && <p className="jr-muted">Add a goal metric to track progress.</p>}
      {metrics.map(field => { const config = configFor(field); const cells = buildMetricHeatmap(field, entries ? [...entries.values()] : [], history.days[0]!, endDay, config); const values = cells.filter(c => c.value !== null); const average = values.length ? values.reduce((sum, c) => sum + c.value!, 0) / values.length : null; const hits = values.filter(c => c.level === 'hit').length
        return <div className="jr-goal" key={`${field.template_id}-${field.id}`}><div className="jr-goal__head"><strong>{field.label}</strong><Popover><PopoverTrigger asChild><Button variant="outline" size="sm">Goal: {config.goal}{field.unit ? ` ${field.unit}` : ''}</Button></PopoverTrigger><PopoverContent className="jr-pop"><Label htmlFor={`goal-${field.id}`}>Goal target</Label><Input id={`goal-${field.id}`} type="number" value={config.goal} onChange={e => { if (e.target.value !== '') saveConfig(field.id, { ...config, goal: Number(e.target.value) }) }} /><Label>Direction</Label><Select value={config.direction} onValueChange={direction => saveConfig(field.id, { ...config, direction: direction as 'higher' | 'lower' })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="higher">Higher is better</SelectItem><SelectItem value="lower">Lower is better</SelectItem></SelectContent></Select></PopoverContent></Popover><span className="tabular-nums">Avg {average === null ? '—' : average.toFixed(1)} · {values.length ? Math.round(hits / values.length * 100) : 0}% hit</span></div><HeatGrid cells={cells.map(c => ({ ...c, title: `${longDay(c.day)} · ${c.value ?? 'No entry'} / ${config.goal}${field.unit ? ` ${field.unit}` : ''}` }))} onClick={day => onOpen(day, field.template_id)} compact={count <= 60} /></div> })}
      <div className="jr-goal__legend"><span className="low">Low</span><span className="mid">Progress</span><span className="near">Near</span><span className="hit">Goal met</span></div>
    </section>
  </div>
}

function HeatGrid({ cells, onClick, compact = false }: { cells: { day: string; level: string; title: string }[]; onClick(day: string): void; compact?: boolean }) {
  const first = cells[0]?.day
  const offset = first ? (new Date(first + 'T12:00:00').getDay() + 6) % 7 : 0
  return <div className={compact ? 'jr-heat jr-heat--compact' : 'jr-heat-wrap'}>{!compact && <div className="jr-heat__months">{cells.filter((c, i) => i === 0 || c.day.endsWith('-01')).map(c => <span key={c.day}>{shortDate(c.day).split(' ')[1]}</span>)}</div>}<div className={compact ? 'jr-heat__cells jr-heat__cells--compact' : 'jr-heat__cells'} style={!compact ? { gridTemplateRows: 'repeat(7, 10px)' } : undefined}>{!compact && Array.from({ length: offset }, (_, i) => <span key={`pad-${i}`} />)}{cells.map(c => <button type="button" key={c.day} className={`jr-heat__cell ${c.level}`} title={c.title} aria-label={c.title} onClick={() => onClick(c.day)} />)}</div></div>
}
