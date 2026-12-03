interface PreferenceStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

import { templatePreference, TEMPLATES, type DashboardPreference } from '../board/widgets/model'
import { WIDGETS } from '../board/widgets/registry'
const DASHBOARD_KEY = 'vigil.dashboard.v4'
export function readDashboardPreference(storage: PreferenceStorage): DashboardPreference {
  try {
    const value = JSON.parse(storage.getItem(DASHBOARD_KEY) ?? 'null')
    if (!value || !TEMPLATES.some(t => t.id === value.template) || !Array.isArray(value.widgets) || !Array.isArray(value.pins)) return templatePreference('classic')
    const seen = new Set<string>()
    const widgets = value.widgets.filter((w: any) => w && WIDGETS.some(r => r.id === w.id) && !seen.has(w.id) && seen.add(w.id) && typeof w.enabled === 'boolean' && ['full', 'half', 'rail'].includes(w.span))
    return { template: value.template, widgets: [...widgets, ...templatePreference(value.template).widgets.filter(w => !seen.has(w.id)).map(w => ({ ...w, enabled: w.id === 'habits' ? w.enabled : false }))], pins: [...new Set<string>(value.pins.filter((id: unknown) => typeof id === 'string' && /^[a-z0-9_-]{1,64}$/.test(id)))].slice(0, 32) }
  } catch { return templatePreference('classic') }
}
export function writeDashboardPreference(storage: PreferenceStorage, value: DashboardPreference): void {
  try { storage.setItem(DASHBOARD_KEY, JSON.stringify(value)) } catch { /* session remains usable when storage is full */ }
}

/** One in-memory copy of the Overview layout, shared by the header's Customize sheet and the board. */
let shared: DashboardPreference | null = null
const listeners = new Set<() => void>()
export function subscribeDashboardPreference(listener: () => void): () => void { listeners.add(listener); return () => { listeners.delete(listener) } }
export function currentDashboardPreference(): DashboardPreference { return shared ??= readDashboardPreference(window.localStorage) }
export function updateDashboardPreference(change: (current: DashboardPreference) => DashboardPreference): void {
  const next = change(currentDashboardPreference())
  if (next === shared) return
  shared = next
  writeDashboardPreference(window.localStorage, next)
  for (const listener of listeners) listener()
}
