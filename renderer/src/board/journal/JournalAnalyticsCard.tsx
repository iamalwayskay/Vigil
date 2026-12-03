/**
 * Embedded analytics beside the reflection: what the tracker observed for the
 * same day (or week / month), so the entry is written against real time.
 * One card, hairline sections inside it; no card inside the card.
 */
import { memo, useMemo, type ReactNode } from 'react'
import { ArrowRight, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import type { JournalCadence, PeriodDay, PeriodSummary } from '../../bridge'
import type { DaySummary } from '../day/types'
import { DISTRACTION_COLOR, dayTicks, fmtClock, fmtShort } from '../day/format'
import { fmtObserved, type TimelineSession } from '../day/timeline-model'
import { routeHref } from '../../shell/routes'
import { dayAnalytics, periodEnd, periodStart, shortDate, stepJournalDate, type Driver } from './model'

function Metric({ label, value, note, state }: { label: string; value: string; note?: string; state?: 'met' | 'missed' }) {
  return <div className="jr-metric">
    <span className="jr-metric__label">{label}</span>
    <strong className="jr-metric__value tabular-nums">{value}</strong>
    {note && <span className={`jr-metric__note tabular-nums${state ? ` is-${state}` : ''}`}>{note}</span>}
  </div>
}

function Drivers({ title, rows, empty }: { title: string; rows: Driver[]; empty: string }) {
  return <div className="jr-drivers">
    <h4 className="jr-sub">{title}</h4>
    {rows.length ? <ul>{rows.map(row => <li key={row.name}><span className="jr-dot" style={{ background: row.color }} /><span className="jr-drivers__name" title={row.name}>{row.name}</span><span className="tabular-nums">{fmtShort(row.minutes)}</span></li>)}</ul>
      : <p className="jr-muted">{empty}</p>}
  </div>
}

function Section({ title, children, aside }: { title: string; children: ReactNode; aside?: ReactNode }) {
  return <section className="jr-an__section"><div className="jr-an__sechead"><h3 className="jr-sub">{title}</h3>{aside}</div>{children}</section>
}

const DayPanel = memo(function DayPanel({ day, onCite, citeLabel }: { day: DaySummary; onCite?(session: TimelineSession): void; citeLabel?: string }) {
  const a = useMemo(() => dayAnalytics(day), [day])
  const ticks = useMemo(() => dayTicks(day.fromMs, day.toMs).filter(t => /^(00|06|12|18|24):00$/.test(t.label)), [day.fromMs, day.toMs])
  const span = day.toMs - day.fromMs
  const { totals } = a
  const hours = totals.observedMinutes / 60
  if (totals.observedMinutes <= 0) return <p className="jr-an__empty">Nothing was observed on this day.</p>
  return <>
    <div className="jr-metrics">
      <Metric label="Observed" value={fmtShort(totals.observedMinutes)} note={`${day.coverage.status === 'complete' ? 'Full' : day.coverage.status === 'partial' ? 'Partial' : 'No'} coverage`} />
      <Metric label="Focused work" value={fmtShort(totals.focusMinutes)} note={a.focusTarget ? `${totals.focusMinutes >= a.focusTarget ? 'Met' : 'Under'} ${fmtShort(a.focusTarget)} target` : undefined}
        state={a.focusTarget ? (totals.focusMinutes >= a.focusTarget ? 'met' : 'missed') : undefined} />
      <Metric label="Distraction" value={fmtShort(totals.distractionMinutes)} note={a.distractionLimit ? (totals.distractionMinutes <= a.distractionLimit ? `Within ${fmtShort(a.distractionLimit)} limit` : `${fmtShort(totals.distractionMinutes - a.distractionLimit)} over limit`) : undefined}
        state={a.distractionLimit ? (totals.distractionMinutes <= a.distractionLimit ? 'met' : 'missed') : undefined} />
      <Metric label="Switches" value={String(totals.switches)} note={hours >= 0.5 ? `${(totals.switches / hours).toFixed(1)} an hour` : undefined} />
    </div>

    <Section title="Day rhythm" aside={<span className="jr-muted tabular-nums">00:00–24:00</span>}>
      <div className="jr-ribbon" role="img" aria-label={`Observed sessions from 00:00 to 24:00, ${fmtShort(totals.observedMinutes)} in total`}>
        {a.segments.map((s, i) => <span key={i} className="jr-ribbon__seg" style={{ left: `${s.left}%`, width: `${s.width}%`, background: s.color }} title={s.label} />)}
      </div>
      <div className="jr-ticks tabular-nums" aria-hidden="true">{ticks.map(t => <span key={t.at} style={{ left: `${((t.at - day.fromMs) / span) * 100}%` }}>{t.label.slice(0, 2)}</span>)}</div>
      <div className="jr-share" aria-hidden="true">{a.shares.map(s => <span key={s.id} style={{ flexGrow: s.share, background: s.color }} />)}</div>
      <ul className="jr-legend">{a.shares.slice(0, 5).map(s => <li key={s.id}><span className="jr-dot" style={{ background: s.color }} />{s.name}<span className="tabular-nums">{fmtShort(s.minutes)}</span></li>)}</ul>
    </Section>

    {a.targets.length > 0 && <Section title="Targets">
      <ul className="jr-targets">{a.targets.map(t => <li key={t.id}>
        <div className="jr-targets__row"><span>{t.name}</span><span className="tabular-nums">{fmtShort(t.minutes)} / {fmtShort(t.target)}</span><span className={`jr-flag is-${t.met ? 'met' : 'missed'}`}>{t.met ? 'Met' : t.kind === 'distraction' ? 'Over' : 'Missed'}</span></div>
        <div className="jr-bar" aria-hidden="true"><span style={{ width: `${Math.min(100, (t.minutes / t.target) * 100)}%`, background: t.color }} /></div>
      </li>)}</ul>
    </Section>}

    <Section title="Where the time went">
      <div className="jr-split">
        <Drivers title="Focus" rows={a.focused} empty="No focused time" />
        <Drivers title="Wasted" rows={a.wasted} empty="Nothing wasted" />
      </div>
    </Section>

    <Section title="Key sessions" aside={citeLabel ? <span className="jr-muted">Cite into {citeLabel}</span> : undefined}>
      <ul className="jr-sessions">{a.sessions.map(session => <li key={session.id}>
        <span className="jr-sessions__bar" style={{ background: a.shares.find(s => s.id === session.categoryId)?.color ?? 'var(--v-text-tertiary)' }} />
        <span className="jr-sessions__time tabular-nums">{fmtClock(session.start)}–{fmtClock(session.end)}</span>
        <span className="jr-sessions__what"><span className="jr-sessions__title" title={session.title}>{session.title}</span><span className="jr-muted">{session.domain ?? session.app} · <span className="tabular-nums">{fmtObserved(session.durationMinutes)}</span></span></span>
        {onCite && <Button variant="ghost" size="sm" className="jr-cite" aria-label={`Cite ${fmtClock(session.start)}–${fmtClock(session.end)} ${session.domain ?? session.app}`} onClick={() => onCite(session)}><Plus />Cite</Button>}
      </li>)}</ul>
    </Section>
  </>
})

const PeriodPanel = memo(function PeriodPanel({ period, cadence, date }: { period: PeriodSummary; cadence: JournalCadence; date: string }) {
  const from = periodStart(cadence, date), to = periodEnd(cadence, date)
  const known = new Map(period.days.map(d => [d.date, d]))
  // Every day of the week or month gets a column; days still to come stay empty.
  const days: PeriodDay[] = []
  for (let day = from; day <= to; day = stepJournalDate(day, 1)) days.push(known.get(day) ?? { date: day, activeMs: 0, focusedMs: 0, distractedMs: 0, switches: 0 } as PeriodDay)
  const sum = (key: 'activeMs' | 'focusedMs' | 'distractedMs' | 'switches') => days.reduce((n, d) => n + d[key], 0)
  const active = sum('activeMs') / 60000
  if (active <= 0) return <p className="jr-an__empty">Nothing was observed in this {cadence === 'weekly' ? 'week' : 'month'}.</p>
  const max = Math.max(1, ...days.map(d => d.activeMs))
  const withData = days.filter(d => d.activeMs > 0).length
  const elapsed = days.filter(d => d.date <= period.throughDate).length
  const apps = [...period.apps].sort((a, b) => b.activeMs - a.activeMs).slice(0, 5)
  return <>
    <div className="jr-metrics">
      <Metric label="Observed" value={fmtShort(active)} note={`${withData} of ${elapsed} days so far`} />
      <Metric label="Focused work" value={fmtShort(sum('focusedMs') / 60000)} note={withData ? `${fmtShort(sum('focusedMs') / 60000 / withData)} a day` : undefined} />
      <Metric label="Distraction" value={fmtShort(sum('distractedMs') / 60000)} note={withData ? `${fmtShort(sum('distractedMs') / 60000 / withData)} a day` : undefined} />
      <Metric label="Switches" value={String(sum('switches'))} />
    </div>
    <Section title="Day by day" aside={<span className="jr-muted">{shortDate(from)} – {shortDate(to)}</span>}>
      <div className={`jr-days${days.length > 10 ? ' is-month' : ''}`} role="img" aria-label="Focused and distracting time per day">
        {days.map(d => <div key={d.date} className="jr-days__col" title={`${d.date}: ${fmtShort(d.focusedMs / 60000)} focused, ${fmtShort(d.distractedMs / 60000)} distraction`}>
          <div className={`jr-days__stack${d.activeMs ? '' : ' is-empty'}`} style={{ height: `${(d.activeMs / max) * 100}%` }}>
            <span style={{ flexGrow: d.distractedMs, background: DISTRACTION_COLOR }} />
            <span style={{ flexGrow: Math.max(0, d.activeMs - d.focusedMs - d.distractedMs), background: 'var(--v-text-tertiary)' }} />
            <span style={{ flexGrow: d.focusedMs, background: 'var(--v-accent)' }} />
          </div>
          <span className="jr-days__label tabular-nums">{days.length > 10 ? Number(d.date.slice(8)) : new Date(`${d.date}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'narrow' })}</span>
        </div>)}
      </div>
      <ul className="jr-legend"><li><span className="jr-dot" style={{ background: 'var(--v-accent)' }} />Focus</li><li><span className="jr-dot" style={{ background: 'var(--v-text-tertiary)' }} />Other</li><li><span className="jr-dot" style={{ background: DISTRACTION_COLOR }} />Distraction</li></ul>
    </Section>
    {apps.length > 0 && <Section title="Top apps and sites">
      <ul className="jr-drivers__list">{apps.map(app => <li key={`${app.kind}-${app.name}`}><span className="jr-drivers__name" title={app.name}>{app.name}</span><span className="tabular-nums">{fmtShort(app.activeMs / 60000)}</span></li>)}</ul>
    </Section>}
  </>
})

export function JournalAnalyticsCard({ date, cadence, day, dayError, period, periodError, onCite, citeLabel }: {
  date: string
  cadence: JournalCadence
  day: DaySummary | null
  dayError: string
  period: PeriodSummary | null
  periodError: string
  onCite?(session: TimelineSession): void
  citeLabel?: string
}) {
  const ranged = cadence === 'weekly' || cadence === 'monthly'
  const error = ranged ? periodError : dayError
  const ready = ranged ? period : day && day.date === date ? day : null
  return <aside className="jr-an" aria-label={ranged ? `Observed this ${cadence === 'weekly' ? 'week' : 'month'}` : 'Observed this day'}>
    <header className="jr-an__head">
      <h2>{ranged ? (cadence === 'weekly' ? 'Week analytics' : 'Month analytics') : 'Day analytics'}</h2>
      <Button variant="ghost" size="sm" className="jr-an__link" asChild><a href={routeHref(ranged ? 'summary' : 'timeline', date)}>{ranged ? 'Open Overview' : 'Open Timeline'}<ArrowRight /></a></Button>
    </header>
    {error ? <p className="jr-an__empty" role="alert">{error}</p>
      : !ready ? <div className="jr-an__loading"><Skeleton className="h-[116px] w-full" /><Skeleton className="h-[72px] w-full" /><Skeleton className="h-[160px] w-full" /></div>
      : ranged ? <PeriodPanel period={period!} cadence={cadence} date={date} />
      : <DayPanel day={day!} onCite={onCite} citeLabel={citeLabel} />}
  </aside>
}
