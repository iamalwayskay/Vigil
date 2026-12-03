/**
 * Pure formatting/day helpers.
 *
 * Adapted from trench-flow `board/day/format.ts` (MIT, pinned commit
 * 8390d5d1972653a82828c6b5bf0c7f402f64683f). Vigil uses exact civil days, so
 * the friend's configurable day-start helpers are replaced by 00:00–24:00 axis
 * ticks that stay correct across DST.
 */

/** 47 → "47m", 60 → "1h", 582 → "9h 42m", 0 → "0m". */
export function fmtShort(minutes: number): string {
  const m = Math.max(0, Math.round(minutes))
  const h = Math.floor(m / 60)
  const r = m % 60
  if (!h) return `${r}m`
  return r ? `${h}h ${r}m` : `${h}h`
}

/** 739 → "12 hours 19 minutes", 60 → "1 hour", 1 → "1 minute". */
export function fmtLong(minutes: number): string {
  const m = Math.max(0, Math.round(minutes))
  const h = Math.floor(m / 60)
  const r = m % 60
  const hs = h ? `${h} hour${h === 1 ? '' : 's'}` : ''
  const ms = r || !h ? `${r} minute${r === 1 ? '' : 's'}` : ''
  return [hs, ms].filter(Boolean).join(' ')
}

/** 582 → "9.7" (hours, one decimal, no trailing ".0"). */
export function fmtHours(minutes: number): string {
  const v = Math.round((Math.max(0, minutes) / 60) * 10) / 10
  return Number.isInteger(v) ? String(v) : v.toFixed(1)
}

/** ISO time → "14:05" in local time. */
export function fmtClock(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** Local civil date of a timestamp, as YYYY-MM-DD. */
export function isoDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** The local civil day running now. Vigil days always begin at 00:00. */
export function todayDate(now = new Date()): string {
  return isoDate(now)
}

export function shiftDate(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number)
  return isoDate(new Date(y!, m! - 1, d! + days))
}

export function dayLabel(date: string, today: string): string {
  if (date === today) return 'Today'
  if (date === shiftDate(today, -1)) return 'Yesterday'
  const [y, m, d] = date.split('-').map(Number)
  return new Date(y!, m! - 1, d!).toLocaleDateString('en-GB', {
    weekday: 'long', day: 'numeric', month: 'long',
  })
}

export interface Arc {
  start: number
  end: number
}

/**
 * The ring's segments, in degrees clockwise from 12 o'clock. Each value gets its
 * share of the circle minus a fixed gap between segments; zero values get no
 * segment (null). One segment fills the whole circle with no gap.
 */
export function ringArcs(values: number[], gapDeg = 6): (Arc | null)[] {
  const total = values.reduce((s, v) => s + Math.max(0, v), 0)
  const live = values.filter((v) => v > 0).length
  if (!total) return values.map(() => null)
  if (live === 1) return values.map((v) => (v > 0 ? { start: 0, end: 360 } : null))
  const usable = 360 - gapDeg * live
  let at = gapDeg / 2
  return values.map((v) => {
    if (v <= 0) return null
    const span = (v / total) * usable
    const arc = { start: at, end: at + span }
    at += span + gapDeg
    return arc
  })
}

/** SVG path for an arc of a circle centred at (c, c). */
export function arcPath(c: number, r: number, a: Arc): string {
  const pt = (deg: number) => {
    const rad = ((deg - 90) * Math.PI) / 180
    return `${(c + r * Math.cos(rad)).toFixed(2)} ${(c + r * Math.sin(rad)).toFixed(2)}`
  }
  if (a.end - a.start >= 359.99) {
    return `M ${pt(0)} A ${r} ${r} 0 1 1 ${pt(180)} A ${r} ${r} 0 1 1 ${pt(359.99)}`
  }
  const large = a.end - a.start > 180 ? 1 : 0
  return `M ${pt(a.start)} A ${r} ${r} 0 ${large} 1 ${pt(a.end)}`
}

/**
 * How a bar against a target is drawn. The track spans max(actual, target), so
 * going over the target never clips: the target becomes a marker inside the track.
 */
export function targetFill(actual: number, target: number) {
  const a = Math.max(0, actual)
  const t = Math.max(0, target)
  const scale = Math.max(a, t) || 1
  return {
    fill: a / scale,
    marker: t / scale,
    over: t > 0 && a > t,
    ratio: t ? a / t : 0,
    scale,
  }
}

/**
 * Colour tokens → hex. The six category hues (blue, aqua, amber, magenta, violet,
 * orange, in the category order of `CATEGORY_META`) are one set that passes the
 * dataviz palette validator on both Vigil surfaces (#ffffff light, #19191b dark);
 * see DESIGN.md "Category palette". `slate` is the unclassified neutral.
 */
export const DAY_COLORS: Record<string, string> = {
  blue: '#3987E5',
  aqua: '#199E70',
  green: '#199E70',
  teal: '#168B8B',
  rose: '#D55181',
  amber: '#C98500',
  magenta: '#D55181',
  violet: '#9085E9',
  orange: '#D95926',
  sky: '#2F7FD1',
  sun: '#D69A00',
  plum: '#7A55C9',
  ink: '#4A4A4A',
  slate: '#8A94A3',
  red: '#C8423B',
  stone: '#A39E93',
}

export const colorOf = (token: string | undefined): string =>
  (token && DAY_COLORS[token]) || (token?.startsWith('#') ? token : DAY_COLORS.slate!)

export const DISTRACTION_COLOR = DAY_COLORS.orange!
export const NEUTRAL_COLOR = '#C9C3B8'

/** "distracted 2×, 6m" for a card's distractions; null when there are none. */
export function distractionChip(list: { minutes: number }[] | undefined): string | null {
  if (!list?.length) return null
  return `distracted ${list.length}×, ${fmtShort(list.reduce((s, d) => s + d.minutes, 0))}`
}

export function minutesBetween(a: string, b: string): number {
  return Math.max(0, Math.round((new Date(b).getTime() - new Date(a).getTime()) / 60000))
}

/** Local HH:MM for a wall-clock millisecond value. */
export function clockOf(ms: number): string {
  const d = new Date(ms)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

export interface DayTick {
  at: number
  label: string
}

/**
 * Exact local-day axis: every hour boundary plus the closing 24:00. A DST day
 * produces 23 or 25 real hours; repeated wall-clock labels get their UTC offset
 * so the axis never pretends the civil day is always 24 equal hours.
 */
export function dayTicks(fromMs: number, toMs: number): DayTick[] {
  const ticks: DayTick[] = []
  for (let at = fromMs; at < toMs; at += 3_600_000) {
    ticks.push({ at, label: clockOf(at) })
  }
  ticks.push({ at: toMs, label: '24:00' })
  const counts = new Map<string, number>()
  for (const tick of ticks) counts.set(tick.label, (counts.get(tick.label) ?? 0) + 1)
  for (const tick of ticks) {
    if ((counts.get(tick.label) ?? 0) > 1) {
      const offset = -new Date(tick.at).getTimezoneOffset() / 60
      tick.label += ` UTC${offset >= 0 ? '+' : ''}${offset}`
    }
  }
  return ticks
}

/** Positive sub-minute observations must not read as zero activity. */
export function fmtActivityDuration(start: string, end: string): string {
  const ms = new Date(end).getTime() - new Date(start).getTime()
  if (!Number.isFinite(ms) || ms <= 0) return '0m'
  return ms < 60_000 ? '<1m' : fmtShort(ms / 60_000)
}
