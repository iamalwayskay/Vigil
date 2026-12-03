/** Pure helpers for the Week, Month and All time views of Summary. */
import type { SummaryPeriod } from '../../bridge.ts'
import { fmtShort, isoDate } from '../day/format.ts'

export type SummaryRange = 'day' | SummaryPeriod
export const SUMMARY_RANGES: { id: SummaryRange; label: string }[] = [
  { id: 'day', label: 'Day' },
  { id: 'week', label: 'Week' },
  { id: 'month', label: 'Month' },
  { id: 'year', label: 'Year' },
  { id: 'all', label: 'All time' },
]
export const isSummaryRange = (value: unknown): value is SummaryRange =>
  SUMMARY_RANGES.some(range => range.id === value)

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
export const WEEKDAYS_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

export const parseDate = (date: string): Date => {
  const [y, m, d] = date.split('-').map(Number)
  return new Date(y!, m! - 1, d!)
}
/** Monday is 0. */
export const weekdayIndex = (date: string): number => (parseDate(date).getDay() + 6) % 7

export function periodStart(period: SummaryPeriod, date: string): string {
  const value = parseDate(date)
  if (period === 'week') return isoDate(new Date(value.getFullYear(), value.getMonth(), value.getDate() - weekdayIndex(date)))
  if (period === 'month') return isoDate(new Date(value.getFullYear(), value.getMonth(), 1))
  if (period === 'year') return `${value.getFullYear()}-01-01`
  return date
}

/** The date one period earlier or later, never after today; null when there is none. */
export function stepPeriod(period: SummaryPeriod, date: string, direction: -1 | 1, today: string): string | null {
  if (period === 'all') return null
  const start = parseDate(periodStart(period, date))
  const next = period === 'week'
    ? new Date(start.getFullYear(), start.getMonth(), start.getDate() + 7 * direction)
    : period === 'year' ? new Date(start.getFullYear() + direction, 0, 1)
    : new Date(start.getFullYear(), start.getMonth() + direction, 1)
  const value = isoDate(next)
  if (value > today) return null
  return value
}

export function isCurrentPeriod(period: SummaryPeriod, date: string, today: string): boolean {
  return period === 'all' || periodStart(period, date) === periodStart(period, today)
}

const dm = (date: string) => { const value = parseDate(date); return `${value.getDate()} ${MONTHS[value.getMonth()]}` }

export function periodTitle(period: SummaryPeriod, startDate: string, endDate: string): string {
  const start = parseDate(startDate)
  const end = parseDate(endDate)
  if (period === 'month') return `${MONTHS_LONG[start.getMonth()]} ${start.getFullYear()}`
  if (period === 'year') return String(start.getFullYear())
  if (start.getFullYear() !== end.getFullYear()) return `${dm(startDate)} ${start.getFullYear()} – ${dm(endDate)} ${end.getFullYear()}`
  if (start.getMonth() === end.getMonth()) return `${start.getDate()}–${end.getDate()} ${MONTHS[end.getMonth()]} ${end.getFullYear()}`
  return `${dm(startDate)} – ${dm(endDate)} ${end.getFullYear()}`
}

export const monthTitle = (date: string): string => { const value = parseDate(date); return `${MONTHS_LONG[value.getMonth()]} ${value.getFullYear()}` }
export const shortDay = (date: string): string => dm(date)

export const fmtMs = (ms: number): string => fmtShort(ms / 60_000)

/** "+2h 10m vs last week"; "same as last week"; null when there is nothing to compare. */
export function deltaText(current: number, previous: number | null, period: SummaryPeriod): string | null {
  if (previous === null || period === 'all' || (current === 0 && previous === 0)) return null
  const base = period === 'week' ? 'last week' : period === 'year' ? 'last year' : 'last month'
  const minutes = Math.round((current - previous) / 60_000)
  if (minutes === 0) return `same as ${base}`
  return `${minutes > 0 ? '+' : '−'}${fmtShort(Math.abs(minutes))} vs ${base}`
}

/** Fixed focused-hour steps for the calendar, so months compare with each other. */
export const CALENDAR_STEPS_H = [1, 2, 3, 4, 5]
export function calendarLevel(focusedMs: number): number {
  if (focusedMs <= 0) return 0
  const hours = focusedMs / 3_600_000
  const index = CALENDAR_STEPS_H.findIndex(step => hours < step)
  return index < 0 ? CALENDAR_STEPS_H.length : index + 1
}

/** 0 (none) to 5, relative to the busiest cell. */
export function heatLevel(ms: number, max: number): number {
  if (ms <= 0 || max <= 0) return 0
  return Math.min(5, Math.max(1, Math.ceil((ms / max) * 5)))
}

/** Months (first-of-month dates) covering a date range, oldest first. */
export function monthsBetween(startDate: string, endDate: string): string[] {
  const list: string[] = []
  const end = parseDate(endDate)
  for (let at = new Date(parseDate(startDate).getFullYear(), parseDate(startDate).getMonth(), 1);
    at <= end && list.length < 30; at = new Date(at.getFullYear(), at.getMonth() + 1, 1)) list.push(isoDate(at))
  return list
}
