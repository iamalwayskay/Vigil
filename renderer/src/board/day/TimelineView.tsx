import { TimelineCheckinsStrip } from '../pomodoro/CheckinsPanel'
/**
 * Timeline space: a 24-hour ribbon you can scrub, one filter bar, then list and
 * detail (dashboard-design layout 8): the day as Story cards, sessions or raw
 * blocks under a vertical hour axis on the left, and the sticky Activity
 * Inspector on the right (a bottom Sheet below 960 px). Review is the same
 * screen filtered to blocks that need a human look.
 */
import {
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
} from 'react'
import { Camera, ImageOff, Search, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { Input } from '@/components/ui/input'
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import type { CategorySpec, RendererBridge, SystemBridge, TaggingRule } from '../../bridge.ts'
import type { DayCategory, DaySummary, TimelineItem, TimelineZoom } from './types.ts'
import { clockOf, colorOf, dayTicks, fmtActivityDuration, fmtClock, fmtShort } from './format.ts'
import { useThumbnail } from './Evidence.tsx'
import {
  UNCLASSIFIED,
  entryItems,
  filterTimelineItems,
  findMatchingDayBlocks,
  fmtObserved,
  groupByHour,
  groupIntoSessions,
  groupIntoStoryCards,
  isSession,
  isStoryCard,
  itemApp,
  itemDomain,
  needsReview,
  reviewCounts,
  type CategoryFilter,
  type StoryCard,
  type TimelineEntry,
  type TimelineSession,
} from './timeline-model.ts'
import { TimelineInspector, type BulkAction, type InspectorStatus, type PickableCategory } from './TimelineInspector.tsx'
import './timeline.css'

/** Rows rendered before "Show more": a 1,800-block day never mounts 1,800 rows at once. */
const PAGE = 150
const GROUPING_KEY = 'vigil.timeline.grouping'
/** Corrections in flight at once while one click recategorizes a whole app or site. */
const BULK_PARALLEL = 3
type Grouping = 'story' | 'sessions' | 'raw'
export type TimelineMode = 'full' | 'review'

const NOUN: Record<Grouping, [string, string]> = { story: ['card', 'cards'], sessions: ['session', 'sessions'], raw: ['block', 'blocks'] }

function savedGrouping(): Grouping {
  try {
    const value = window.localStorage.getItem(GROUPING_KEY)
    return value === 'sessions' || value === 'raw' ? value : 'story'
  } catch { return 'story' }
}

function useMedia(query: string): boolean {
  return useSyncExternalStore(
    notify => { const list = window.matchMedia(query); list.addEventListener('change', notify); return () => list.removeEventListener('change', notify) },
    () => window.matchMedia(query).matches,
  )
}

const ms = (iso: string) => new Date(iso).getTime()
const lead = (entry: TimelineEntry): TimelineItem => isSession(entry) ? entry.representativeItem : entry

function entryDuration(entry: TimelineEntry): string {
  return isSession(entry) ? fmtObserved(entry.durationMinutes) : fmtActivityDuration(entry.start, entry.end)
}

/* ---------- 24-hour ribbon and scrubber ---------- */

interface Segment { session: TimelineSession; from: number; to: number; left: number; width: number; color: string; matched: boolean }
interface Scrub { x: number; at: number; index: number }

/** The segment under `at`, else the nearest one within `slack` ms; -1 when the pointer is over empty time. */
function segmentAt(segments: Segment[], at: number, slack: number): number {
  let low = 0
  let high = segments.length - 1
  let last = -1
  while (low <= high) {
    const mid = (low + high) >> 1
    if (segments[mid]!.from <= at) { last = mid; low = mid + 1 } else high = mid - 1
  }
  let best = -1
  let bestDistance = slack
  for (const index of [last - 1, last, last + 1]) {
    const segment = segments[index]
    if (!segment) continue
    const distance = at < segment.from ? segment.from - at : at > segment.to ? at - segment.to : 0
    if (distance <= bestDistance) { best = index; bestDistance = distance }
  }
  return best
}

function ScrubPreview({ bridge, date, segment, scrub, width, settled, categoryName }: {
  bridge: RendererBridge
  date: string
  segment: Segment | undefined
  scrub: Scrub
  width: number
  settled: boolean
  categoryName(id: string): string
}) {
  const session = segment?.session
  const thumb = useThumbnail(bridge, date, session?.hasScreenshot ? session.representativeItem : null, settled, 160)
  const tipWidth = Math.min(256, width)
  const left = Math.min(Math.max(scrub.x - tipWidth / 2, 0), Math.max(0, width - tipWidth))
  return (
    <div className="tl-scrub" role="tooltip" style={{ left, width: tipWidth }}>
      <div className="tl-scrub__head">
        <strong className="tl-scrub__clock tabular-nums">{clockOf(scrub.at)}</strong>
        {session && <span className="tl-muted tabular-nums">{fmtObserved(session.durationMinutes)}</span>}
      </div>
      {session && segment ? (
        <>
          <span className="tl-scrub__title">{session.title}</span>
          <span className="tl-scrub__meta tl-muted">
            <span className="tl-dot" style={{ background: segment.color }} aria-hidden="true" />
            <span className="tl-scrub__source">{session.domain ?? session.app}</span>
            <span aria-hidden="true">·</span>
            <span className="tl-scrub__cat">{categoryName(session.categoryId)}</span>
          </span>
          <span className="tl-muted tabular-nums">{fmtClock(session.start)}–{fmtClock(session.end)}</span>
          {session.hasScreenshot && (
            <span className="tl-scrub__shot">
              {thumb.image
                ? <img src={thumb.image.dataUrl} alt="" decoding="async" />
                : thumb.done ? <ImageOff className="size-4" aria-hidden="true" /> : <Skeleton className="tl-scrub__skeleton" />}
            </span>
          )}
        </>
      ) : <span className="tl-muted">No activity recorded</span>}
    </div>
  )
}

function Ribbon({ day, bridge, sessions, matched, active, zoom, onZoom, onPick, categoryName }: {
  day: DaySummary
  bridge: RendererBridge
  sessions: TimelineSession[]
  matched: Set<string> | null
  active: TimelineEntry | undefined
  zoom: 1 | 2 | 4
  onZoom(zoom: 1 | 2 | 4): void
  onPick(session: TimelineSession): void
  categoryName(id: string): string
}) {
  const span = day.toMs - day.fromMs
  const ticks = useMemo(() => dayTicks(day.fromMs, day.toMs), [day.fromMs, day.toMs])
  const colors = useMemo(() => new Map(day.categories.map(category => [category.id, colorOf(category.color)])), [day.categories])
  const segments = useMemo<Segment[]>(() => sessions.flatMap(session => {
    const from = Math.max(day.fromMs, ms(session.start))
    const to = Math.min(day.toMs, ms(session.end))
    if (to <= from) return []
    return [{
      session,
      from,
      to,
      left: ((from - day.fromMs) / span) * 100,
      width: ((to - from) / span) * 100,
      color: colors.get(session.categoryId) ?? colorOf(undefined),
      matched: !matched || session.items.some(item => matched.has(item.id)),
    }]
  }), [sessions, matched, colors, day.fromMs, day.toMs, span])
  const [scrub, setScrub] = useState<Scrub | null>(null)
  const [settled, setSettled] = useState(false)
  const dragging = useRef(false)
  const body = useRef<HTMLDivElement>(null)
  const bar = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const step = zoom === 1 ? 3 : 1
  const now = Date.now()
  const showNow = now > day.fromMs && now < day.toMs

  const activeFrom = active ? Math.max(day.fromMs, ms(active.start)) : 0
  const activeTo = active ? Math.min(day.toMs, ms(active.end)) : 0
  // Keep the selection in view when zoomed in.
  useEffect(() => {
    const node = scroller.current
    if (!node || zoom === 1 || !active) return
    const center = ((activeFrom + activeTo) / 2 - day.fromMs) / span * node.scrollWidth
    if (center < node.scrollLeft + 24 || center > node.scrollLeft + node.clientWidth - 24) node.scrollLeft = center - node.clientWidth / 2
  }, [zoom, active, activeFrom, activeTo, day.fromMs, span])

  // The preview's screenshot is read only once the playhead rests on one session.
  const scrubIndex = scrub?.index ?? -1
  useEffect(() => {
    setSettled(false)
    if (scrubIndex < 0) return
    const timer = window.setTimeout(() => setSettled(true), 140)
    return () => window.clearTimeout(timer)
  }, [scrubIndex])

  const point = (clientX: number): Scrub | null => {
    const strip = bar.current?.getBoundingClientRect()
    const frame = body.current?.getBoundingClientRect()
    if (!strip || !frame || strip.width <= 0) return null
    const fraction = Math.min(1, Math.max(0, (clientX - strip.left) / strip.width))
    const at = day.fromMs + fraction * span
    const x = Math.min(Math.max(clientX, Math.max(strip.left, frame.left)), Math.min(strip.right, frame.right)) - frame.left
    // Six pixels of slack: a thin segment is easy to land on.
    return { x, at, index: segmentAt(segments, at, (6 / strip.width) * span) }
  }
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    dragging.current = true
    event.currentTarget.setPointerCapture(event.pointerId)
    setScrub(point(event.clientX))
  }
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!dragging.current && event.pointerType !== 'mouse') return
    const next = point(event.clientX)
    setScrub(current => current && next && current.index === next.index && Math.abs(current.x - next.x) < 0.5 ? current : next)
  }
  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    if (!dragging.current) return
    dragging.current = false
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    const here = point(event.clientX)
    const segment = here ? segments[here.index] : undefined
    if (segment) onPick(segment.session)
    if (event.pointerType !== 'mouse') setScrub(null)
  }
  const onPointerLeave = () => { if (!dragging.current) setScrub(null) }
  const onPointerCancel = () => { dragging.current = false; setScrub(null) }

  const scrubbed = scrub ? segments[scrub.index] : undefined
  const playhead = scrub ? ((scrub.at - day.fromMs) / span) * 100 : 0

  return (
    <Card className="tl-ribbon" role="group" aria-label={`Timeline for ${day.date}, 00:00 to 24:00, ${fmtShort(day.totals.activeMinutes)} observed`}>
      <div className="tl-ribbon__head">
        <span className="tl-ribbon__title">00:00–24:00</span>
        <span className="tl-muted tabular-nums">{fmtShort(day.totals.activeMinutes)}<span className="tl-wide"> observed</span></span>
        <span className="tl-muted tl-wide tl-ribbon__hint">Drag to scrub</span>
        <ToggleGroup type="single" variant="outline" size="sm" value={String(zoom)} aria-label="Timeline zoom" className="tl-ribbon__zoom"
          onValueChange={value => { if (value === '1' || value === '2' || value === '4') onZoom(Number(value) as 1 | 2 | 4) }}>
          {([1, 2, 4] as const).map(value => <ToggleGroupItem key={value} value={String(value)} aria-label={`Zoom ${value}×`}>{value}×</ToggleGroupItem>)}
        </ToggleGroup>
      </div>
      <div className="tl-ribbon__body" ref={body}>
        <div className="day-axis__scroll tl-ribbon__scroll" ref={scroller}>
          <div className="day-axis__inner" style={{ '--day-zoom': zoom, '--day-hours': ticks.length - 1 } as CSSProperties}>
            <div className={`tl-ribbon__bar${scrub ? ' is-scrubbing' : ''}`} ref={bar} aria-label="Scrub through the day"
              onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerLeave={onPointerLeave} onPointerCancel={onPointerCancel}>
              {segments.map((segment, index) => (
                <span key={segment.session.id} data-seg={index} className={`tl-seg${segment.matched ? '' : ' is-dim'}${index === scrub?.index ? ' is-hot' : ''}`}
                  style={{ left: `${segment.left}%`, width: `${segment.width}%`, background: segment.color }} />
              ))}
              {active && activeTo > activeFrom && (
                <span className="tl-ribbon__active" aria-hidden="true"
                  style={{ left: `${((activeFrom - day.fromMs) / span) * 100}%`, width: `${((activeTo - activeFrom) / span) * 100}%` }} />
              )}
              {showNow && <span className="tl-ribbon__now" style={{ left: `${((now - day.fromMs) / span) * 100}%` }} aria-hidden="true" />}
              {scrub && <span className="tl-ribbon__playhead" style={{ left: `${playhead}%` }} aria-hidden="true" />}
            </div>
            <div className="tl-ribbon__ticks" aria-hidden="true">
              {ticks.map((tick, index) => (index % step === 0 || index === ticks.length - 1) && (
                <span key={`${tick.at}-${tick.label}`} className={[index === 0 ? 'is-start' : index === ticks.length - 1 ? 'is-end' : '', index % 6 === 0 || index === ticks.length - 1 ? '' : 'is-minor'].join(' ').trim() || undefined}
                  style={{ left: `${((tick.at - day.fromMs) / span) * 100}%` }}>{tick.label}</span>
              ))}
            </div>
          </div>
        </div>
        {scrub && (
          <ScrubPreview bridge={bridge} date={day.date} segment={scrubbed} scrub={scrub} width={body.current?.clientWidth ?? 256}
            settled={settled} categoryName={categoryName} />
        )}
      </div>
    </Card>
  )
}

/* ---------- the feed ---------- */

function FeedRow({ entry, active, color, categoryName, onSelect }: {
  entry: TimelineEntry
  active: boolean
  color: string
  categoryName: string
  onSelect(entry: TimelineEntry): void
}) {
  const item = lead(entry)
  const count = entryItems(entry).length
  const source = (isSession(entry) ? entry.domain ?? entry.app : itemDomain(item) ?? itemApp(item)) || 'Unknown app'
  return (
    <li id={`tl-entry-${entry.id}`} role="option" aria-selected={active} className={`tl-row${active ? ' is-active' : ''}`} onClick={() => onSelect(entry)}>
      <span className="tl-row__bar" style={{ background: color }} aria-hidden="true" />
      <span className="tl-row__time tabular-nums">
        <time dateTime={entry.start}>{fmtClock(entry.start)}</time>
        <span>{entryDuration(entry)}</span>
      </span>
      <span className="tl-row__main">
        <span className="tl-row__title" title={entry.title}>{entry.title}</span>
        <span className="tl-row__meta">
          <span className="tl-row__source">{source}</span>
          <span aria-hidden="true">·</span>
          <span className="tl-row__cat">{categoryName}</span>
          {count > 1 && <><span aria-hidden="true">·</span><span className="tabular-nums">{count} blocks</span></>}
          {entry.hasScreenshot && <Camera className="tl-row__cam size-3.5" aria-label="has screenshot" />}
        </span>
      </span>
    </li>
  )
}

/** Turns true once the element has come within 240 px of the viewport; a card that never scrolls near never reads its screenshot. */
function useNearViewport<T extends Element>(): [(node: T | null) => void, boolean] {
  const [near, setNear] = useState(false)
  const observer = useRef<IntersectionObserver | null>(null)
  const ref = useCallback((node: T | null) => {
    observer.current?.disconnect()
    observer.current = null
    if (!node || near) return
    if (typeof IntersectionObserver === 'undefined') { setNear(true); return }
    observer.current = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) { setNear(true); observer.current?.disconnect() }
    }, { rootMargin: '240px 0px' })
    observer.current.observe(node)
  }, [near])
  useEffect(() => () => observer.current?.disconnect(), [])
  return [ref, near]
}

function StoryThumb({ bridge, date, card }: { bridge: RendererBridge; date: string; card: StoryCard }) {
  const [ref, near] = useNearViewport<HTMLSpanElement>()
  const thumb = useThumbnail(bridge, date, card.screenshotBlock, near, 60)
  const [loaded, setLoaded] = useState<string | null>(null)
  if (!card.screenshotBlock) {
    return <span className="tl-story__thumb is-none" aria-label="No screenshot"><ImageOff className="size-4" aria-hidden="true" /></span>
  }
  const src = thumb.image?.dataUrl ?? null
  return (
    <span ref={ref} className={`tl-story__thumb${src && loaded === src ? ' is-loaded' : ''}`}>
      {src
        ? <img src={src} alt={`Screenshot at ${fmtClock(card.screenshotBlock.start)}`} loading="lazy" decoding="async" onLoad={() => setLoaded(src)} />
        : thumb.done ? <ImageOff className="size-4" aria-label="Screenshot unavailable" /> : null}
    </span>
  )
}

function StoryRow({ card, bridge, date, active, color, categoryName, onSelect }: {
  card: StoryCard
  bridge: RendererBridge
  date: string
  active: boolean
  color: string
  categoryName: string
  onSelect(entry: TimelineEntry): void
}) {
  const more = card.sourceCount - Math.min(3, card.sources.length)
  return (
    <li id={`tl-entry-${card.id}`} role="option" aria-selected={active} className={`tl-story is-${card.weight}${active ? ' is-active' : ''}`} onClick={() => onSelect(card)}>
      <span className="tl-story__rail" style={{ background: color }} aria-hidden="true" />
      <span className="tl-story__main">
        <span className="tl-story__top tabular-nums">
          <time dateTime={card.start}>{fmtClock(card.start)}–{fmtClock(card.end)}</time>
          <span className="tl-story__duration">{fmtObserved(card.durationMinutes)}</span>
        </span>
        <span className="tl-story__title" title={card.title}>{card.title}</span>
        <span className="tl-story__chips">
          {card.sources.slice(0, 3).map(source => <span key={source.label} className="tl-chip" title={`${source.label} · ${fmtObserved(source.minutes)}`}>{source.label}</span>)}
          {more > 0 && <span className="tl-chip is-more tl-chip--wide tabular-nums">+{more}</span>}
          {card.sourceCount > 1 && <span className="tl-chip is-more tl-chip--narrow tabular-nums">+{card.sourceCount - 1}</span>}
        </span>
        <span className="tl-story__meta">
          <span>{categoryName}</span>
          {card.items.length > 1 && <><span aria-hidden="true">·</span><span className="tabular-nums">{card.items.length} blocks</span></>}
          {card.unclassifiedCount > 0 && card.categoryId !== UNCLASSIFIED && <><span aria-hidden="true">·</span><span className="tabular-nums">{card.unclassifiedCount} unclassified</span></>}
        </span>
      </span>
      <StoryThumb bridge={bridge} date={date} card={card} />
    </li>
  )
}

/* ---------- the view ---------- */

const ruleKey = (type: string, value: string, categoryId: string) => `${type}:${value}:${categoryId}`

export function TimelineView({ day, bridge, system, categories, zoom, onZoom, mode, onMode, onChanged }: {
  day: DaySummary
  bridge: RendererBridge
  system?: Pick<SystemBridge, 'rulesList' | 'rulesSave'>
  categories: CategorySpec[]
  zoom: TimelineZoom
  onZoom(zoom: TimelineZoom): void
  mode: TimelineMode
  onMode(mode: TimelineMode): void
  onChanged(): void
}) {
  const narrow = useMedia('(max-width: 959px)')
  const reducedMotion = useMedia('(prefers-reduced-motion: reduce)')
  const [query, setQuery] = useState('')
  const search = useDeferredValue(query)
  const [category, setCategory] = useState<CategoryFilter>('all')
  const [grouping, setGrouping] = useState<Grouping>(savedGrouping)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [limit, setLimit] = useState(PAGE)
  const [overrides, setOverrides] = useState<ReadonlyMap<string, string>>(() => new Map())
  const [status, setStatus] = useState<InspectorStatus | null>(null)
  const [rules, setRules] = useState<ReadonlySet<string>>(() => new Set())
  const [sheetOpen, setSheetOpen] = useState(false)
  const feed = useRef<HTMLUListElement>(null)
  const scrollToActive = useRef<'nearest' | 'center' | null>(null)

  useEffect(() => {
    setSelectedId(null)
    setLimit(PAGE)
    setOverrides(new Map())
    setStatus(null)
  }, [day.date])
  useEffect(() => { setLimit(PAGE) }, [mode, search, category, grouping])
  useEffect(() => {
    if (status?.kind !== 'saved') return
    const timer = window.setTimeout(() => setStatus(null), 3200)
    return () => window.clearTimeout(timer)
  }, [status])
  // Drop optimistic categories once the day read agrees with them.
  useEffect(() => {
    if (!overrides.size) return
    const byId = new Map(day.timeline.map(item => [item.id, item]))
    const left = new Map([...overrides].filter(([id, value]) => { const item = byId.get(id); return item && !(item.categoryLocked && item.categoryId === value) }))
    if (left.size !== overrides.size) setOverrides(left)
  }, [day.timeline]) // overrides are read, not watched: only a new day read can satisfy them

  const items = useMemo(() => overrides.size
    ? day.timeline.map(item => overrides.has(item.id) ? { ...item, categoryId: overrides.get(item.id)!, categoryLocked: true } : item)
    : day.timeline, [day.timeline, overrides])
  const known = useMemo(() => new Map<string, DayCategory | CategorySpec>([...day.categories, ...categories].map(value => [value.id, value])), [day.categories, categories])
  const categoryName = useCallback((id: string) => id === UNCLASSIFIED ? 'Unclassified' : known.get(id)?.name ?? id, [known])
  const colorFor = useCallback((id: string) => colorOf(known.get(id)?.color), [known])
  const review = mode === 'review'
  const pickable = useMemo<PickableCategory[]>(() => categories.length ? categories : day.categories.filter(value => value.id !== UNCLASSIFIED), [categories, day.categories])

  const filtering = search.trim() !== '' || category !== 'all' || review
  const filtered = useMemo(() => filterTimelineItems(items, { query: search, categoryId: category, reviewOnly: review }), [items, search, category, review])
  const entries = useMemo<TimelineEntry[]>(() => grouping === 'story' ? groupIntoStoryCards(filtered) : grouping === 'sessions' ? groupIntoSessions(filtered) : filtered, [filtered, grouping])
  const buckets = useMemo(() => groupByHour(day, entries), [day, entries])
  const flat = useMemo(() => buckets.flatMap(bucket => bucket.entries), [buckets])
  const allSessions = useMemo(() => groupIntoSessions(items), [items])
  const matched = useMemo(() => filtering ? new Set(filtered.map(item => item.id)) : null, [filtering, filtered])
  const counts = useMemo(() => reviewCounts(items), [items])

  const found = useMemo(() => selectedId ? flat.findIndex(entry => entryItems(entry).some(item => item.id === selectedId)) : -1, [flat, selectedId])
  const index = found >= 0 ? found : flat.length ? 0 : -1
  const active = index >= 0 ? flat[index] : undefined
  const inspected = active ? entryItems(active).find(item => item.id === selectedId) ?? lead(active) : undefined
  const shown = Math.max(limit, index + 1)

  useLayoutEffect(() => {
    const how = scrollToActive.current
    if (!how || !active) return
    scrollToActive.current = null
    document.getElementById(`tl-entry-${active.id}`)?.scrollIntoView({ block: how, behavior: how === 'center' && !reducedMotion ? 'smooth' : 'auto' })
  }, [active, reducedMotion])

  const select = (entry: TimelineEntry, open: boolean) => {
    setSelectedId(lead(entry).id)
    setStatus(current => current?.kind === 'saving' ? current : null)
    if (open && narrow) setSheetOpen(true)
  }

  /** Saves one category for many blocks: optimistic first, a few corrections at a time, rolled back where a save failed. */
  const save = async (targets: TimelineItem[], categoryId: string, savingText: string, savedText: string, after?: TimelineEntry | null) => {
    setOverrides(current => { const copy = new Map(current); for (const item of targets) copy.set(item.id, categoryId); return copy })
    if (after !== undefined) setSelectedId(after ? lead(after).id : null)
    setStatus({ kind: 'saving', text: savingText })
    const failed: TimelineItem[] = []
    let error: unknown = null
    for (let at = 0; at < targets.length; at += BULK_PARALLEL) {
      const batch = targets.slice(at, at + BULK_PARALLEL)
      const results = await Promise.allSettled(batch.map(item => bridge.correctReview({ date: day.date, cardId: item.id, categoryId })))
      results.forEach((result, offset) => { if (result.status === 'rejected') { failed.push(batch[offset]!); error ??= result.reason } })
      if (at + BULK_PARALLEL < targets.length) setStatus({ kind: 'saving', text: `Updating ${at + BULK_PARALLEL} of ${targets.length} blocks…` })
    }
    if (failed.length) {
      setOverrides(current => { const copy = new Map(current); for (const item of failed) copy.delete(item.id); return copy })
      const reason = error instanceof Error ? error.message : 'The category could not be saved'
      setStatus({ kind: 'error', text: failed.length === targets.length ? reason : `${targets.length - failed.length} of ${targets.length} saved. ${reason}` })
    } else {
      setStatus({ kind: 'saved', text: savedText })
    }
    onChanged()
  }

  const recategorize = (entry: TimelineEntry, categoryId: string) => {
    const targets = entryItems(entry)
    const at = flat.indexOf(entry)
    const next = review ? flat[at + 1] ?? flat[at - 1] ?? null : undefined
    return save(targets, categoryId, targets.length > 1 ? `Saving ${targets.length} blocks…` : 'Saving…', `Saved as ${categoryName(categoryId)}`, next)
  }

  const match = useMemo(() => inspected ? findMatchingDayBlocks(items, inspected) : null, [items, inspected])
  const activeCategory = active?.categoryId ?? UNCLASSIFIED
  const bulk = useMemo<BulkAction | null>(() => {
    if (!match || !match.blocks.length || activeCategory === UNCLASSIFIED) return null
    return {
      label: match.label,
      total: match.blocks.length,
      pending: match.blocks.filter(item => !(item.categoryLocked && item.categoryId === activeCategory)).length,
      categoryName: categoryName(activeCategory),
      canRule: !!system,
      ruleSaved: rules.has(ruleKey(match.matchType, match.matchValue, activeCategory)),
    }
  }, [match, activeCategory, categoryName, system, rules])

  const applyToAll = () => {
    if (!match || activeCategory === UNCLASSIFIED) return
    const targets = match.blocks.filter(item => !(item.categoryLocked && item.categoryId === activeCategory))
    if (!targets.length) return
    const noun = targets.length === 1 ? 'block' : 'blocks'
    void save(targets, activeCategory, `Updating ${targets.length} ${noun}…`, `Updated ${targets.length} ${noun} as ${categoryName(activeCategory)}`)
  }

  const saveRule = async () => {
    if (!system || !match || activeCategory === UNCLASSIFIED) return
    const categoryId = activeCategory
    const field = match.matchType === 'domain' ? 'match_domain' : 'match_app'
    const value = match.matchType === 'domain' ? match.matchValue : match.label
    setStatus({ kind: 'saving', text: 'Saving rule…' })
    try {
      const current = await system.rulesList()
      const same = (rule: TaggingRule) => rule.source !== 'builtin' && !rule.match_title && (field === 'match_domain'
        ? !rule.match_app && (rule.match_domain ?? '').toLowerCase() === value
        : !rule.match_domain && (rule.match_app ?? '').toLowerCase() === value.toLowerCase())
      const existing = current.find(same)
      if (existing && existing.category.length === 1 && existing.category[0] === categoryId) {
        setStatus({ kind: 'saved', text: `Rule already saved for ${match.label}` })
      } else {
        if (!existing && current.length >= 1000) throw new Error('The rule limit has been reached. Remove a custom rule in Settings first.')
        const rule: TaggingRule = { priority: 100, [field]: value, category: [categoryId], source: 'user' }
        await system.rulesSave(existing ? current.map(old => old === existing ? { ...existing, category: [categoryId] } : old) : [...current, rule])
        setStatus({ kind: 'saved', text: `Rule saved for ${match.label}` })
      }
      setRules(saved => new Set(saved).add(ruleKey(match.matchType, match.matchValue, categoryId)))
    } catch (reason) {
      setStatus({ kind: 'error', text: reason instanceof Error ? reason.message : 'The rule could not be saved' })
    }
  }

  const onFeedKey = (event: KeyboardEvent<HTMLUListElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey || !flat.length) return
    const move = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: flat.length - 1 }[event.key]
    if (move !== undefined) {
      event.preventDefault()
      const target = flat[Math.min(flat.length - 1, Math.max(0, move))]
      if (target) { scrollToActive.current = 'nearest'; select(target, false) }
      return
    }
    if (event.key === 'Enter' && narrow && active) { event.preventDefault(); setSheetOpen(true); return }
    if (!active || status?.kind === 'saving') return
    if (/^[1-9]$/.test(event.key)) {
      const pick = pickable[Number(event.key) - 1]
      if (pick) { event.preventDefault(); void recategorize(active, pick.id) }
    } else if ((event.key === 'a' || event.key === 'A') && active.categoryId !== UNCLASSIFIED) {
      event.preventDefault()
      void recategorize(active, active.categoryId)
    }
  }

  const pickFromRibbon = (session: TimelineSession) => {
    const item = session.representativeItem
    if (matched && !matched.has(item.id)) {
      setQuery('')
      setCategory('all')
      if (review && !needsReview(item)) onMode('full')
    }
    scrollToActive.current = 'center'
    setSelectedId(item.id)
    setStatus(null)
    if (narrow) setSheetOpen(true)
  }

  const clearFilters = () => { setQuery(''); setCategory('all') }
  const ribbonZoom = zoom === 24 ? 4 : zoom
  const pills = day.categories.filter(value => value.minutes > 0 && value.id !== UNCLASSIFIED)
  const [one, many] = NOUN[grouping]
  const onRowSelect = (value: TimelineEntry) => { select(value, true); feed.current?.focus({ preventScroll: true }) }

  let remaining = shown
  const rendered = buckets.map(bucket => {
    if (remaining <= 0) return null
    const visible = bucket.entries.slice(0, remaining)
    remaining -= visible.length
    return (
      <li key={bucket.at} className="tl-hour" role="presentation">
        <div className="tl-hour__axis" role="presentation">
          <h3 className="tabular-nums" aria-label={bucket.label}>{bucket.tick}</h3>
          <span className="tl-hour__total tabular-nums">{fmtObserved(bucket.totalMinutes)}</span>
        </div>
        <ul className="tl-hour__rows" role="group" aria-label={`${bucket.label}, ${bucket.entries.length} ${bucket.entries.length === 1 ? one : many}`}>
          {visible.map(entry => isStoryCard(entry)
            ? <StoryRow key={entry.id} card={entry} bridge={bridge} date={day.date} active={entry === active} color={colorFor(entry.categoryId)}
                categoryName={categoryName(entry.categoryId)} onSelect={onRowSelect} />
            : <FeedRow key={entry.id} entry={entry} active={entry === active} color={colorFor(entry.categoryId)}
                categoryName={categoryName(entry.categoryId)} onSelect={onRowSelect} />)}
        </ul>
      </li>
    )
  })

  const inspector = active && inspected ? (
    <TimelineInspector key={day.date} day={day} bridge={bridge} entry={active} item={inspected} categories={pickable} mode={mode} status={status}
      bulk={bulk}
      onCategory={categoryId => void recategorize(active, categoryId)}
      onAccept={() => void recategorize(active, active.categoryId)}
      onApplyAll={applyToAll}
      onSaveRule={() => void saveRule()}
      onInspect={id => setSelectedId(id)} />
  ) : null

  let empty = null
  if (!flat.length) {
    empty = !day.timeline.length
      ? <Empty className="tl-empty"><EmptyHeader><EmptyTitle>No activity recorded on this day</EmptyTitle><EmptyDescription>Blocks appear here as the tracker records windows.</EmptyDescription></EmptyHeader></Empty>
      : review && !search && category === 'all'
        ? <Empty className="tl-empty"><EmptyHeader><EmptyTitle>Every block is reviewed</EmptyTitle></EmptyHeader><Button variant="outline" size="sm" onClick={() => onMode('full')}>Show all activity</Button></Empty>
        : <Empty className="tl-empty"><EmptyHeader><EmptyTitle>Nothing matches{search ? ` “${search}”` : ' this filter'}</EmptyTitle></EmptyHeader><Button variant="outline" size="sm" onClick={clearFilters}>Clear filters</Button></Empty>
  }

  return (
    <div className={`tl is-${mode}`}>
      <Ribbon day={day} bridge={bridge} sessions={allSessions} matched={matched} active={active} zoom={ribbonZoom} onZoom={onZoom} onPick={pickFromRibbon} categoryName={categoryName} />

      <TimelineCheckinsStrip day={day.date} />
      <div className="tl-toolbar">
        <div className="tl-search">
          <Search className="tl-search__icon size-4" aria-hidden="true" />
          <Input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="Search apps, titles, domains…" aria-label="Search activity" />
          {query && <Button variant="ghost" size="icon-sm" className="tl-search__clear" aria-label="Clear search" onClick={() => setQuery('')}><X className="size-4" /></Button>}
        </div>
        <ToggleGroup type="single" variant="outline" size="sm" spacing={1} value={category} aria-label="Filter by category" className="tl-pills"
          onValueChange={value => { if (value) setCategory(value) }}>
          <ToggleGroupItem value="all">All</ToggleGroupItem>
          <ToggleGroupItem value={UNCLASSIFIED}>
            <span className="tl-dot" style={{ background: colorFor(UNCLASSIFIED) }} aria-hidden="true" />
            Unclassified <span className="tl-pill__n tabular-nums">({counts.unclassified})</span>
          </ToggleGroupItem>
          {pills.map(value => (
            <ToggleGroupItem key={value.id} value={value.id}>
              <span className="tl-dot" style={{ background: colorOf(value.color) }} aria-hidden="true" />
              {value.name}
              <span className="tl-pill__n tabular-nums">{fmtShort(value.minutes)}</span>
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>

      <div className="tl-body">
        <section className="tl-feed" aria-label={review ? 'Blocks to review' : 'Activity'}>
          <div className="tl-feed__head">
            <p className="tl-feed__count tl-muted tabular-nums" aria-live="polite">
              {flat.length} {flat.length === 1 ? one : many}
              {(filtering || grouping !== 'raw') && <span className="tl-wide"> · {filtering ? `${filtered.length} of ${items.length}` : items.length} blocks</span>}
            </p>
            <ToggleGroup type="single" variant="outline" size="sm" value={grouping} aria-label="Grouping" className="tl-grouping"
              onValueChange={value => {
                if (value !== 'story' && value !== 'sessions' && value !== 'raw') return
                setGrouping(value)
                try { window.localStorage.setItem(GROUPING_KEY, value) } catch { /* this tab only */ }
              }}>
              <ToggleGroupItem value="story">Story</ToggleGroupItem>
              <ToggleGroupItem value="sessions">Sessions</ToggleGroupItem>
              <ToggleGroupItem value="raw">Raw</ToggleGroupItem>
            </ToggleGroup>
          </div>
          {empty ?? (
            <ul ref={feed} className={`tl-feed__list is-${grouping}`} role="listbox" tabIndex={0} aria-label={review ? 'Blocks to review' : 'Activity, newest first'}
              aria-activedescendant={active ? `tl-entry-${active.id}` : undefined} onKeyDown={onFeedKey}>
              {rendered}
            </ul>
          )}
          {flat.length > shown && (
            <Button variant="outline" className="tl-more" onClick={() => setLimit(shown + PAGE)}>
              Show {Math.min(PAGE, flat.length - shown)} more <span className="tl-muted tabular-nums">· {flat.length - shown} left</span>
            </Button>
          )}
        </section>

        {!narrow && (
          <aside className="tl-inspector" aria-label="Activity inspector">
            {inspector ?? <p className="tl-muted tl-inspector__none">Select a card to see its screenshot and details.</p>}
          </aside>
        )}
      </div>

      {narrow && (
        <Sheet open={sheetOpen && !!inspector} onOpenChange={setSheetOpen}>
          <SheetContent side="bottom" className="tl-sheet" aria-describedby={undefined}>
            <SheetTitle className="sr-only">Activity inspector</SheetTitle>
            {inspector}
          </SheetContent>
        </Sheet>
      )}
    </div>
  )
}
