import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { Bar, BarChart, CartesianGrid, XAxis, YAxis, ReferenceLine } from 'recharts'
import { ChartContainer, ChartTooltip, ChartTooltipContent } from '@/components/ui/chart'
import { Button } from '@/components/ui/button'
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card'
import type { CategorySpec, CaptureStatus, PeriodSummary, SystemBridge } from '../../bridge'
import type { DaySummary } from '../day/types'
import { arcPath, colorOf, fmtClock, fmtLong, fmtShort, ringArcs, todayDate } from '../day/format'
import { dayDrivers, dayRhythm, periodRhythm, type WidgetSpan } from './model'
import { dailyHabitFields, habitHistory, toggleHabitEntry, fieldValue, withFieldValue, type HabitField } from '../journal/model'
import { draftKey, readDraft, writeDraft } from '../journal/drafts'
import { JournalForm } from '../journal/JournalForm'
import { routeHref } from '../../shell/routes'

export interface WidgetProps { day: DaySummary; period: PeriodSummary | null; categories: CategorySpec[]; system: SystemBridge; selected: string; onSelect(id: string): void; pins: string[]; span?: WidgetSpan }
export function WidgetFrame({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return <Card className="widget-card"><CardHeader><CardTitle asChild><h2>{title}</h2></CardTitle>{action}</CardHeader><CardContent>{children}</CardContent></Card>
}
function fallbackTarget(id: string, day: DaySummary): number | null {
  if (id === 'focused_work' && day.targets.focusHours > 0) return Math.round(day.targets.focusHours * 60)
  if (id === 'distraction' && day.targets.distractionBudgetMinutes > 0) return day.targets.distractionBudgetMinutes
  return null
}
export function widgetCategories({ day, period, categories }: WidgetProps) {
  if (!period) {
    return day.categories.map(c => {
      const spec = categories.find(item => item.id === c.id)
      const target = spec?.daily_target_minutes ?? c.daily_target_minutes ?? fallbackTarget(c.id, day)
      return { ...c, daily_target_minutes: target }
    })
  }
  return [...new Set([...period.totals.categories.map(c => c.category), ...categories.map(c => c.id)])].map(id => {
    const spec = categories.find(c => c.id === id) ?? day.categories.find(c => c.id === id)
    const target = spec?.daily_target_minutes ?? fallbackTarget(id, day)
    return { id, name: id.replaceAll('_', ' '), kind: 'neutral' as const, color: 'slate', ...spec, daily_target_minutes: target, minutes: (period.totals.categories.find(c => c.category === id)?.activeMs ?? 0) / 60000 }
  })
}
/** Secondary actions are quiet ghost buttons in the text colours, never browser link colours. */
function Link({ href, children, variant = 'ghost' }: { href: string; children: ReactNode; variant?: 'ghost' | 'outline' }) { return <Button size="sm" variant={variant} className="widget-link" asChild><a href={href}>{children}</a></Button> }
export function KpiStrip(props: WidgetProps) {
  const { day, period, pins, selected, onSelect } = props
  const total = period ? period.totals.activeMs / 60000 : day.totals.activeMinutes
  const switches = period?.totals.switches ?? day.totals.contextSwitches
  // Tiles follow the pinned order exactly, whatever order the day or the period lists categories in.
  const byId = new Map(widgetCategories(props).map(c => [c.id, c]))
  const rows = pins.map(id => byId.get(id)).filter((c): c is NonNullable<typeof c> => !!c)
  const tiles = [...rows.map(c => ({ id: c.id, label: c.name, value: fmtShort(c.minutes), target: c.daily_target_minutes, minutes: c.minutes, kind: c.kind })), { id: 'observed', label: 'Observed', value: fmtShort(total), target: null, minutes: total, kind: 'neutral' as const }, { id: 'switches', label: 'Switches', value: String(switches), target: null, minutes: 0, kind: 'neutral' as const }]
  return <div className="kpi-strip" role="group" aria-label="Key activity numbers" style={{ '--kpi-count': tiles.length } as CSSProperties}>
    {tiles.map(row => {
      const target = row.target === null || row.target === undefined ? null : row.target * (period ? period.days.length : 1)
      const limit = row.kind === 'distraction'
      const over = target !== null && limit && row.minutes > target
      const previous = period?.previous ? row.id === 'observed' ? period.previous.totals.activeMs / 60000 : row.id === 'switches' ? period.previous.totals.switches : (period.previous.totals.categories.find(c => c.category === row.id)?.activeMs ?? 0) / 60000 : null
      const scale = target !== null ? Math.max(1, target * 1.25, row.minutes) : 1
      const sub = target !== null
        ? over ? `${fmtShort(row.minutes - target)} over · ${fmtShort(target)} limit` : limit ? `${fmtShort(target - row.minutes)} left · ${fmtShort(target)} limit` : row.minutes >= target ? `Met · ${fmtShort(target)} target` : `${fmtShort(target - row.minutes)} to go · ${fmtShort(target)} target`
        : previous !== null ? `was ${row.id === 'switches' ? Math.round(previous) : fmtShort(previous)}`
        : row.id === 'observed' ? period ? `${period.totals.daysWithData} tracked days` : `${Math.floor(day.coverage.basisPoints / 100)}% coverage`
        : row.id === 'switches' ? total > 0 ? `${(switches / (total / 60)).toFixed(1)} per hour` : '—'
        : 'No target'
      const tone = over ? 'warn' : row.kind === 'focus' ? 'focus' : 'neutral'
      return <Button key={row.id} variant="ghost" className={`kpi-tile ${selected === row.id ? 'is-selected' : ''} ${over ? 'is-over' : ''}`} aria-pressed={selected === row.id} onClick={() => onSelect(selected === row.id ? 'observed' : row.id)}>
        <span className="kpi-tile__label">{row.label}</span>
        <strong className="tabular-nums">{row.value}</strong>
        <small className="tabular-nums">{sub}</small>
        {target !== null ? <span className={`bullet bullet--${tone}`} aria-hidden="true"><span style={{ width: `${Math.min(100, row.minutes / scale * 100)}%` }} /><i style={{ left: `${Math.min(100, target / scale * 100)}%` }} /></span> : <span className="bullet bullet--none" aria-hidden="true" />}
      </Button>
    })}
  </div>
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
/** "2026-11-05" → "5 Nov" (24-hour, day-first locale of the app). */
function shortDay(value: string): string { const [, m, d] = value.split('-').map(Number); return `${d} ${MONTHS[(m ?? 1) - 1]}` }
export function RhythmChart(props: WidgetProps) {
  const { day, period, selected, categories } = props
  const data = period ? periodRhythm(period, categories, selected) : dayRhythm(day, selected)
  const selectedCategory = widgetCategories(props).find(c => c.id === selected)
  const plotSwitches = selected === 'switches' && !!period
  const total = data.reduce((sum, b) => sum + b.focus + b.neutral + b.distraction + b.selected, 0)
  const observed = period ? period.totals.activeMs / 60000 : day.totals.activeMinutes
  const config = { focus: { label: 'Focus', color: 'var(--v-accent)' }, neutral: { label: 'Neutral', color: 'var(--v-data-neutral)' }, distraction: { label: 'Distraction', color: 'var(--v-attention)' }, selected: { label: selectedCategory?.name ?? 'Selected', color: colorOf(selectedCategory?.color) }, switches: { label: 'Switches', color: 'var(--v-accent)' } }
  const kinds = [['focus', 'Focus'], ['neutral', 'Neutral'], ['distraction', 'Distraction']] as const
  // A selected category takes its own series; its kind stays in the legend only when other categories of that kind still
  // have time, and never under the same name twice (selecting Distraction must not list "Distraction" twice).
  const legend: [string, string][] = plotSwitches ? [['switches', 'Switches']] : selectedCategory
    ? [['selected', selectedCategory.name], ...kinds
      .filter(([key]) => key !== selectedCategory.kind || data.some(bin => bin[key] > 0))
      .map(([key, label]): [string, string] => [key, label.toLowerCase() === selectedCategory.name.toLowerCase() ? `Other ${label.toLowerCase()}` : label])]
    : [...kinds]
  return <WidgetFrame title={period ? 'Daily rhythm' : 'Day rhythm'} action={<span className="widget-legend">
    {legend.map(([key, label]) => <span key={key} className={selectedCategory && key !== 'selected' ? 'is-dim' : undefined}><i style={{ background: config[key as keyof typeof config].color }} />{label}</span>)}
    {period && selected !== 'switches' && <span><i className="widget-legend__target" />{selectedCategory?.daily_target_minutes ? `${selectedCategory.name} target` : 'Daily focus target'}</span>}
    {selected === 'switches' && !period && <span className="widget-meta">Switch timing per hour unavailable</span>}
    {Math.abs(total - observed) > 1 && selected !== 'switches' && <span className="widget-meta tabular-nums" title="Blocks overlap or leave gaps, so the chart total differs from observed time">Chart {fmtShort(total)}</span>}
  </span>}>
    {total ? <ChartContainer config={config} className="rhythm-chart" title="Windows are apportioned within observed blocks; the newest observation owns overlapping intervals" aria-label={period ? 'Observed activity by day' : 'Observed activity by civil hour'}>
      <BarChart accessibilityLayer data={data} margin={{ left: -16, right: 8, top: 12, bottom: 0 }}>
        <CartesianGrid vertical={false} stroke="var(--v-border-subtle)" /><XAxis dataKey="label" axisLine={false} tickLine={false} minTickGap={32} tickFormatter={value => period ? shortDay(value) : value} /><YAxis axisLine={false} tickLine={false} tickFormatter={value => plotSwitches ? String(value) : `${value}m`} />
        <ChartTooltip content={<ChartTooltipContent formatter={(value, name) => <span className="tabular-nums">{config[name as keyof typeof config]?.label ?? name}: {plotSwitches ? String(value) : fmtShort(Number(value))}</span>} />} />
        {(plotSwitches ? ['switches'] : ['focus', 'neutral', 'distraction', 'selected']).map(key => <Bar key={key} dataKey={key} stackId="activity" fill={`var(--color-${key})`} fillOpacity={selectedCategory && key !== 'selected' ? 0.25 : 1} isAnimationActive={false} />)}
        {period && selected !== 'switches' && <ReferenceLine y={selectedCategory?.daily_target_minutes ?? period.focusTargetMs / 60000} stroke="var(--v-text-secondary)" strokeDasharray="4 4" />}
      </BarChart>
    </ChartContainer> : <p className="widget-empty">No observed activity in this range</p>}
  </WidgetFrame>
}
export function TopDrivers(props: WidgetProps) {
  const total = props.period ? props.period.totals.activeMs / 60000 : props.day.totals.activeMinutes
  return <WidgetFrame title="Top drivers"><div className="driver-columns">{(['app', 'site'] as const).map(kind => {
    const rows = props.period ? props.period.apps.filter(a => a.kind === kind).map(a => ({ name: a.name.replace(/^www\./, ''), minutes: a.activeMs / 60000 })).sort((a, b) => b.minutes - a.minutes) : dayDrivers(props.day, kind)
    return <section key={kind}><h3>{kind === 'app' ? 'Apps' : 'Browser domains'}</h3><ol className="ranked-list">{rows.slice(0, 7).map(row => <li key={row.name}><div className="ranked-row"><span title={row.name}>{row.name}</span><span className="row-actions"><Link href={routeHref('timeline', props.day.date)}>Timeline</Link></span><b className="tabular-nums">{fmtShort(row.minutes)}</b><small className="tabular-nums">{total ? Math.round(row.minutes / total * 100) : 0}%</small></div><div className="share-bar"><span style={{ width: `${Math.min(100, total ? row.minutes / total * 100 : 0)}%` }} /></div></li>)}</ol>{!rows.length && <p className="widget-empty">No {kind === 'app' ? 'apps' : 'domains'} observed</p>}</section>
  })}</div></WidgetFrame>
}
export function CategoryBreakdown(props: WidgetProps) {
  const categories = widgetCategories(props).sort((a, b) => b.minutes - a.minutes); const total = categories.reduce((n, c) => n + c.minutes, 0)
  return <WidgetFrame title="Categories" action={<Link href="#/settings?tab=attribution">Edit</Link>}><ul className="ranked-list">{categories.map(c => <li key={c.id}><div className="ranked-row"><span><i className="day-swatch" style={{ background: colorOf(c.color) }} />{c.name}</span><b>{fmtShort(c.minutes)}</b><small>{total ? Math.round(c.minutes / total * 100) : 0}%</small></div><div className="share-bar"><span style={{ width: `${total ? c.minutes / total * 100 : 0}%`, background: colorOf(c.color) }} /></div></li>)}</ul></WidgetFrame>
}
export function CategoryDonut(props: WidgetProps) {
  const [hover, setHover] = useState<string | null>(null)
  const categories = widgetCategories(props).sort((a, b) => b.minutes - a.minutes)
  const slices = categories.filter(c => c.minutes > 0).map(c => ({ id: c.id, label: c.name, minutes: c.minutes, color: colorOf(c.color) }))
  const arcs = ringArcs(slices.map(s => s.minutes), 3)
  const total = slices.reduce((sum, s) => sum + s.minutes, 0)
  const hovered = slices.find(s => s.id === hover)
  const S = 196
  const R = 80
  return <WidgetFrame title="Category ring" action={<Link href="#/settings?tab=attribution">Edit</Link>}>
    {slices.length ? <div className="widget-ring__body">
      <div className="widget-ring__chart">
        <svg viewBox={`0 0 ${S} ${S}`} role="img" aria-label={`Observed ${fmtLong(total)}. ${slices.map(s => `${s.label} ${fmtShort(s.minutes)}`).join(', ')}`}>
          <circle cx={S / 2} cy={S / 2} r={R} fill="none" stroke="var(--v-bg-surface-raised)" strokeWidth={18} />
          {slices.map((slice, index) => {
            const arc = arcs[index]
            if (!arc) return null
            return <path key={slice.id} d={arcPath(S / 2, R, arc)} fill="none" stroke={slice.color} strokeWidth={hover === slice.id || props.selected === slice.id ? 22 : 18} onMouseEnter={() => setHover(slice.id)} onMouseLeave={() => setHover(null)} onClick={() => props.onSelect(props.selected === slice.id ? 'observed' : slice.id)} style={{ cursor: 'pointer' }}><title>{`${slice.label}: ${fmtShort(slice.minutes)}`}</title></path>
          })}
        </svg>
        <div className="widget-ring__center" aria-hidden="true">
          <span className="day-ring__eyebrow">{hovered ? hovered.label : 'Observed'}</span>
          <span className="widget-ring__total tabular-nums">{fmtShort(hovered ? hovered.minutes : total)}</span>
        </div>
      </div>
      <ul className="day-legend day-legend--col widget-ring__legend" aria-label="Time by category">
        {slices.map(slice => <li key={slice.id} onMouseEnter={() => setHover(slice.id)} onMouseLeave={() => setHover(null)} onClick={() => props.onSelect(props.selected === slice.id ? 'observed' : slice.id)} className={hover === slice.id || props.selected === slice.id ? 'is-hover' : ''} style={{ cursor: 'pointer' }}>
          <span className="day-swatch" style={{ background: slice.color }} />
          <span className="day-legend__name">{slice.label}</span>
          <span className="day-legend__share tabular-nums">{total ? Math.round((slice.minutes / total) * 100) : 0}%</span>
          <span className="day-legend__min tabular-nums">{fmtShort(slice.minutes)}</span>
        </li>)}
      </ul>
    </div> : <p className="widget-empty">No observed activity</p>}
  </WidgetFrame>
}
export function Targets(props: WidgetProps) {
  const categories = widgetCategories(props).filter(c => c.daily_target_minutes !== null && c.daily_target_minutes !== undefined)
  return <WidgetFrame title="Targets" action={<Link href="#/settings?tab=attribution">Edit</Link>}><ul className="target-list">{categories.map(c => {
    const target = c.daily_target_minutes! * (props.period ? props.period.days.length : 1); const scale = Math.max(1, target * 1.25, c.minutes)
    const limit = c.kind === 'distraction'; const over = limit && c.minutes > target; const met = !limit && c.minutes >= target
    const tone = over ? 'warn' : c.kind === 'focus' ? 'focus' : 'neutral'
    const status = over ? `${fmtShort(c.minutes - target)} over` : met ? 'Met' : limit ? `${fmtShort(target - c.minutes)} left` : `${fmtShort(target - c.minutes)} to go`
    return <li key={c.id}><div className="ranked-row"><span>{c.name}</span><small className="tabular-nums">{fmtShort(c.minutes)} / {fmtShort(target)}</small><em className={`target-status tabular-nums${over ? ' is-over' : ''}`}>{status}</em></div><div className={`bullet bullet--${tone}`} role="img" aria-label={`${c.name}: ${fmtShort(c.minutes)} of ${fmtShort(target)}`}><span style={{ width: `${c.minutes / scale * 100}%` }} /><i style={{ left: `${target / scale * 100}%` }} /></div></li>
  })}</ul>{!categories.length && <Link href="#/settings?tab=attribution">Set category targets</Link>}</WidgetFrame>
}
/** Bounded status refresh, only while visible; one request at a time. */
function useStatus<T>(load: () => Promise<T>, dependency: unknown) {
  const [value, setValue] = useState<T | null>(null); const [error, setError] = useState(false)
  useEffect(() => { let live = true, busy = false
    async function refresh() { if (busy || document.hidden) return; busy = true; try { const next = await load(); if (live) { setValue(next); setError(false) } } catch { if (live) setError(true) } finally { busy = false } }
    void refresh(); const timer = setInterval(() => void refresh(), 30000); const visibility = () => { void refresh() }; document.addEventListener('visibilitychange', visibility)
    return () => { live = false; clearInterval(timer); document.removeEventListener('visibilitychange', visibility) }
  }, [dependency])
  return { value, setValue, error }
}
/**
 * Problems only, each with its action (dashboard-design: noun + number + action). Full or half width it is a
 * single 48 px strip; in the Control center rail it is a compact list. Quiet states stay one line.
 */
export function Attention(props: WidgetProps) {
  const { value: capture, setValue, error } = useStatus<CaptureStatus>(() => props.system.getCapture(), props.system)
  const [actionError, setActionError] = useState(''); const [busy, setBusy] = useState(false)
  const over = widgetCategories(props).filter(c => c.kind === 'distraction' && c.daily_target_minutes !== null && c.daily_target_minutes !== undefined && c.minutes > c.daily_target_minutes * (props.period ? props.period.days.length : 1))
  const backlog = props.day.review.awaitingClassification
  const paused = capture?.state === 'paused'
  const unavailable = error || (capture && !['running', 'paused'].includes(capture.state))
  const items: { key: string; text: ReactNode; action: ReactNode }[] = [
    ...over.map(c => ({ key: `over-${c.id}`, text: <><b>{c.name}</b> <span className="tabular-nums">{fmtShort(c.minutes - c.daily_target_minutes! * (props.period ? props.period.days.length : 1))}</span> over budget</>, action: <Link href={routeHref('timeline', props.day.date)} variant="outline">Timeline</Link> })),
    ...backlog > 0 ? [{ key: 'backlog', text: <><b className="tabular-nums">{backlog}</b> unclassified{props.period ? ` · ${shortDay(props.day.date)}` : ''}</>, action: <Link href={routeHref('review', props.day.date)} variant="outline">Review</Link> }] : [],
    ...paused ? [{ key: 'paused', text: <><b>Capture</b> paused</>, action: <Button variant="outline" size="sm" className="widget-link" disabled={busy} onClick={async () => { setBusy(true); try { setValue(await props.system.resumeCapture()); setActionError('') } catch { setActionError('Capture could not resume') } finally { setBusy(false) } }}>Resume</Button> }] : [],
    ...unavailable ? [{ key: 'capture', text: <><b>Capture</b> unavailable</>, action: <Link href="#/settings" variant="outline">Check tracking</Link> }] : [],
  ]
  const quiet = !capture && !error ? 'Checking capture' : props.day.totals.activeMinutes ? 'All clear' : 'No observations yet'
  const list = <>
    {items.map(item => <div className="attention-item" key={item.key}><span className="attention-dot" aria-hidden="true" /><span className="attention-text">{item.text}</span>{item.action}</div>)}
    {!items.length && <span className={`attention-quiet${quiet === 'All clear' ? ' is-clear' : ''}`}><span className="attention-dot" aria-hidden="true" />{quiet}</span>}
    {actionError && <span className="attention-error" role="alert">{actionError}</span>}
  </>
  if (props.span === 'rail') return <WidgetFrame title="Attention"><div className="attention-list">{list}</div></WidgetFrame>
  return <section className={`attention-strip${items.length ? ' has-items' : ''}`} aria-label="Attention"><h2 className="attention-strip__title">Attention</h2><div className="attention-strip__items">{list}</div></section>
}
export function JournalCheckin(props: WidgetProps) { return <WidgetFrame title={props.period ? `Check-in · ${props.day.date}` : 'Daily check-in'}><JournalForm date={props.day.date} day={props.day} system={props.system} compact /></WidgetFrame> }
/** A Dayflow-style rundown of the latest blocks: time span, category dot, what it was, how long. */
export function RecentActivity({ day, categories, span }: WidgetProps) {
  const rows = [...day.timeline].sort((a, b) => Date.parse(b.start) - Date.parse(a.start)).slice(0, span === 'full' ? 8 : 6)
  const category = (id: string) => categories.find(c => c.id === id) ?? day.categories.find(c => c.id === id)
  return <WidgetFrame title="Recent activity" action={<Link href={routeHref('timeline', day.date)}>Open timeline</Link>}>
    {rows.length ? <ol className="rundown">{rows.map(card => {
      const kind = category(card.categoryId)
      const minutes = Math.max(0, (Date.parse(card.end) - Date.parse(card.start)) / 60000)
      const app = card.windows[0]?.app
      return <li key={card.id} className="rundown__row">
        <time className="rundown__time tabular-nums" dateTime={card.start}>{fmtClock(card.start)}<span className="rundown__end">–{fmtClock(card.end)}</span></time>
        <span className="rundown__dot" style={{ background: colorOf(kind?.color) }} aria-hidden="true" />
        <span className="rundown__what"><span className="rundown__title" title={card.summary ?? card.title}>{card.summary ?? card.title}</span>{app && <span className="rundown__app">{app}{kind ? ` · ${kind.name}` : ''}</span>}</span>
        <span className="rundown__min tabular-nums">{fmtShort(minutes)}</span>
      </li>
    })}</ol> : <p className="widget-empty">No observed activity</p>}
  </WidgetFrame>
}

/**
 * The quiet header status beside the Overview title: one monochrome pill per problem that needs a hand
 * (unclassified blocks, paused or offline capture), each a link to where it is fixed. Nothing when all is well.
 */
export function OverviewStatus({ day, system }: { day: DaySummary; system: SystemBridge }) {
  const { value: capture, error } = useStatus<CaptureStatus>(() => system.getCapture(), system)
  const backlog = day.review.awaitingClassification
  const captureNote = error || (capture && !['running', 'paused'].includes(capture.state)) ? 'Capture offline' : capture?.state === 'paused' ? 'Capture paused' : null
  if (!backlog && !captureNote) return null
  return <span className="overview-status">
    {backlog > 0 && <Button asChild variant="outline" size="sm" className="status-pill"><a href={routeHref('review', day.date)}><span className="tabular-nums">{backlog}</span> unclassified<span className="status-pill__go">Review →</span></a></Button>}
    {captureNote && <Button asChild variant="outline" size="sm" className="status-pill"><a href="#/settings">{captureNote}<span className="status-pill__go">Settings →</span></a></Button>}
  </span>
}

export function HabitsWidget({ day, period, system }: WidgetProps) {
  const date = period ? todayDate() : day.date
  const [templates, setTemplates] = useState<JournalTemplate[] | null>(null)
  const [entries, setEntries] = useState<JournalEntryWrite[]>([])
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const busy = useRef(false)
  useEffect(() => {
    let active = true
    setTemplates(null)
    Promise.all([system.journalTemplatesList(), system.journalList({ limit: 35, cadence: 'daily' })]).then(([t, list]) => {
      if (active) { setTemplates(t.templates); setEntries(list.entries); setError('') }
    }, () => { if (active) { setTemplates([]); setError('Habits could not be loaded') } })
    return () => { active = false }
  }, [system, date])
  const habits = dailyHabitFields(templates ?? [])
  const history = habitHistory(habits, entries, date, 14)
  async function toggle(habit: HabitField) {
    const template = templates?.find(t => t.id === habit.template_id)
    if (!template || busy.current) return
    busy.current = true; setSaving(true); setError('')
    const previous = entries
    const existing = entries.find(e => e.day === date && e.template_id === template.id)
    const optimistic = toggleHabitEntry(existing, date, template, habit.id)
    const done = fieldValue(optimistic, habit) === true
    const replace = (list: JournalEntryWrite[], entry: JournalEntryWrite) => [...list.filter(e => e.day !== date || e.template_id !== template.id), entry]
    setEntries(replace(entries, optimistic))
    try {
      const fresh = await system.journalRead({ day: date, template_id: template.id })
      const next = fieldValue(fresh, habit) === done ? fresh : toggleHabitEntry(fresh, date, template, habit.id)
      const { updated_at_ms: _updated, ...write } = next as JournalEntryWrite & { updated_at_ms?: number }
      const saved = await system.journalSave(write)
      const draft = readDraft(draftKey(date, template.id))
      if (draft) writeDraft(draftKey(date, template.id), withFieldValue(draft, habit, done))
      setEntries(current => replace(current, saved))
    } catch { setEntries(previous); setError('Check-in could not be saved') }
    finally { busy.current = false; setSaving(false) }
  }
  return <WidgetFrame title="Habits" action={<span className="habits-header"><span className="tabular-nums">{history.today.done} / {history.today.total} {date === todayDate() ? 'today' : 'done'}</span><Link href="#/journal">Journal →</Link></span>}>
    {error ? <p className="widget-empty" role="alert">{error}</p> : !templates ? <p className="widget-empty">Loading habits…</p> : !habits.length ? <Link href="#/journal">Add a habit in Journal →</Link> : <ul className="habits-list">{history.rows.map((row, index) => <li key={`${row.template_id}:${row.id}`}>
      <Button variant="ghost" className="habit-toggle" disabled={saving} aria-label={`${row.days[13]?.done ? 'Uncheck' : 'Check'} ${row.label}`} aria-pressed={row.days[13]?.done} onClick={() => void toggle(habits[index]!)}>{row.days[13]?.done ? '✓' : ''}</Button>
      <span className="habit-name">{row.label}</span><span className="habit-bars" aria-label={`Last 14 days: ${row.done} completed`}>{row.days.map(cell => <i key={cell.day} className={cell.done ? 'is-done' : ''} title={`${cell.day}: ${cell.done ? 'Done' : 'Missed'}`} />)}</span><span className="habit-streak tabular-nums">{row.streak}d</span>
    </li>)}</ul>}
  </WidgetFrame>
}
