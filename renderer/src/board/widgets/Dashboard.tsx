import { Suspense, useEffect, useState, useSyncExternalStore } from 'react'
import { ArrowDown, ArrowUp, SlidersHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Sheet, SheetTrigger, SheetContent, SheetHeader, SheetTitle, SheetDescription } from '@/components/ui/sheet'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Skeleton } from '@/components/ui/skeleton'
import { Alert, AlertDescription } from '@/components/ui/alert'
import type { PeriodSummary, RendererBridge, SummaryPeriod, SystemBridge } from '../../bridge'
import type { DaySummary } from '../day/types'
import type { SummaryRange } from '../period/model'
import { useCategories } from '../categories'
import { TEMPLATES, templatePreference, type TemplateId, type DashboardPreference, type WidgetSpan } from './model'
import { currentDashboardPreference, subscribeDashboardPreference, updateDashboardPreference } from '../../shell/preferences'
import { WIDGETS } from './registry'
import './widgets.css'

function useDashboardPreference(): DashboardPreference {
  return useSyncExternalStore(subscribeDashboardPreference, currentDashboardPreference, currentDashboardPreference)
}

/** The Customize sheet. It lives in the page header (one bar with the range controls) and shares the layout store with the board. */
export function DashboardCustomize({ scope }: { scope: 'day' | 'period' }) {
  const preferences = useDashboardPreference()
  const { categories } = useCategories()
  const set = updateDashboardPreference
  const chooseTemplate = (id: TemplateId) => set(current => ({ ...templatePreference(id), pins: current.pins }))
  const update = (id: string, patch: Partial<DashboardPreference['widgets'][number]>) => set(p => ({ ...p, widgets: p.widgets.map(w => w.id === id ? { ...w, ...patch } : w) }))
  const move = (id: string, delta: number) => set(p => { const widgets = [...p.widgets]; const index = widgets.findIndex(w => w.id === id); const next = index + delta; if (next < 0 || next >= widgets.length) return p; [widgets[index], widgets[next]] = [widgets[next]!, widgets[index]!]; return { ...p, widgets } })
  return <Sheet>
    <SheetTrigger asChild><Button variant="outline" className="day-customize"><SlidersHorizontal size={16} />Customize</Button></SheetTrigger>
    <SheetContent className="customize-sheet">
      <SheetHeader><SheetTitle>Customize Overview</SheetTitle><SheetDescription>Layout, widgets and pinned categories</SheetDescription></SheetHeader>
      <div className="customize-body">
        <div className="customize-layout">
          <label htmlFor="dashboard-template">Layout</label>
          <Select value={preferences.template} onValueChange={value => chooseTemplate(value as TemplateId)}>
            <SelectTrigger id="dashboard-template" aria-label="Dashboard layout"><SelectValue /></SelectTrigger>
            <SelectContent>{TEMPLATES.map(t => <SelectItem key={t.id} value={t.id}>{t.title}</SelectItem>)}</SelectContent>
          </Select>
          <Button variant="outline" onClick={() => set(() => templatePreference(preferences.template))}>Reset</Button>
        </div>
        <h3>Widgets</h3>
        <div className="customize-list">{preferences.widgets.map((w, index) => {
          const r = WIDGETS.find(r => r.id === w.id)!
          return <div key={w.id} className="customize-row">
            <div><label htmlFor={`widget-${w.id}`}>{r.title}</label><small>{r.description}{!r.scopes.includes(scope) ? ' · Day only' : ''}</small></div>
            <Switch id={`widget-${w.id}`} checked={w.enabled} onCheckedChange={enabled => update(w.id, { enabled })} />
            <div className="customize-controls">
              <ToggleGroup type="single" variant="outline" size="sm" value={w.span} aria-label={`${r.title} width`} onValueChange={span => { if (span) update(w.id, { span: span as WidgetSpan }) }}>
                <ToggleGroupItem value="half">Half</ToggleGroupItem><ToggleGroupItem value="full">Full</ToggleGroupItem>{preferences.template === 'control' && <ToggleGroupItem value="rail">Rail</ToggleGroupItem>}
              </ToggleGroup>
              <Button size="icon-sm" variant="ghost" disabled={index === 0} aria-label={`Move ${r.title} up`} onClick={() => move(w.id, -1)}><ArrowUp size={16} /></Button>
              <Button size="icon-sm" variant="ghost" disabled={index === preferences.widgets.length - 1} aria-label={`Move ${r.title} down`} onClick={() => move(w.id, 1)}><ArrowDown size={16} /></Button>
            </div>
          </div>
        })}</div>
        <h3>Pinned categories</h3>
        {categories.map(c => <div className="pin-row" key={c.id}><label htmlFor={`pin-${c.id}`}>{c.name}</label><Switch id={`pin-${c.id}`} checked={preferences.pins.includes(c.id)} onCheckedChange={pin => set(p => ({ ...p, pins: pin ? [...p.pins, c.id] : p.pins.filter(id => id !== c.id) }))} /></div>)}
      </div>
    </SheetContent>
  </Sheet>
}

export function Dashboard({ day, system, period = null }: { day: DaySummary; system: SystemBridge; period?: PeriodSummary | null }) {
  const { categories, error } = useCategories()
  const preferences = useDashboardPreference()
  const [selected, setSelected] = useState('observed')
  const scope = period ? 'period' : 'day'
  const visible = preferences.widgets.filter(w => w.enabled && WIDGETS.find(r => r.id === w.id)?.scopes.includes(scope))
  const render = (w: DashboardPreference['widgets'][number]) => {
    const registration = WIDGETS.find(r => r.id === w.id)!
    const Component = registration.component
    return <div key={w.id} className={`widget-slot span-${w.span}`} data-widget={w.id}>
      <Suspense fallback={<Skeleton className={`widget-skeleton widget-skeleton--${w.id}`} />}>
        <Component day={day} period={period} categories={categories} system={system} selected={selected} onSelect={setSelected} pins={preferences.pins} span={w.span} />
      </Suspense>
    </div>
  }
  return <div className="modular-dashboard">
    {error && <Alert variant="destructive"><AlertDescription>{error} · Default labels shown</AlertDescription></Alert>}
    {preferences.template === 'control'
      ? <div className="dashboard-control"><div className="widget-grid">{visible.filter(w => w.span !== 'rail').map(render)}</div><aside className="widget-rail" aria-label="Quick actions">{visible.filter(w => w.span === 'rail').map(render)}</aside></div>
      : <div className="widget-grid">{visible.map(render)}</div>}
    {!visible.length && <p className="widget-empty">No widgets selected · Open Customize to add widgets</p>}
  </div>
}

/**
 * The one Overview board for every range. Switching Day / Week / Month / Year / All time never unmounts it:
 * the previous view stays on screen, dimmed, until the next period arrives (stale-while-revalidate), and an
 * older response never overwrites a newer request.
 */
const periodCache = new Map<string, PeriodSummary>()
function cachePeriod(key: string, data: PeriodSummary) {
  periodCache.delete(key)
  periodCache.set(key, data)
  while (periodCache.size > 16) periodCache.delete(periodCache.keys().next().value!)
}

export function OverviewBoard({ bridge, system, range, date, day, dayStale = false }: { bridge: RendererBridge; system: SystemBridge; range: SummaryRange; date: string; day: DaySummary; dayStale?: boolean }) {
  const key = `${range}:${date}`
  const [shown, setShown] = useState<{ key: string; data: PeriodSummary } | null>(() => {
    const cached = range !== 'day' ? periodCache.get(key) : undefined
    return cached ? { key, data: cached } : null
  })
  const [error, setError] = useState('')
  useEffect(() => {
    setError('')
    if (range === 'day') return
    const cached = periodCache.get(key)
    if (cached) setShown({ key, data: cached })
    let active = true, busy = false
    async function load() {
      if (busy || document.hidden) return
      busy = true
      try { const next = await bridge.getPeriod(range as SummaryPeriod, date); cachePeriod(key, next); if (active) { setShown({ key, data: next }); setError('') } }
      catch { if (active) setError('This period could not be loaded') }
      finally { busy = false }
    }
    void load()
    const timer = setInterval(() => void load(), 300000)
    const onVisible = () => { void load() }
    document.addEventListener('visibilitychange', onVisible)
    return () => { active = false; clearInterval(timer); document.removeEventListener('visibilitychange', onVisible) }
  }, [bridge, range, date, key])
  const cachedCurrent = range === 'day' ? null : periodCache.get(key) ?? null
  const period = range === 'day' ? null : cachedCurrent ?? shown?.data ?? null
  const stale = range === 'day' ? dayStale : !cachedCurrent && shown?.key !== key
  return <>
    {error && <Alert variant="destructive"><AlertDescription>{error} · Last numbers shown</AlertDescription></Alert>}
    <div className={`overview-board${stale ? ' is-stale' : ''}`} aria-busy={stale || undefined}>
      <Dashboard day={day} system={system} period={period} />
    </div>
  </>
}
