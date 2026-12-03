export type DayRoute = 'summary' | 'timeline' | 'review' | 'goals'
export type SystemRoute = 'focus' | 'capture' | 'classification' | 'data' | 'privacy' | 'health' | 'settings'
export type AppRoute = DayRoute | SystemRoute | 'journal'
export type Space = 'summary' | 'timeline' | 'focus' | 'journal' | 'settings'
export interface NavRoute { id: Space; label: string }
/** The top dock: four spaces — Overview, Timeline, Journal, Settings. */
export const DEFAULT_ROUTE = 'summary' as const
export const NAV_ROUTES: readonly NavRoute[] = [
  { id: 'summary', label: 'Overview' },
  { id: 'timeline', label: 'Timeline' },
  { id: 'journal', label: 'Journal' },
  { id: 'settings', label: 'Settings' },
]
/** Old hashes. Goals (the day's targets) now lives on Overview's Targets widget. */
const LEGACY: Partial<Record<AppRoute, [Space, string?]>> = { review: ['timeline', 'review'], goals: ['summary'], capture: ['settings', 'tracking'], classification: ['settings', 'attribution'], data: ['settings', 'privacy'], privacy: ['settings', 'privacy'], health: ['settings', 'health'] }
const TABS: Record<Space, string[]> = { summary: [], timeline: ['review'], focus: ['profiles', 'history'], journal: [], settings: ['attribution', 'privacy', 'health'] }
/** Spaces with no day in their address. */
export function isDateless(id: Space): boolean { return id === 'settings' || id === 'focus' }
export function validDate(value: string | null | undefined): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const [y, m, d] = value.split('-').map(Number); const date = new Date(y!, m! - 1, d!)
  return date.getFullYear() === y && date.getMonth() === m! - 1 && date.getDate() === d
}
export function isDayRoute(route: AppRoute): route is DayRoute { return ['summary', 'timeline', 'review', 'goals'].includes(route) }
export function parseRoute(hash: string): { id: Space; date: string | null; tab?: string } {
  const match = /^#\/([a-z-]+)(?:\/(\d{4}-\d{2}-\d{2}))?(?:\?tab=([a-z-]+))?$/.exec(hash)
  const raw = match?.[1] as AppRoute
  const legacy = LEGACY[raw]; const id = legacy?.[0] ?? raw as Space
  if (!Object.hasOwn(TABS, id)) return { id: DEFAULT_ROUTE, date: null }
  const tab = legacy?.[1] ?? match?.[3]
  return { id, date: !isDateless(id) && validDate(match?.[2]) ? match![2]! : null, ...(tab && TABS[id].includes(tab) ? { tab } : {}) }
}
export function routeHref(route: AppRoute, date: string | null = null, tab?: string): string {
  const legacy = LEGACY[route]; const id = legacy?.[0] ?? route as Space; const segment = legacy?.[1] ?? tab
  return `#/${id}${!isDateless(id) && validDate(date) ? `/${date}` : ''}${segment && TABS[id]?.includes(segment) ? `?tab=${segment}` : ''}`
}
