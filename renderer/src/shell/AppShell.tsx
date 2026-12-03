import { PomodoroPrompt } from '../board/pomodoro/PomodoroPrompt'
import { PomodoroProvider } from '../board/pomodoro/PomodoroContext'
import { CategoriesProvider, useCategoryBridge } from '../board/categories'
import { SettingsSpace, type ThemePreference } from './SpaceContent'
import '../board/widgets/widgets.css'
import './onboarding.css'
/**
 * The window frame shared by the production entry and the isolated preview:
 * the 56 px top dock (bottom dock on a phone) and exactly one mounted route. It receives its bridges
 * from the entry point and never connects to anything itself.
 */
import { lazy, Suspense, useEffect, useState } from 'react'
import { DayProvider } from '../board/day/store'
import { Skeleton } from '@/components/ui/skeleton'
import type { RendererBridge, ShellBridge, SystemBridge } from '../bridge.ts'
import { InterventionRecovery } from '../system/Intervention.tsx'
import { Navigation } from './Navigation.tsx'
import { OnboardingDialog } from './OnboardingDialog.tsx'
import { isDateless, isDayRoute, parseRoute, routeHref } from './routes.ts'
import { Titlebar, type Theme } from './Titlebar.tsx'

const Day = lazy(() => import('../board/day/Day').then(module => ({ default: module.Day })))
const SystemPage = lazy(() => import('../system/SystemPage').then(module => ({ default: module.SystemPage })))
const JournalPage = lazy(() => import('../board/journal/JournalPage').then(module => ({ default: module.JournalPage })))

export interface AppConnections {
  bridge: RendererBridge
  shell: ShellBridge
  system: SystemBridge
}

function useHash(): string {
  const [hash, setHash] = useState(() => window.location.hash)
  useEffect(() => {
    const onChange = () => setHash(window.location.hash)
    window.addEventListener('hashchange', onChange)
    return () => window.removeEventListener('hashchange', onChange)
  }, [])
  return hash
}

function initialTheme(): Theme {
  const saved = window.localStorage.getItem('vigil-theme')
  if (saved === 'light' || saved === 'dark') return saved
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

export function AppShell({ connections, sample = false }: { connections: AppConnections; sample?: boolean }) {
  return <PomodoroProvider bridge={connections.system}><CategoriesProvider system={connections.system}><ConnectedShell connections={connections} sample={sample} /></CategoriesProvider></PomodoroProvider>
}

function ConnectedShell({ connections, sample }: { connections: AppConnections; sample: boolean }) {
  const bridge = useCategoryBridge(connections.bridge)
  const hash = useHash()
  const route = parseRoute(hash)
  const [theme, setTheme] = useState<Theme>(initialTheme)
  // 'system' means no saved choice: the page follows the OS scheme (the default).
  const [followSystem, setFollowSystem] = useState(() => !window.localStorage.getItem('vigil-theme'))
  const [dayDate, setDayDate] = useState(route.date)

  useEffect(() => {
    const canonical = routeHref(route.id, route.date, route.tab)
    if (hash !== canonical) window.location.replace(canonical)
  }, [hash, route.date, route.id, route.tab])

  useEffect(() => {
    if (!isDateless(route.id)) setDayDate(route.date)
  }, [route.date, route.id])

  useEffect(() => {
    document.documentElement.dataset.theme = theme
  }, [theme])

  useEffect(() => {
    if (!followSystem) return
    const systemTheme = window.matchMedia('(prefers-color-scheme: dark)')
    setTheme(systemTheme.matches ? 'dark' : 'light')
    const onSystemTheme = (event: MediaQueryListEvent) => {
      if (!window.localStorage.getItem('vigil-theme')) setTheme(event.matches ? 'dark' : 'light')
    }
    systemTheme.addEventListener('change', onSystemTheme)
    return () => systemTheme.removeEventListener('change', onSystemTheme)
  }, [followSystem])

  const changeTheme = (next: Theme) => {
    window.localStorage.setItem('vigil-theme', next)
    setFollowSystem(false)
    setTheme(next)
  }
  const setPreference = (next: ThemePreference) => {
    if (next !== 'system') { changeTheme(next); return }
    window.localStorage.removeItem('vigil-theme')
    setFollowSystem(true)
  }

  const appearance = { theme, preference: followSystem ? 'system' as const : theme, setPreference }
  return (
    <div className="vigil-app">
      <Titlebar sample={sample} shell={connections.shell} theme={theme} onTheme={changeTheme}>
        <Navigation active={route.id} date={dayDate} />
      </Titlebar>
      {/* The one scroll container. A stable gutter means no route or range switch moves content sideways. */}
      <main className="vigil-content" id="main-content">
        <div className="vigil-page">
          <Suspense fallback={<Skeleton className="journal-loading" />}>
            {/* Every space owns its one-row header: Timeline its mode switch, Focus and Settings their tabs. */}
            {isDayRoute(route.id) ? (
              <DayProvider bridge={bridge}>
                {/* All activity ↔ Review is one mounted Timeline, so search, selection and scroll survive the switch. */}
                <div className="vigil-route" key={route.id === 'timeline' ? 'timeline' : route.id}>
                  <Day view={route.tab === 'review' ? 'review' : route.id as 'summary' | 'timeline'} system={connections.system} />
                </div>
              </DayProvider>
            ) : route.id === 'journal' ? <JournalPage bridge={bridge} system={connections.system} date={route.date} />
              : route.id === 'settings' ? <SettingsSpace tab={route.tab} system={connections.system} appearance={appearance} />
              : <SystemPage route="focus" tab={route.tab} bridge={connections.system} appearance={appearance} />}
          </Suspense>
        </div>
      </main>
      <PomodoroPrompt />
      <InterventionRecovery bridge={connections.system} />
      {connections.system && <OnboardingDialog bridge={connections.system} />}
    </div>
  )
}
