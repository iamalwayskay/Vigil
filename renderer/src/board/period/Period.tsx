/**
 * Week, Month and All time on Summary. Each panel answers one question:
 * where the time went, how each day went against the focus target, when focus
 * happens, how long focus lasts, which apps and sites took the time, and (Month,
 * All time) which days were focused. Numbers come from the server's period read,
 * which sums the same civil-day reads the Day view uses.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Bar, BarChart, CartesianGrid, ReferenceLine, XAxis, YAxis } from 'recharts'
import { AlertCircle } from 'lucide-react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from '@/components/ui/chart'
import { Empty, EmptyDescription, EmptyHeader } from '@/components/ui/empty'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { CATEGORY_META, type PeriodSummary, type RendererBridge, type SummaryPeriod } from '../../bridge.ts'
import { colorOf } from '../day/format.ts'
import {
  CALENDAR_STEPS_H, WEEKDAYS_SHORT, calendarLevel, deltaText, fmtMs, heatLevel, monthTitle, monthsBetween,
  parseDate, shortDay, weekdayIndex,
} from './model.ts'
import './period.css'

const REFRESH_MS = 5 * 60_000
const H = 3_600_000

const categoryName = (id: string) => CATEGORY_META[id]?.name ?? id
const categoryHex = (id: string) => colorOf(CATEGORY_META[id]?.color)

/** Loads one period; refreshes only while the tab is visible, never overlapping. */
function usePeriod(bridge: RendererBridge, period: SummaryPeriod, date: string) {
  const [data, setData] = useState<PeriodSummary | null>(null)
  const [error, setError] = useState<string | null>(null)
  const generation = useRef(0)
  const busy = useRef(false)
  const load = useCallback(async () => {
    if (busy.current) return
    busy.current = true
    const current = ++generation.current
    try {
      const next = await bridge.getPeriod(period, date)
      if (current === generation.current) { setData(next); setError(null) }
    } catch (reason) {
      if (current === generation.current) setError(reason instanceof Error ? reason.message : 'The period could not be read.')
    } finally {
      busy.current = false
    }
  }, [bridge, period, date])
  useEffect(() => {
    setData(null)
    setError(null)
    busy.current = false
    void load()
    const tick = () => { if (document.visibilityState === 'visible') void load() }
    const timer = window.setInterval(tick, REFRESH_MS)
    document.addEventListener('visibilitychange', tick)
    return () => {
      generation.current += 1
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [load])
  return { data, error }
}

function Figure({ label, value, note }: { label: string; value: string; note?: string | null }) {
  return (
    <div className="pv-figure">
      <span className="pv-figure__label">{label}</span>
      <span className="pv-figure__value tabular-nums">{value}</span>
      {note && <span className="pv-figure__note tabular-nums">{note}</span>}
    </div>
  )
}

function Headline({ data }: { data: PeriodSummary }) {
  const { totals, previous, period } = data
  const days = totals.daysWithData
  const compared = previous && previous.totals.daysWithData > 0 ? previous : null
  const thin = compared && compared.totals.daysWithData < days
    ? ` · ${previous.totals.daysWithData} ${previous.totals.daysWithData === 1 ? 'day' : 'days'} tracked then` : ''
  const met = data.days.filter(day => day.focusTargetMs > 0 && day.focusedMs >= day.focusTargetMs).length
  return (
    <Card className="pv-headline" aria-label="Period totals">
      <CardContent className="pv-headline__row">
        <Figure label="Focused work" value={fmtMs(totals.focusedMs)} note={deltaText(totals.focusedMs, compared?.totals.focusedMs ?? null, period)?.concat(thin)} />
        <Figure label="Distraction" value={fmtMs(totals.distractedMs)} note={deltaText(totals.distractedMs, compared?.totals.distractedMs ?? null, period)?.concat(thin)} />
        <Figure label="Focus target met" value={`${met} of ${days} ${days === 1 ? 'day' : 'days'}`} />
        <Figure label="Longest focus block" value={fmtMs(totals.medianLongestFocusMs)} note={totals.focusedMs ? 'median per day' : null} />
        <Figure label="Context switches" value={totals.activeMs ? `${totals.switchesPerHour.toFixed(1)} per hour` : 'None observed'} note={totals.activeMs ? `${totals.switches.toLocaleString('en-GB')} in ${fmtMs(totals.activeMs)} observed` : null} />
      </CardContent>
    </Card>
  )
}

const TREND_CONFIG = {
  focused: { label: 'Focused', color: 'var(--v-series-focused)' },
  neutral: { label: 'Other', color: 'var(--v-series-neutral)' },
  distracted: { label: 'Distraction', color: 'var(--v-series-distracted)' },
} satisfies ChartConfig

function dayTick(period: SummaryPeriod, date: string): string {
  const value = parseDate(date)
  if (period === 'week') return `${WEEKDAYS_SHORT[weekdayIndex(date)]} ${value.getDate()}`
  if (period === 'month') return String(value.getDate())
  if (period === 'year') return shortDay(date)
  return shortDay(date)
}

const hoursTooltip = (value: unknown, name: unknown) => (
  <span className="pv-tip"><span>{String(TREND_CONFIG[name as keyof typeof TREND_CONFIG]?.label ?? name)}</span>
    <span className="tabular-nums">{fmtMs(Number(value) * H)}</span></span>
)

const MONTH_TICKS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** Year view: one bar per month, the average of that month's tracked days, so the daily target line still applies. */
function monthRows(data: PeriodSummary) {
  return Array.from({ length: 12 }, (_, month) => {
    const days = data.days.filter(day => parseDate(day.date).getMonth() === month && day.activeMs > 0)
    const average = (key: 'focusedMs' | 'neutralMs' | 'distractedMs') => days.length ? days.reduce((sum, day) => sum + day[key], 0) / days.length / H : 0
    return { date: '', tick: MONTH_TICKS[month]!, label: `${monthTitle(`${data.startDate.slice(0, 4)}-${String(month + 1).padStart(2, '0')}-01`)} · ${days.length} tracked ${days.length === 1 ? 'day' : 'days'}`,
      focused: average('focusedMs'), neutral: average('neutralMs'), distracted: average('distractedMs') }
  })
}

function Trend({ data, onOpenDay }: { data: PeriodSummary; onOpenDay(date: string): void }) {
  const yearly = data.period === 'year'
  const rows = yearly ? monthRows(data) : data.days.map(day => ({ date: day.date, tick: dayTick(data.period, day.date),
    label: shortDay(day.date), focused: day.focusedMs / H, neutral: day.neutralMs / H, distracted: day.distractedMs / H }))
  const target = data.focusTargetMs / H
  return (
    <Card className="pv-trend">
      <CardHeader>
        <CardTitle asChild><h2>{yearly ? 'Average tracked day each month against the focus target' : 'Each day against the focus target'}</h2></CardTitle>
        <CardAction className="pv-legend" aria-label="Legend">
          {Object.entries(TREND_CONFIG).map(([key, item]) => (
            <span key={key}><i style={{ background: item.color }} aria-hidden="true" />{item.label}</span>
          ))}
          {target > 0 && <span><i className="pv-legend__line" aria-hidden="true" />Target {fmtMs(data.focusTargetMs)}</span>}
        </CardAction>
      </CardHeader>
      <CardContent>
        {data.totals.activeMs === 0 ? <PeriodEmpty /> : (
          <ChartContainer config={TREND_CONFIG} className="pv-chart pv-chart--trend">
            <BarChart data={rows} margin={{ top: 8, right: 24, bottom: 0, left: 0 }} barCategoryGap="20%"
              onClick={state => { const date = (state?.activePayload?.[0]?.payload as { date?: string } | undefined)?.date; if (date && !yearly) onOpenDay(date) }}>
              <CartesianGrid vertical={false} />
              <XAxis dataKey="tick" tickLine={false} axisLine={false} interval="preserveStartEnd" minTickGap={12} padding={{ left: 8, right: 16 }} />
              <YAxis tickLine={false} axisLine={false} width={32} tickFormatter={value => `${value}h`} allowDecimals={false} />
              <ChartTooltip cursor={{ fill: 'var(--v-bg-surface-raised)' }}
                content={<ChartTooltipContent labelFormatter={(_, payload) => String(payload?.[0]?.payload?.label ?? '')} formatter={hoursTooltip} />} />
              <Bar isAnimationActive={false} dataKey="focused" stackId="day" fill="var(--color-focused)" stroke="var(--v-bg-surface)" strokeWidth={1} className="pv-bar" />
              <Bar isAnimationActive={false} dataKey="neutral" stackId="day" fill="var(--color-neutral)" stroke="var(--v-bg-surface)" strokeWidth={1} className="pv-bar" />
              <Bar isAnimationActive={false} dataKey="distracted" stackId="day" fill="var(--color-distracted)" stroke="var(--v-bg-surface)" strokeWidth={1} radius={[4, 4, 0, 0]} className="pv-bar" />
              {target > 0 && <ReferenceLine y={target} stroke="var(--v-text-secondary)" strokeDasharray="4 4" strokeWidth={1.5} ifOverflow="extendDomain" />}
            </BarChart>
          </ChartContainer>
        )}
      </CardContent>
    </Card>
  )
}

function WhereTime({ data }: { data: PeriodSummary }) {
  const previous = new Map(data.previous?.totals.categories.map(row => [row.category, row.activeMs]) ?? [])
  const rows = data.totals.categories.filter(row => row.activeMs > 0 || (previous.get(row.category) ?? 0) > 0)
    .sort((left, right) => right.activeMs - left.activeMs)
  const max = Math.max(1, ...rows.map(row => row.activeMs))
  return (
    <Card className="pv-where">
      <CardHeader><CardTitle asChild><h2>Where the time went</h2></CardTitle>
        <CardAction className="pv-muted tabular-nums">{fmtMs(data.totals.activeMs)} observed</CardAction></CardHeader>
      <CardContent>
        {rows.length === 0 ? <PeriodEmpty /> : (
          <ul className="pv-rank">
            {rows.map(row => (
              <li key={row.category}>
                <span className="pv-rank__name"><i style={{ background: categoryHex(row.category) }} aria-hidden="true" />{categoryName(row.category)}</span>
                <span className="pv-rank__value tabular-nums">{fmtMs(row.activeMs)}</span>
                <span className="pv-rank__bar" aria-hidden="true"><span style={{ width: `${(row.activeMs / max) * 100}%`, background: categoryHex(row.category) }} /></span>
                <span className="pv-rank__delta tabular-nums">{deltaText(row.activeMs, data.previous && data.previous.totals.daysWithData > 0 ? previous.get(row.category) ?? 0 : null, data.period) ?? `${Math.round((row.activeMs / Math.max(1, data.totals.activeMs)) * 100)}%`}</span>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  )
}

function Heatmap({ data }: { data: PeriodSummary }) {
  const { cells, mode, weekdayCount } = data.heatmap
  const max = Math.max(0, ...cells.flat())
  const [hover, setHover] = useState<{ row: number; hour: number } | null>(null)
  const readout = hover
    ? `${WEEKDAYS_SHORT[hover.row]} ${String(hover.hour).padStart(2, '0')}:00–${String(hover.hour + 1).padStart(2, '0')}:00 · ${fmtMs(cells[hover.row]![hover.hour]!)} focused${mode === 'average' ? `, average of ${weekdayCount[hover.row]} ${WEEKDAYS_SHORT[hover.row]}s` : ''}`
    : mode === 'average' ? 'Average focused minutes per weekday and hour' : 'Focused minutes per day and hour'
  return (
    <Card className="pv-heat">
      <CardHeader><CardTitle asChild><h2>When focus happens</h2></CardTitle></CardHeader>
      <CardContent>
        {max === 0 ? <PeriodEmpty text="No focused work in this period" /> : (
          <>
            <p className="pv-muted pv-heat__readout tabular-nums" aria-live="polite">{readout}</p>
            <div className="pv-heat__grid" role="table" aria-label="Focused time by weekday and hour" onMouseLeave={() => setHover(null)}>
              {cells.map((row, rowIndex) => (
                <div key={rowIndex} className="pv-heat__row" role="row">
                  <span className="pv-heat__day" role="rowheader">{WEEKDAYS_SHORT[rowIndex]}</span>
                  {row.map((ms, hour) => (
                    <span key={hour} role="cell" className="pv-heat__cell" data-level={heatLevel(ms, max)}
                      aria-label={`${WEEKDAYS_SHORT[rowIndex]} ${hour}:00, ${fmtMs(ms)} focused`}
                      onMouseEnter={() => setHover({ row: rowIndex, hour })} />
                  ))}
                </div>
              ))}
              <div className="pv-heat__row pv-heat__hours" aria-hidden="true">
                <span />
                {Array.from({ length: 24 }, (_, hour) => <span key={hour}>{hour % 3 === 0 ? String(hour).padStart(2, '0') : ''}</span>)}
              </div>
            </div>
            <ScaleLegend labels={['0', fmtMs(max)]} />
          </>
        )}
      </CardContent>
    </Card>
  )
}

function ScaleLegend({ labels }: { labels: string[] }) {
  return (
    <div className="pv-scale tabular-nums" aria-hidden="true">
      <span>{labels[0]}</span>
      {[0, 1, 2, 3, 4, 5].map(level => <span key={level} className="pv-heat__cell" data-level={level} />)}
      <span>{labels.at(-1)}</span>
    </div>
  )
}

const STREAK_CONFIG = { longest: { label: 'Longest focus block', color: 'var(--v-series-focused)' } } satisfies ChartConfig

function Streaks({ data, onOpenDay }: { data: PeriodSummary; onOpenDay(date: string): void }) {
  // A year starts its axis at the first tracked day, so the bars are not squeezed to the right edge.
  const firstTracked = data.days.findIndex(day => day.activeMs > 0)
  const shown = data.period === 'year' && firstTracked > 0 ? data.days.slice(firstTracked) : data.days
  const rows = shown.map(day => ({ date: day.date, tick: dayTick(data.period, day.date), longest: day.longestFocusMs / H }))
  const median = data.totals.medianLongestFocusMs / H
  return (
    <Card className="pv-streaks">
      <CardHeader><CardTitle asChild><h2>Longest unbroken focus each day</h2></CardTitle>
        <CardAction className="pv-legend"><span><i className="pv-legend__line" aria-hidden="true" />Median {fmtMs(data.totals.medianLongestFocusMs)}</span></CardAction></CardHeader>
      <CardContent>
        {data.totals.focusedMs === 0 ? <PeriodEmpty text="No focused work in this period" /> : (
          <ChartContainer config={STREAK_CONFIG} className="pv-chart pv-chart--streaks">
            <BarChart data={rows} margin={{ top: 8, right: 24, bottom: 0, left: 0 }} barCategoryGap="20%"
              onClick={state => { const date = (state?.activePayload?.[0]?.payload as { date?: string } | undefined)?.date; if (date) onOpenDay(date) }}>
              <CartesianGrid vertical={false} />
              <XAxis dataKey="tick" tickLine={false} axisLine={false} interval="preserveStartEnd" minTickGap={12} padding={{ left: 8, right: 16 }} />
              <YAxis tickLine={false} axisLine={false} width={56} tickFormatter={value => fmtMs(Number(value) * H)} />
              <ChartTooltip cursor={{ fill: 'var(--v-bg-surface-raised)' }}
                content={<ChartTooltipContent labelFormatter={(_, payload) => shortDay(String(payload?.[0]?.payload?.date ?? ''))}
                  formatter={value => <span className="pv-tip"><span>Longest block</span><span className="tabular-nums">{fmtMs(Number(value) * H)}</span></span>} />} />
              <Bar isAnimationActive={false} dataKey="longest" fill="var(--color-longest)" radius={[4, 4, 0, 0]} className="pv-bar" />
              {median > 0 && <ReferenceLine y={median} stroke="var(--v-text-secondary)" strokeDasharray="4 4" strokeWidth={1.5} />}
            </BarChart>
          </ChartContainer>
        )}
      </CardContent>
    </Card>
  )
}

function TopApps({ data }: { data: PeriodSummary }) {
  const max = Math.max(0.0001, ...data.apps.map(app => app.share))
  return (
    <Card className="pv-apps">
      <CardHeader><CardTitle asChild><h2>Top apps and sites</h2></CardTitle></CardHeader>
      <CardContent>
        {data.apps.length === 0 ? <PeriodEmpty /> : (
          <Table className="pv-apps__table">
            <TableHeader>
              <TableRow><TableHead>Name</TableHead><TableHead className="pv-apps__share">Share</TableHead><TableHead className="pv-num">Time</TableHead><TableHead>Mostly</TableHead></TableRow>
            </TableHeader>
            <TableBody>
              {data.apps.map(app => (
                <TableRow key={`${app.kind}:${app.name}`}>
                  <TableCell className="pv-apps__name" title={app.name}>
                    <span className="pv-apps__label">{app.name}{app.kind === 'site' && <span className="pv-muted"> site</span>}</span>
                    <span className="pv-cat pv-apps__mostly"><i style={{ background: categoryHex(app.category) }} aria-hidden="true" />{categoryName(app.category)} {Math.round(app.categoryShare * 100)}%</span>
                  </TableCell>
                  <TableCell className="pv-apps__share">
                    <span className="pv-share"><span className="pv-share__bar" aria-hidden="true"><span style={{ width: `${(app.share / max) * 100}%` }} /></span>
                      <span className="tabular-nums">{Math.round(app.share * 100)}%</span></span>
                  </TableCell>
                  <TableCell className="pv-num tabular-nums">{fmtMs(app.activeMs)}</TableCell>
                  <TableCell><span className="pv-cat"><i style={{ background: categoryHex(app.category) }} aria-hidden="true" />{categoryName(app.category)}
                    <span className="pv-muted tabular-nums"> {Math.round(app.categoryShare * 100)}%</span></span></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  )
}

function CalendarView({ data, onOpenDay }: { data: PeriodSummary; onOpenDay(date: string): void }) {
  const byDate = useMemo(() => new Map(data.days.map(day => [day.date, day])), [data.days])
  const months = monthsBetween(data.startDate, data.endDate)
  return (
    <Card className="pv-calendar">
      <CardHeader><CardTitle asChild><h2>Focused hours per day</h2></CardTitle>
        <CardAction><ScaleLegend labels={['0h', `${CALENDAR_STEPS_H.at(-1)}h+`]} /></CardAction></CardHeader>
      <CardContent className="pv-calendar__months">
        {months.map(month => {
          const first = parseDate(month)
          const length = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate()
          const lead = weekdayIndex(month)
          return (
            <section key={month} className="pv-month" aria-label={monthTitle(month)}>
              <h3 className="pv-month__title">{monthTitle(month)}</h3>
              <div className="pv-month__grid">
                {WEEKDAYS_SHORT.map(name => <span key={name} className="pv-month__weekday" aria-hidden="true">{name.slice(0, 1)}</span>)}
                {Array.from({ length: lead }, (_, index) => <span key={`lead-${index}`} />)}
                {Array.from({ length }, (_, index) => {
                  const date = `${month.slice(0, 8)}${String(index + 1).padStart(2, '0')}`
                  const found = byDate.get(date)
                  const day = found && found.activeMs > 0 ? found : undefined
                  const label = `${shortDay(date)}: ${day ? `${fmtMs(day.focusedMs)} focused` : 'not tracked'}`
                  return (
                    <Button key={date} variant="ghost" className="pv-month__day pv-heat__cell" data-level={day ? calendarLevel(day.focusedMs) : 0}
                      data-tracked={day ? 'true' : 'false'} disabled={!day} aria-label={label} title={label}
                      onClick={() => onOpenDay(date)}>
                      <span className="tabular-nums">{index + 1}</span>
                    </Button>
                  )
                })}
              </div>
            </section>
          )
        })}
      </CardContent>
    </Card>
  )
}

function PeriodEmpty({ text = 'No activity recorded in this period' }: { text?: string }) {
  return <Empty><EmptyHeader><EmptyDescription>{text}</EmptyDescription></EmptyHeader></Empty>
}

function PeriodSkeleton({ period }: { period: SummaryPeriod }) {
  return (
    <div className="pv-grid" aria-busy="true" aria-label="Loading period">
      <Skeleton className="pv-skel pv-skel--strip" />
      <Skeleton className="pv-skel pv-skel--wide" />
      <Skeleton className="pv-skel pv-where" />
      <Skeleton className="pv-skel pv-heat" />
      <Skeleton className="pv-skel pv-streaks" />
      <Skeleton className="pv-skel pv-apps" />
      {period !== 'week' && <Skeleton className="pv-skel pv-skel--wide" />}
    </div>
  )
}

export function PeriodBoard({ bridge, period, date, onOpenDay }: {
  bridge: RendererBridge
  period: SummaryPeriod
  date: string
  onOpenDay(date: string): void
}) {
  const { data, error } = usePeriod(bridge, period, date)
  return (
    <>
      {error && (
        <Alert variant="destructive" className="day-error" role="alert">
          <AlertCircle />
          <AlertTitle>{data ? 'Couldn’t refresh this period' : 'Couldn’t read this period'}</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {!data ? (error ? null : <PeriodSkeleton period={period} />) : (
        <div className={`pv-grid${error ? ' day-stale' : ''}`}>
          <Headline data={data} />
          <Trend data={data} onOpenDay={onOpenDay} />
          <WhereTime data={data} />
          <Heatmap data={data} />
          <Streaks data={data} onOpenDay={onOpenDay} />
          <TopApps data={data} />
          {period !== 'week' && <CalendarView data={data} onOpenDay={onOpenDay} />}
        </div>
      )}
    </>
  )
}
