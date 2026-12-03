import { useCategories } from '../categories'
import type { SystemBridge } from '../../bridge'
/**
 * Vigil's day board: Summary, Timeline, Review and Goals.
 *
 * Adapted from trench-flow `board/day/Day.tsx` (MIT, pinned commit
 * 8390d5d1972653a82828c6b5bf0c7f402f64683f). The friend's targets, ring,
 * timeline rows, cards, top-apps and device chips are retained; Hono/fetch data
 * loading is replaced by the typed bridge, and the timeline carries Vigil's
 * exact civil day plus both-display/OCR/input/dictation evidence. Every control
 * is a Facet component (DESIGN.md, 2026-11-21).
 */
import {
  useEffect,
  useState,
  lazy,
  Suspense,
  type FormEvent,
} from 'react'
import {
  AlertCircle,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Download,
  Laptop,
  Monitor,
  Pencil,
  SlidersHorizontal,
  Smartphone,
  X,
} from 'lucide-react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ButtonGroup } from '@/components/ui/button-group'
import { Calendar } from '@/components/ui/calendar'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Empty, EmptyDescription, EmptyHeader } from '@/components/ui/empty'
import { Field, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import './day.css'
import './vigil.css'
import type {
  DayCategory,
  DayDevice,
  DaySummary,
} from './types.ts'
import type { RendererBridge } from '../../bridge.ts'
import { TimelineView } from './TimelineView.tsx'
import { reviewCounts } from './timeline-model.ts'
import { summaryPng } from '../../summary-png.ts'
import { useDayStore, DayProvider } from './store.tsx'
import { dayRouteHash, type DayView } from './view.ts'
import { SUMMARY_RANGES, isCurrentPeriod, isSummaryRange, periodStart, periodTitle, stepPeriod, type SummaryRange } from '../period/model.ts'
import {
  DISTRACTION_COLOR,
  NEUTRAL_COLOR,
  arcPath,
  colorOf,
  fmtClock,
  fmtLong,
  fmtShort,
  fmtActivityDuration,
  isoDate,
  ringArcs,
  targetFill,
  todayDate,
} from './format.ts'

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

/** YYYY-MM-DD as a local date, never through UTC. */
function localDate(date: string): Date {
  const [year, month, day] = date.split('-').map(Number)
  return new Date(year!, month! - 1, day!)
}

/** "Saturday 21 November 2026", identical in Chromium and WebKit. */
function longDate(date: string): string {
  const value = localDate(date)
  return `${WEEKDAYS[value.getDay()]} ${value.getDate()} ${MONTHS[value.getMonth()]} ${value.getFullYear()}`
}

/** "21 Nov 2026" for the date button. */
function shortDate(date: string): string {
  const value = localDate(date)
  return `${value.getDate()} ${MONTHS[value.getMonth()]!.slice(0, 3)} ${value.getFullYear()}`
}

/** Block colour: the same rule as the timeline axis (neutral blocks share one tone). */
function categoryColor(category: DayCategory | undefined): string {
  return category?.kind === 'neutral' ? NEUTRAL_COLOR : colorOf(category?.color)
}

function Swatch({ color }: { color: string }) {
  return <span className="day-swatch" style={{ background: color }} aria-hidden="true" />
}

/* ---------- header: day navigation and devices ---------- */

function DatePicker({ date, today, onChoose }: { date: string; today: string; onChoose: (value: string) => void }) {
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" className="day-date tabular-nums" aria-label={`Choose a calendar day, ${longDate(date)}`}>
          <CalendarDays strokeWidth={1.5} aria-hidden="true" />
          {shortDate(date)}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="day-calendar w-auto p-0">
        <Calendar
          mode="single"
          selected={localDate(date)}
          defaultMonth={localDate(date)}
          weekStartsOn={1}
          disabled={{ after: localDate(today) }}
          onSelect={value => {
            if (!value) return
            onChoose(isoDate(value))
            setOpen(false)
          }}
          autoFocus
        />
      </PopoverContent>
    </Popover>
  )
}

function DeviceBadge({ device }: { device: DayDevice }) {
  const Icon = device.kind === 'mac' ? Laptop : device.kind === 'phone' ? Smartphone : Monitor
  const seen = device.lastSeen ? `last seen ${fmtClock(device.lastSeen)}` : 'never seen'
  return (
    <Badge variant="outline" className={`day-device ${device.online ? 'is-online' : ''}`} title={device.online ? `${device.name}: online` : `${device.name}: offline, ${seen}`}>
      <Icon strokeWidth={1.5} aria-hidden="true" />
      <span className="day-device__name">{device.name}</span>
      <span className="day-device__dot" aria-hidden="true" />
      <span className="day-device__state">{device.online ? 'online' : 'offline'}</span>
      <span className="day-device__min tabular-nums">{fmtShort(device.activeMinutes)}</span>
    </Badge>
  )
}

/* ---------- targets ---------- */

function FocusBar({ day }: { day: DaySummary }) {
  const focusCats = day.categories.filter(category => category.kind === 'focus' && category.minutes > 0)
  const target = day.targets.focusHours * 60
  const measured = targetFill(day.totals.focusMinutes, target)
  const fill = target > 0 ? measured : { ...measured, fill: 0, marker: 0, over: false, ratio: 0 }
  return (
    <div className="day-target">
      <div className="day-target__head">
        <span className="day-target__name">Focus</span>
        <span className="day-target__value tabular-nums">
          {target > 0 ? (
            <>
              <b>{fmtShort(day.totals.focusMinutes)}</b> of {fmtShort(target)}
              {fill.ratio >= 1 && <Badge variant="success">{fill.over ? `${Math.round(fill.ratio * 100)}%` : 'met'}</Badge>}
            </>
          ) : <span className="day-muted">No target set</span>}
        </span>
      </div>
      <div className="day-bar" role="img" aria-label={`Focus ${fmtShort(day.totals.focusMinutes)}${target > 0 ? ` of a ${fmtShort(target)} target` : ', no target set'}`}>
        <div className="day-bar__fill" style={{ width: `${fill.fill * 100}%` }}>
          {focusCats.map(category => (
            <span
              key={category.id}
              className="day-bar__seg"
              style={{ flexGrow: category.minutes, background: colorOf(category.color) }}
              title={`${category.name}: ${fmtShort(category.minutes)}`}
            />
          ))}
        </div>
        {fill.over && <span className="day-bar__marker" style={{ left: `${fill.marker * 100}%` }} title={`Target ${fmtShort(target)}`} />}
      </div>
      {focusCats.length > 0 && (
        <ul className="day-legend">
          {focusCats.map(category => (
            <li key={category.id}>
              <Swatch color={colorOf(category.color)} />
              {category.name} <span className="day-legend__min tabular-nums">{fmtShort(category.minutes)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function DistractionBar({ day }: { day: DaySummary }) {
  const budget = day.targets.distractionBudgetMinutes
  const used = day.totals.distractionMinutes
  const measured = targetFill(used, budget)
  const fill = budget > 0 ? measured : { ...measured, fill: used > 0 ? 1 : 0, marker: 0, over: used > 0, ratio: 0 }
  return (
    <div className="day-target">
      <div className="day-target__head">
        <span className="day-target__name">Distraction budget</span>
        <span className="day-target__value tabular-nums">
          <b>{fmtShort(used)}</b> of {fmtShort(budget)}
          {fill.over && <Badge variant="destructive">{fmtShort(used - budget)} over</Badge>}
        </span>
      </div>
      <div className="day-bar" role="img" aria-label={`Distractions ${fmtShort(used)} of a ${fmtShort(budget)} budget`}>
        <div className="day-bar__fill" style={{ width: `${fill.fill * 100}%` }}>
          <span className="day-bar__seg" style={{ flexGrow: 1, background: DISTRACTION_COLOR }} />
        </div>
        {fill.over && <span className="day-bar__marker" style={{ left: `${fill.marker * 100}%` }} title={`Budget ${fmtShort(budget)}`} />}
      </div>
    </div>
  )
}

function TargetsEditor({ day, bridge, onSaved, onClose }: {
  day: DaySummary
  bridge: RendererBridge
  onSaved: () => void
  onClose: () => void
}) {
  const [hours, setHours] = useState(day.targets.focusHours > 0 ? String(day.targets.focusHours) : '')
  const [budget, setBudget] = useState(String(day.targets.distractionBudgetMinutes))
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  async function save(event: FormEvent) {
    event.preventDefault()
    const focusHours = Number(hours)
    const distractionBudgetMinutes = Number(budget)
    if (!(focusHours > 0 && focusHours <= 24)) return setError('Focus must be between 0.5 and 24 hours')
    if (!Number.isInteger(distractionBudgetMinutes) || distractionBudgetMinutes < 0 || distractionBudgetMinutes > 1440) {
      return setError('Distraction budget must be a whole number from 0 to 1440 minutes')
    }
    setBusy(true)
    setError(null)
    try {
      await bridge.saveTargets({ date: day.date, focusHours, distractionBudgetMinutes })
      onSaved()
      onClose()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Targets could not be saved')
    } finally {
      setBusy(false)
    }
  }
  return (
    <form className="day-edit" onSubmit={save}>
      <FieldGroup className="day-edit__fields">
        <Field>
          <FieldLabel htmlFor="day-target-hours">Focus hours a day</FieldLabel>
          <Input id="day-target-hours" type="number" min={0.5} max={24} step={0.5} value={hours} onChange={event => setHours(event.target.value)} aria-invalid={error ? true : undefined} required autoFocus />
        </Field>
        <Field>
          <FieldLabel htmlFor="day-target-budget">Distraction minutes</FieldLabel>
          <Input id="day-target-budget" type="number" min={0} max={1440} step={5} value={budget} onChange={event => setBudget(event.target.value)} aria-invalid={error ? true : undefined} required />
        </Field>
      </FieldGroup>
      {error && <FieldError>{error}</FieldError>}
      <div className="day-edit__actions">
        <Button type="submit" size="sm" disabled={busy}>{busy ? 'Saving…' : 'Save targets'}</Button>
        <Button variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
      </div>
    </form>
  )
}

function Targets({ day, bridge, onSaved }: { day: DaySummary; bridge: RendererBridge; onSaved: () => void }) {
  const [editing, setEditing] = useState(false)
  const label = editing ? 'Close target settings' : 'Edit focus and distraction targets'
  return (
    <Card className="day-targets">
      <CardHeader>
        <CardTitle>Today’s targets</CardTitle>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon-sm" onClick={() => setEditing(value => !value)} aria-label={label} aria-expanded={editing}>
              {editing ? <X className="size-4" strokeWidth={1.5} /> : <Pencil className="size-4" strokeWidth={1.5} />}
            </Button>
          </TooltipTrigger>
          <TooltipContent>{editing ? 'Close' : 'Edit targets'}</TooltipContent>
        </Tooltip>
      </CardHeader>
      <CardContent className="day-targets__body">
        {editing && <TargetsEditor day={day} bridge={bridge} onSaved={onSaved} onClose={() => setEditing(false)} />}
        <FocusBar day={day} />
        <DistractionBar day={day} />
      </CardContent>
    </Card>
  )
}

/* ---------- the ring ---------- */

interface RingSlice {
  id: string
  label: string
  minutes: number
  color: string
}

/** Category colour is evidence: keep each tracked category visible. */
export function ringSlices(categories: DayCategory[]): RingSlice[] {
  return categories.filter(category => category.minutes > 0).map(category => ({
    id: category.id, label: category.name, minutes: category.minutes, color: colorOf(category.color),
  }))
}

function Ring({ day }: { day: DaySummary }) {
  const slices = ringSlices(day.categories)
  const arcs = ringArcs(slices.map(slice => slice.minutes), 3)
  const [hover, setHover] = useState<string | null>(null)
  const hovered = slices.find(slice => slice.id === hover)
  const total = Math.max(1, day.totals.activeMinutes)
  const S = 220
  const R = 92
  return (
    <Card className="day-ring">
      <CardHeader>
        <CardTitle>Your day so far</CardTitle>
        <span className="day-muted tabular-nums">{day.totals.contextSwitches} switches</span>
      </CardHeader>
      <CardContent className="day-ring__body">
        <div className="day-ring__chart">
          <svg viewBox={`0 0 ${S} ${S}`} role="img" aria-label={`Observed ${fmtLong(day.totals.activeMinutes)}. ${slices.map(slice => `${slice.label} ${fmtShort(slice.minutes)}`).join(', ')}`}>
            <circle cx={S / 2} cy={S / 2} r={R} fill="none" stroke="var(--v-bg-surface-raised)" strokeWidth={20} />
            {slices.map((slice, index) => {
              const arc = arcs[index]
              if (!arc) return null
              return (
                <path
                  key={slice.id}
                  d={arcPath(S / 2, R, arc)}
                  fill="none"
                  stroke={slice.color}
                  strokeWidth={hover === slice.id ? 24 : 20}
                  onMouseEnter={() => setHover(slice.id)}
                  onMouseLeave={() => setHover(null)}
                >
                  <title>{`${slice.label}: ${fmtShort(slice.minutes)}`}</title>
                </path>
              )
            })}
          </svg>
          <div className="day-ring__center" aria-hidden="true">
            <span className="day-ring__eyebrow">{hovered ? hovered.label : 'Observed'}</span>
            <span className="day-ring__total">{fmtShort(hovered ? hovered.minutes : day.totals.activeMinutes)}</span>
          </div>
        </div>
        {slices.length ? (
          <ul className="day-legend day-legend--col" aria-label="Time by category">
            {slices.map(slice => (
              <li
                key={slice.id}
                onMouseEnter={() => setHover(slice.id)}
                onMouseLeave={() => setHover(null)}
                className={hover === slice.id ? 'is-hover' : ''}
              >
                <Swatch color={slice.color} />
                <span className="day-legend__name">{slice.label}</span>
                <span className="day-legend__share tabular-nums">{Math.round((slice.minutes / total) * 100)}%</span>
                <span className="day-legend__min tabular-nums">{fmtShort(slice.minutes)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <Empty className="day-ring__empty"><EmptyHeader><EmptyDescription>No activity recorded on this day</EmptyDescription></EmptyHeader></Empty>
        )}
      </CardContent>
    </Card>
  )
}

/* ---------- PNG-only summary ---------- */

function SummaryPanel({ day, bridge }: { day: DaySummary; bridge: RendererBridge }) {
  const [note, setNote] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  async function exportPng() {
    setBusy(true)
    setNote(null)
    try {
      const dataUrl = await summaryPng(day)
      const result = await bridge.exportPng({ date: day.date, dataUrl, width: 1200, height: 2048 })
      setNote(result.saved ? 'Summary image saved' : 'Export cancelled')
    } catch (reason) {
      setNote(reason instanceof Error ? reason.message : 'Could not export the summary image')
    } finally {
      setBusy(false)
    }
  }
  const summary = day.timeline.length ? day.summary : null
  return (
    <Card className="day-summary">
      <CardHeader>
        <CardTitle>Summary</CardTitle>
        <span className="day-summary__tools">
          {day.summaryStatus === 'stale' && <Badge>out of date</Badge>}
          <Button variant="outline" size="sm" title="Save summary image (1200 × 2048)" onClick={exportPng} disabled={busy || !summary}>
            <Download className="size-4" strokeWidth={1.5} aria-hidden="true" />
            {busy ? 'Preparing…' : 'Export PNG'}
          </Button>
        </span>
      </CardHeader>
      <CardContent className="day-summary__body">
        {summary ? (
          <>
            <p className="day-summary__text">{summary.text}</p>
            {summary.highlights.length > 0 && (
              <ul className="day-summary__hl">
                {summary.highlights.slice(0, 3).map((highlight, index) => {
                  const category = day.categories.find(value => highlight.startsWith(`${value.name}:`))
                  // "Name: 264m" from the day read is shown in the screen's one duration format.
                  const figure = /^(.*): (\d+)m$/.exec(highlight)
                  return (
                    <li key={index}>
                      <Swatch color={category ? colorOf(category.color) : 'var(--v-accent)'} />
                      {figure ? <>{figure[1]} <span className="day-summary__min tabular-nums">{fmtShort(Number(figure[2]))}</span></> : highlight}
                    </li>
                  )
                })}
              </ul>
            )}
            {summary.biggestTimeSink && (
              <p className="day-summary__sink">
                <span className="day-muted">Largest category</span>
                <b>{summary.biggestTimeSink.label}</b>
                <span className="tabular-nums">{fmtShort(summary.biggestTimeSink.minutes)}</span>
              </p>
            )}
          </>
        ) : <Empty><EmptyHeader><EmptyDescription>No summary without recorded activity</EmptyDescription></EmptyHeader></Empty>}
        {note && <p className="day-note" role="status">{note}</p>}
      </CardContent>
    </Card>
  )
}

/* ---------- recent activity ---------- */

function RecentActivity({ day }: { day: DaySummary }) {
  const categories = new Map(day.categories.map(category => [category.id, category]))
  const items = [...day.timeline]
    .sort((left, right) => right.start.localeCompare(left.start))
    .slice(0, 7)
  return (
    <Card className="day-recent">
      <CardHeader>
        <CardTitle>Recent activity</CardTitle>
        <Button variant="ghost" size="sm" asChild>
          <a className="day-recent__all" href={dayRouteHash('timeline', day.date, todayDate())}>
            Open timeline
            <ChevronRight className="size-4" strokeWidth={1.5} aria-hidden="true" />
          </a>
        </Button>
      </CardHeader>
      <CardContent className="day-recent__body">
        {items.length === 0 ? (
          <Empty><EmptyHeader><EmptyDescription>No activity recorded on this day</EmptyDescription></EmptyHeader></Empty>
        ) : (
          <Table className="day-recent__table">
            <TableBody>
              {items.map(item => {
                const category = categories.get(item.categoryId)
                return (
                  <TableRow key={item.id}>
                    <TableCell className="day-recent__time tabular-nums"><time dateTime={item.start}>{fmtClock(item.start)}</time></TableCell>
                    <TableCell className="day-recent__title" title={item.title}>
                      <Swatch color={categoryColor(category)} />
                      <span>{item.title}</span>
                    </TableCell>
                    <TableCell className="day-recent__category">{category?.name ?? 'Other'}</TableCell>
                    <TableCell className="day-recent__duration tabular-nums">{fmtActivityDuration(item.start, item.end)}</TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  )
}

/* ---------- top apps ---------- */

function TopApps({ day }: { day: DaySummary }) {
  const categories = new Map(day.categories.map(category => [category.id, category]))
  const max = Math.max(1, ...day.topApps.map(app => app.minutes))
  return (
    <Card className="day-apps">
      <CardHeader><CardTitle>Top apps</CardTitle></CardHeader>
      <CardContent>
        {day.topApps.length === 0 ? (
          <Empty><EmptyHeader><EmptyDescription>No apps recorded on this day</EmptyDescription></EmptyHeader></Empty>
        ) : (
          <ul className="day-apps__list">
            {day.topApps.slice(0, 6).map(app => {
              const category = categories.get(app.categoryId)
              return (
                <li key={app.app} title={`${app.app}: ${fmtShort(app.minutes)} (${category?.name ?? 'Other'})`}>
                  <span className="day-apps__name">{app.app}</span>
                  <span className="day-apps__track">
                    <span style={{ width: `${(app.minutes / max) * 100}%`, background: category?.kind === 'neutral' ? NEUTRAL_COLOR : colorOf(category?.color) }} />
                  </span>
                  <span className="day-apps__min tabular-nums">{fmtShort(app.minutes)}</span>
                </li>
              )
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  )
}

/* ---------- loading ---------- */

function DaySkeleton({ view }: { view: DayView }) {
  if (view === 'summary' || view === 'goals') {
    return (
      <div className="day-dashboard" aria-busy="true" aria-label="Reading the day">
        <Skeleton className="day-skeleton day-skeleton--ring" />
        <Skeleton className="day-skeleton day-skeleton--side" />
        <Skeleton className="day-skeleton day-skeleton--strip" />
        <Skeleton className="day-skeleton day-skeleton--panel" />
        <Skeleton className="day-skeleton day-skeleton--panel" />
      </div>
    )
  }
  return (
    <div className="tl" aria-busy="true" aria-label="Reading the day">
      <Skeleton className="day-skeleton tl-skeleton--ribbon" />
      <Skeleton className="day-skeleton tl-skeleton--bar" />
      <div className="tl-body">
        <div className="tl-feed">{Array.from({ length: 6 }, (_, index) => <Skeleton key={index} className="day-skeleton tl-skeleton--row" />)}</div>
        <Skeleton className="day-skeleton tl-skeleton--inspector" />
      </div>
    </div>
  )
}

/* ---------- the page ---------- */

export { DayProvider }

// Recharts loads only with the Overview board.
const OverviewBoard = lazy(() => import('../widgets/Dashboard').then(module => ({ default: module.OverviewBoard })))
const DashboardCustomize = lazy(() => import('../widgets/Dashboard').then(module => ({ default: module.DashboardCustomize })))
const OverviewStatus = lazy(() => import('../widgets/Widgets').then(module => ({ default: module.OverviewStatus })))
const CategoryTargets = lazy(() => import('../widgets/Widgets').then(module => ({ default: module.Targets })))

const RANGE_KEY = 'vigil.summary.range'

function savedRange(): SummaryRange {
  try { const value = window.localStorage.getItem(RANGE_KEY); return isSummaryRange(value) ? value : 'day' } catch { return 'day' }
}

function periodHeading(range: Exclude<SummaryRange, 'day'>, date: string, today: string): string {
  if (range === 'all') return 'All tracked days'
  const start = periodStart(range, date)
  const [y, m, d] = start.split('-').map(Number)
  const end = range === 'week' ? isoDate(new Date(y!, m! - 1, d! + 6)) : range === 'year' ? `${y}-12-31` : isoDate(new Date(y!, m!, 0))
  return periodTitle(range, start, end) + (isCurrentPeriod(range, date, today) ? ` · this ${range}` : '')
}

/** Same size as the real Customize button, so the header never moves while the sheet's code loads. */
const CustomizePlaceholder = () => <Button variant="outline" className="day-customize" disabled><SlidersHorizontal size={16} />Customize</Button>

export function Day({ view, system }: { view: DayView; system: SystemBridge }) {
  const { categories } = useCategories()
  const { bridge, date, today, label, day, error, zoom, moving, reload, navigate, chooseDate, changeZoom } = useDayStore()
  const viewName = { summary: 'Overview', timeline: 'Timeline', review: 'Timeline', goals: 'Targets' }[view]
  const onTimeline = view === 'timeline' || view === 'review'
  const toReview = day && onTimeline ? reviewCounts(day.timeline).review : null
  const setTimelineMode = (mode: 'full' | 'review') => { window.location.hash = dayRouteHash(mode === 'review' ? 'review' : 'timeline', date, today) }
  const [rangeChoice, setRangeChoice] = useState<SummaryRange>(savedRange)
  const range: SummaryRange = view === 'summary' ? rangeChoice : 'day'
  // Overview keeps the last day on screen (dimmed) while the next one loads, instead of flashing a skeleton.
  const [shownDay, setShownDay] = useState(day)
  useEffect(() => { if (day) setShownDay(day) }, [day])
  const boardDay = view === 'summary' ? day ?? shownDay : day
  const chooseRange = (value: SummaryRange) => {
    setRangeChoice(value)
    try { window.localStorage.setItem(RANGE_KEY, value) } catch { /* the choice only lasts this tab */ }
  }
  const openDay = (value: string) => { chooseRange('day'); chooseDate(value) }
  const stepRange = (direction: -1 | 1) => {
    if (range === 'day') { void navigate(direction); return }
    const next = stepPeriod(range, date, direction, today)
    if (next) chooseDate(next)
  }
  const stepping = range === 'all' ? 'day' : range

  return (
    <div className="pl-page day">
      <header className="day-head">
        <div className="day-head__title">
          <div className="day-head__titlerow">
            <h1 className="day-h1">{viewName}</h1>
            {view === 'summary' && boardDay && <Suspense fallback={null}><OverviewStatus day={boardDay} system={system} /></Suspense>}
            {onTimeline && (
              <ToggleGroup type="single" variant="outline" size="sm" value={view === 'review' ? 'review' : 'full'} aria-label="Timeline mode" className="tl-mode"
                onValueChange={value => { if (value === 'full' || value === 'review') setTimelineMode(value) }}>
                <ToggleGroupItem value="full">All activity</ToggleGroupItem>
                <ToggleGroupItem value="review">Review<span className="tl-mode__n tabular-nums">{toReview ?? '–'}</span></ToggleGroupItem>
              </ToggleGroup>
            )}
          </div>
          <p className="day-head__date">
            {range === 'day' ? (
              <>
                {label !== longDate(date) && <span className="day-head__label">{label}</span>}
                <span>{longDate(date)}</span>
              </>
            ) : <span className="tabular-nums">{periodHeading(range, date, today)}</span>}
          </p>
        </div>
        <div className="day-head__nav">
          {/* All time has no stepper; its space stays reserved (left of the range, beside the title) so the bar never moves. */}
          <div className="day-head__step" aria-hidden={range === 'all' || undefined} inert={range === 'all'}>
            <ButtonGroup aria-label={{ day: 'Day', week: 'Week', month: 'Month', year: 'Year' }[stepping]}>
              <Button variant="outline" size="icon" onClick={() => stepRange(-1)} disabled={moving} aria-label={`Previous ${stepping}`}>
                <ChevronLeft className="size-4" strokeWidth={1.5} />
              </Button>
              <DatePicker date={date} today={today} onChoose={chooseDate} />
              <Button variant="outline" size="icon" onClick={() => stepRange(1)}
                disabled={moving || range === 'all' || (range === 'day' ? date >= today : stepPeriod(range, date, 1, today) === null)} aria-label={`Next ${stepping}`}>
                <ChevronRight className="size-4" strokeWidth={1.5} />
              </Button>
            </ButtonGroup>
            <Button variant="outline" className="day-today" onClick={() => void navigate(0)}
              disabled={moving || range === 'all' || (range === 'day' ? date === today : isCurrentPeriod(range, date, today))}>Today</Button>
          </div>
          {view === 'summary' && (
            <ToggleGroup type="single" variant="outline" value={range} aria-label="Summary period" className="day-range"
              onValueChange={value => { if (isSummaryRange(value)) chooseRange(value) }}>
              {SUMMARY_RANGES.map(item => <ToggleGroupItem key={item.id} value={item.id}>{item.label}</ToggleGroupItem>)}
            </ToggleGroup>
          )}
          {view === 'summary' && <Suspense fallback={<CustomizePlaceholder />}><DashboardCustomize scope={range === 'day' ? 'day' : 'period'} /></Suspense>}
        </div>
      </header>

      {view === 'goals' && day && day.devices.length > 0 && (
        <div className="day-devices">
          {day.devices.map(device => <DeviceBadge key={device.id} device={device} />)}
        </div>
      )}

      {(range === 'day' || !day) && error && (
        <Alert variant="destructive" className="day-error" role="alert">
          <AlertCircle />
          <AlertTitle>{day ? 'Couldn’t refresh this day' : 'Couldn’t read this day'}</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {view === 'summary' ? (
        boardDay ? (
          <Suspense fallback={<DaySkeleton view={view} />}>
            <OverviewBoard bridge={bridge} system={system} day={boardDay} range={range} date={range === 'all' ? today : date} dayStale={range === 'day' && (!day || day.date !== date || !!error)} />
          </Suspense>
        ) : error ? null : <DaySkeleton view={view} />
      ) : !day ? (
        error ? null : <DaySkeleton view={view} />
      ) : (
        <div className={error ? 'day-stale' : undefined}>
          {onTimeline && (
            <TimelineView day={day} bridge={bridge} system={system} categories={categories} zoom={zoom} onZoom={value => void changeZoom(value)}
              mode={view === 'review' ? 'review' : 'full'} onMode={setTimelineMode} onChanged={() => void reload()} />
          )}
          {view === 'goals' && (
            <div className="day-goals-grid">
              <Suspense fallback={<Skeleton className="journal-loading" />}><CategoryTargets day={day} period={null} categories={categories} system={system} selected="observed" onSelect={() => {}} pins={[]} /></Suspense>
              <Ring day={day} />
              <TopApps day={day} />
            </div>
          )}
        </div>
      )}
    </div>
  )
}
