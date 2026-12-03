import { parseRoute, routeHref } from '../../shell/routes'
export const DAY_VIEWS = ['summary', 'timeline', 'review', 'goals'] as const
export type DayView = typeof DAY_VIEWS[number]

const SECTIONS = {
  summary: ['widgets'],
  timeline: ['timeline', 'apps'],
  review: ['review', 'corrections'],
  goals: ['targets', 'categories', 'apps'],
} as const satisfies Record<DayView, readonly string[]>

export function isDayView(value: unknown): value is DayView {
  return typeof value === 'string' && (DAY_VIEWS as readonly string[]).includes(value)
}

function validDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) return false
  const [year, month, day] = match.slice(1).map(Number)
  const date = new Date(year!, month! - 1, day!)
  return date.getFullYear() === year && date.getMonth() === month! - 1 && date.getDate() === day
}

export function dayRouteDate(hash: string): string | null {
  return parseRoute(hash).date
}

export function dayRouteHash(view: DayView, date: string, today: string): string {
  if (!isDayView(view)) throw new Error('INVALID_DAY_VIEW')
  if (!validDate(date) || !validDate(today)) throw new Error('INVALID_DAY_DATE')
  return routeHref(view, date === today ? null : date)
}

export function dayViewSections(view: DayView): readonly string[] {
  if (!isDayView(view)) throw new Error('INVALID_DAY_VIEW')
  return [...SECTIONS[view]]
}
