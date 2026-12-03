import { parseRoute } from '../../shell/routes'
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import type { RendererBridge } from '../../bridge.ts'
import type { DaySummary, TimelineZoom } from './types.ts'
import { dayLabel, todayDate } from './format.ts'
import { dayRouteDate, dayRouteHash, isDayView, type DayView } from './view.ts'

const POLL_MS = 30 * 1000

interface DayStoreValue {
  bridge: RendererBridge
  date: string
  today: string
  label: string
  day: DaySummary | null
  error: string | null
  zoom: TimelineZoom
  moving: boolean
  reload(): Promise<void>
  navigate(direction: -1 | 0 | 1): Promise<void>
  chooseDate(value: string): void
  changeZoom(value: TimelineZoom): Promise<void>
}

const DayStore = createContext<DayStoreValue | null>(null)

function viewFromHash(hash: string): DayView {
  const route = parseRoute(hash)
  if (route.id === 'timeline' && route.tab === 'review') return 'review'
  if (route.id === 'focus' && route.tab === 'targets') return 'goals'
  return isDayView(route.id) ? route.id : 'summary'
}

function isDayHash(hash: string): boolean {
  return ['summary', 'timeline', 'focus'].includes(parseRoute(hash).id)
}

export function DayProvider({ bridge, children }: { bridge: RendererBridge; children: ReactNode }) {
  const [date, setDate] = useState(() => dayRouteDate(window.location.hash) ?? todayDate())
  const [day, setDay] = useState<DaySummary | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [zoom, setZoom] = useState<TimelineZoom>(1)
  const [moving, setMoving] = useState(false)
  const selectedDate = useRef(date)
  const pendingDate = useRef<string | null>(null)
  const generation = useRef(0)
  const alive = useRef(true)

  const reload = useCallback(async () => {
    if (pendingDate.current === date) return
    pendingDate.current = date
    const current = ++generation.current
    try {
      const next = await bridge.getDay(date)
      if (alive.current && current === generation.current) {
        setDay(next)
        setError(null)
      }
    } catch (reason) {
      if (alive.current && current === generation.current) {
        setError(reason instanceof Error ? reason.message : 'The day could not be loaded.')
      }
    } finally {
      if (current === generation.current) pendingDate.current = null
    }
  }, [bridge, date])

  useEffect(() => {
    alive.current = true
    setDay(null)
    setError(null)
    void reload()
    const tick = () => {
      if (document.visibilityState === 'visible') void reload()
    }
    const timer = window.setInterval(tick, POLL_MS)
    document.addEventListener('visibilitychange', tick)
    return () => {
      alive.current = false
      generation.current++
      pendingDate.current = null
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [reload])

  useEffect(() => {
    const onHash = () => {
      if (!isDayHash(window.location.hash)) return
      const explicit = dayRouteDate(window.location.hash)
      if (!explicit && selectedDate.current !== todayDate()) {
        const preserved = dayRouteHash(viewFromHash(window.location.hash), selectedDate.current, todayDate())
        if (preserved !== window.location.hash) window.location.hash = preserved
        return
      }
      const next = explicit ?? todayDate()
      selectedDate.current = next
      setDate(current => current === next ? current : next)
    }
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  const navigate = useCallback(async (direction: -1 | 0 | 1) => {
    if (moving) return
    setMoving(true)
    setError(null)
    try {
      const next = await bridge.navigateDay(direction === 0 ? null : date, direction)
      const today = todayDate()
      selectedDate.current = next
      setDate(next)
      window.location.hash = dayRouteHash(viewFromHash(window.location.hash), next, today)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The day could not be changed.')
    } finally {
      setMoving(false)
    }
  }, [bridge, date, moving])

  const chooseDate = useCallback((value: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return
    selectedDate.current = value
    setDate(value)
    window.location.hash = dayRouteHash(viewFromHash(window.location.hash), value, todayDate())
  }, [])

  const changeZoom = useCallback(async (next: TimelineZoom) => {
    try {
      setZoom(await bridge.setZoom(next))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Zoom could not be changed.')
    }
  }, [bridge])

  const today = todayDate()
  const value = useMemo<DayStoreValue>(() => ({
    bridge,
    date,
    today,
    label: dayLabel(date, today),
    day,
    error,
    zoom,
    moving,
    reload,
    navigate,
    chooseDate,
    changeZoom,
  }), [bridge, date, today, day, error, zoom, moving, reload, navigate, chooseDate, changeZoom])

  return <DayStore.Provider value={value}>{children}</DayStore.Provider>
}

export function useDayStore(): DayStoreValue {
  const value = useContext(DayStore)
  if (!value) throw new Error('DAY_PROVIDER_MISSING')
  return value
}
