import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Skeleton } from '@/components/ui/skeleton'
import { lazy, Suspense } from 'react'
import type { SystemBridge } from '../bridge'
import { routeHref } from './routes'
import type { Theme } from './Titlebar'

export type ThemePreference = Theme | 'system'

const SystemPage = lazy(() => import('../system/SystemPage').then(module => ({ default: module.SystemPage })))

export interface Appearance { theme: Theme; preference: ThemePreference; setPreference(value: ThemePreference): void }

/** The four Settings tabs: [hash tab, label, short label on a phone]. The first one is `#/settings`. */
export const SETTINGS_TABS = [
  ['', 'Capture & General', 'Capture'],
  ['attribution', 'Attribution & Categories', 'Attribution'],
  ['privacy', 'Privacy & Data', 'Privacy'],
  ['health', 'Health', 'Health'],
] as const

const ROUTE = { '': 'capture', attribution: 'classification', privacy: 'privacy', health: 'health' } as const

/**
 * One header for every tab, with Overview's geometry: the 28 px title at the same
 * place, the tab switch inline beside it (like Timeline's mode switch). The header
 * never unmounts on a tab switch; only the body below it changes.
 */
export function SettingsSpace({ tab, system, appearance }: { tab?: string; system: SystemBridge; appearance: Appearance }) {
  const current = (SETTINGS_TABS.find(([id]) => id === tab)?.[0] ?? '') as keyof typeof ROUTE
  return <div className="settings">
    <header className="settings-head">
      <h1 className="settings-h1">Settings</h1>
      <ToggleGroup type="single" variant="outline" size="sm" className="settings-tabs" aria-label="Settings sections" value={current || 'general'}
        onValueChange={value => { if (value) window.location.hash = routeHref('settings', null, value === 'general' ? undefined : value) }}>
        {SETTINGS_TABS.map(([id, label, short]) => <ToggleGroupItem key={id || 'general'} value={id || 'general'} aria-label={label}>
          <span className="settings-tabs__long">{label}</span><span className="settings-tabs__short" aria-hidden="true">{short}</span>
        </ToggleGroupItem>)}
      </ToggleGroup>
    </header>
    <Suspense fallback={<Skeleton className="settings-loading" />}>
      <SystemPage route={ROUTE[current]} bridge={system} appearance={appearance} />
    </Suspense>
  </div>
}
