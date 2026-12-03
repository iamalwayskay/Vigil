/**
 * Timeline model: sessions, filters and civil-hour buckets for the Timeline
 * space. Pure functions only (no React, no bridge), so a real 1,800-block day
 * is grouped, searched and bucketed in a few milliseconds and the rules are
 * unit-tested in `test/renderer-timeline.test.mjs`.
 */
import type { TimelineItem } from './types.ts'
import { dayTicks, fmtShort } from './format.ts'

export const UNCLASSIFIED = 'unclassified'
export const SESSION_GAP_MS = 120_000

export interface TimelineSession {
  /** The first block's id: stable while the session keeps its first block. */
  id: string
  start: string
  end: string
  /** Observed minutes: the union of the blocks' intervals, never the span and never double-counted. */
  durationMinutes: number
  app: string
  domain: string | null
  title: string
  categoryId: string
  /** True only when every block's category was picked by hand. */
  categoryLocked: boolean
  /** Chronological (oldest first). */
  items: TimelineItem[]
  hasScreenshot: boolean
  /** The longest block, preferring one with a screenshot: its evidence speaks for the session. */
  representativeItem: TimelineItem
}

export type TimelineEntry = TimelineItem | TimelineSession
export type CategoryFilter = 'all' | typeof UNCLASSIFIED | (string & {})

export interface TimelineFilter {
  query?: string
  categoryId?: CategoryFilter
  reviewOnly?: boolean
}

export interface HourBucket<T> {
  /** Start of the civil hour (ms). */
  at: number
  /** `15:00–16:00` (DST-repeated hours carry their UTC offset). */
  label: string
  /** The axis label: the hour's start, `15:00`. */
  tick: string
  totalMinutes: number
  /** Newest first. */
  entries: T[]
}

const ms = (iso: string) => new Date(iso).getTime()

export function itemApp(item: TimelineItem): string {
  return item.windows[0]?.app ?? ''
}

export function itemDomain(item: TimelineItem): string | null {
  for (const window of item.windows) if (window.domain) return window.domain
  return null
}

export function isSession(entry: TimelineEntry): entry is TimelineSession {
  return 'items' in entry && Array.isArray((entry as TimelineSession).items)
}

/** Items of an entry: the session's blocks, or the one raw block. */
export function entryItems(entry: TimelineEntry): TimelineItem[] {
  return isSession(entry) ? entry.items : [entry]
}

/** Needs a human look: never confirmed by hand, or still unclassified. */
export function needsReview(item: TimelineItem): boolean {
  return !item.categoryLocked || item.categoryId === UNCLASSIFIED
}

/** Union of [start, end) intervals in ms; input sorted by start. */
function coveredMs(items: TimelineItem[]): number {
  let total = 0
  let from = -Infinity
  let to = -Infinity
  for (const item of items) {
    const start = ms(item.start)
    const end = Math.max(start, ms(item.end))
    if (start > to) {
      if (to > from) total += to - from
      from = start
      to = end
    } else if (end > to) {
      to = end
    }
  }
  if (to > from) total += to - from
  return total
}

function itemMinutes(item: TimelineItem): number {
  return Math.max(0, ms(item.end) - ms(item.start)) / 60_000
}

function representative(items: TimelineItem[]): TimelineItem {
  let best = items[0]!
  let bestScore = -1
  for (const item of items) {
    const score = itemMinutes(item) + (item.hasScreenshot ? 1e6 : 0)
    if (score > bestScore) { best = item; bestScore = score }
  }
  return best
}

function toSession(items: TimelineItem[]): TimelineSession {
  const first = items[0]!
  let end = first.end
  let endMs = ms(end)
  let domain: string | null = null
  let locked = true
  let shot = false
  for (const item of items) {
    const value = ms(item.end)
    if (value > endMs) { endMs = value; end = item.end }
    domain ??= itemDomain(item)
    locked &&= item.categoryLocked
    shot ||= item.hasScreenshot
  }
  const best = representative(items)
  return {
    id: first.id,
    start: first.start,
    end,
    durationMinutes: coveredMs(items) / 60_000,
    app: itemApp(first),
    domain,
    title: best.title,
    categoryId: first.categoryId,
    categoryLocked: locked,
    items,
    hasScreenshot: shot,
    representativeItem: best,
  }
}

/**
 * Merges chronologically adjacent blocks with the same app and category (and
 * the same browser domain when both blocks have one) that are at most
 * `maxGapMs` apart into one session. Input order does not matter; the result
 * is chronological. Linear after the sort.
 */
export function groupIntoSessions(items: TimelineItem[], maxGapMs = SESSION_GAP_MS): TimelineSession[] {
  const sorted = [...items].sort((left, right) => ms(left.start) - ms(right.start) || left.id.localeCompare(right.id))
  const sessions: TimelineSession[] = []
  let current: TimelineItem[] = []
  let currentEnd = -Infinity
  let currentApp = ''
  let currentCategory = ''
  let currentDomain: string | null = null
  for (const item of sorted) {
    const start = ms(item.start)
    const app = itemApp(item)
    const domain = itemDomain(item)
    const joins = current.length > 0
      && app === currentApp
      && item.categoryId === currentCategory
      && (!domain || !currentDomain || domain === currentDomain)
      && start - currentEnd <= maxGapMs
    if (!joins) {
      if (current.length) sessions.push(toSession(current))
      current = []
      currentEnd = -Infinity
      currentApp = app
      currentCategory = item.categoryId
      currentDomain = null
    }
    current.push(item)
    currentEnd = Math.max(currentEnd, ms(item.end))
    currentDomain ??= domain
  }
  if (current.length) sessions.push(toSession(current))
  return sessions
}

/** Lower-cased search haystack of one block: title, summary, app, window titles and domains. */
function haystack(item: TimelineItem): string {
  let text = `${item.title}\n${item.summary ?? ''}`
  for (const window of item.windows) text += `\n${window.app}\n${window.title}\n${window.domain ?? ''}`
  return text.toLowerCase()
}

/**
 * Case-insensitive search over titles, apps, window titles and domains (every
 * word must match), a category filter (`all`, one id, or `unclassified`) and
 * the review-only filter.
 */
export function filterTimelineItems(items: TimelineItem[], filter: TimelineFilter = {}): TimelineItem[] {
  const words = (filter.query ?? '').toLowerCase().split(/\s+/).filter(Boolean)
  const category = filter.categoryId ?? 'all'
  return items.filter(item => {
    if (filter.reviewOnly && !needsReview(item)) return false
    if (category !== 'all' && item.categoryId !== category) return false
    if (!words.length) return true
    const text = haystack(item)
    return words.every(word => text.includes(word))
  })
}

function entryMinutes(entry: TimelineEntry): number {
  return isSession(entry) ? entry.durationMinutes : itemMinutes(entry)
}

export type HourOrder = 'newest' | 'oldest'

/**
 * Buckets story cards, sessions or raw blocks by the civil hour they start in.
 * `newest` (the default) puts the newest hour and the newest entry first;
 * `oldest` reads the day top-down from the morning. Entries starting outside
 * the day are dropped; hours with nothing in them get no bucket. Each entry
 * lands in exactly one bucket, so the buckets' totals add up to the entries'
 * observed time. Labels come from the day's own ticks, so DST days work.
 */
export function groupByHour<T extends TimelineEntry>(day: { fromMs: number; toMs: number }, entries: T[], order: HourOrder = 'newest'): HourBucket<T>[] {
  const ticks = dayTicks(day.fromMs, day.toMs)
  const buckets = new Map<number, HourBucket<T>>()
  for (const entry of entries) {
    const start = ms(entry.start)
    if (!(start >= day.fromMs && start < day.toMs)) continue
    const index = Math.floor((start - day.fromMs) / 3_600_000)
    const at = day.fromMs + index * 3_600_000
    let bucket = buckets.get(at)
    if (!bucket) {
      const tick = ticks[index]?.label ?? ''
      bucket = { at, label: `${tick}–${ticks[index + 1]?.label ?? '24:00'}`, tick, totalMinutes: 0, entries: [] }
      buckets.set(at, bucket)
    }
    bucket.entries.push(entry)
    bucket.totalMinutes += entryMinutes(entry)
  }
  const sign = order === 'newest' ? -1 : 1
  const result = [...buckets.values()].sort((left, right) => sign * (left.at - right.at))
  for (const bucket of result) bucket.entries.sort((left, right) => sign * (ms(left.start) - ms(right.start)) || left.id.localeCompare(right.id))
  return result
}

/* ---------- Story cards ---------- */

/** A Dayflow-style story card: a stretch of one kind of work, with its brief detours folded in. */
export interface StoryCard extends TimelineSession {
  kind: 'story'
  /** Every block in the card, chronological. */
  blockIds: string[]
  /** Apps or sites by observed minutes, dominant first (at most four). */
  sources: { label: string; minutes: number }[]
  /** Distinct apps and sites in the card. */
  sourceCount: number
  /** `Code + github.com · 2 apps`. */
  sourceSummary: string
  /** The block whose screenshot stands for the card, or null when no block has one. */
  screenshotBlock: TimelineItem | null
  representativeScreenshotId: string | null
  unclassifiedCount: number
  /** Visual weight: under 10 minutes, 10–45 minutes, 45 minutes and longer. */
  weight: 'short' | 'medium' | 'long'
}

export interface StoryOptions {
  /** A stretch shorter than this, between two longer stretches of the same work, is a detour (default 3 minutes). */
  detourMs?: number
  /** Idle time longer than this always ends a card (default 10 minutes). */
  idleGapMs?: number
  /** Short stretches are folded into their neighbours until the day fits this many cards, idle gaps allowing (default 24). */
  maxCards?: number
}

export const STORY_DETOUR_MS = 3 * 60_000
export const STORY_IDLE_GAP_MS = 10 * 60_000
export const STORY_MAX_CARDS = 24

export function isStoryCard(entry: TimelineEntry): entry is StoryCard {
  return isSession(entry) && (entry as StoryCard).kind === 'story'
}

interface Run {
  items: TimelineItem[]
  startMs: number
  endMs: number
  /** Observed time, overlaps between neighbouring runs taken out. */
  activeMs: number
  categoryMs: Map<string, number>
  category: string
}

function dominant(weights: Map<string, number>): string {
  let best = ''
  let bestValue = -1
  for (const [key, value] of weights) if (value > bestValue) { best = key; bestValue = value }
  return best
}

function absorb(into: Run, from: Run): Run {
  for (const item of from.items) into.items.push(item)
  const overlap = Math.max(0, Math.min(into.endMs, from.endMs) - from.startMs)
  into.activeMs += Math.max(0, from.activeMs - overlap)
  into.endMs = Math.max(into.endMs, from.endMs)
  for (const [key, value] of from.categoryMs) into.categoryMs.set(key, (into.categoryMs.get(key) ?? 0) + value)
  into.category = dominant(into.categoryMs)
  return into
}

function toStoryCard(run: Run): StoryCard {
  const items = run.items
  const session = toSession(items)
  const sourceMs = new Map<string, number>()
  const appMs = new Map<string, number>()
  const domainMs = new Map<string, number>()
  let unclassified = 0
  let locked = true
  for (const item of items) {
    const length = Math.max(0, ms(item.end) - ms(item.start))
    const app = itemApp(item)
    const domain = itemDomain(item)
    const label = domain ?? app
    if (label) sourceMs.set(label, (sourceMs.get(label) ?? 0) + length)
    if (app) appMs.set(app, (appMs.get(app) ?? 0) + length)
    if (domain) domainMs.set(domain, (domainMs.get(domain) ?? 0) + length)
    if (item.categoryId === UNCLASSIFIED) unclassified++
    locked &&= item.categoryLocked
  }
  const sources = [...sourceMs].sort((left, right) => right[1] - left[1]).map(([label, value]) => ({ label, minutes: value / 60_000 }))
  const lead = sources[0]?.label ?? ''
  // The longest block of the dominant app or site names the card. The screenshot comes from the
  // longest captured block of that app or site, else the longest captured block of any.
  let named: TimelineItem | null = null
  let shot: TimelineItem | null = null
  let shotScore = -1
  for (const item of items) {
    const minutes = itemMinutes(item)
    const isLead = (itemDomain(item) ?? itemApp(item)) === lead
    if (isLead && (!named || minutes > itemMinutes(named))) named = item
    const score = minutes + (isLead ? 1e6 : 0)
    if (item.hasScreenshot && score > shotScore) { shot = item; shotScore = score }
  }
  const titleItem = named ?? session.representativeItem
  const top = sources.slice(0, 2).map(source => source.label)
  const apps = appMs.size
  const durationMinutes = session.durationMinutes
  return {
    ...session,
    kind: 'story',
    app: dominant(appMs) || session.app,
    domain: domainMs.size ? dominant(domainMs) : null,
    title: titleItem.summary || titleItem.title,
    categoryId: run.category,
    categoryLocked: locked,
    representativeItem: shot ?? titleItem,
    blockIds: items.map(item => item.id),
    sources: sources.slice(0, 4),
    sourceCount: sources.length,
    sourceSummary: top.join(' + ') + (apps > 1 ? ` · ${apps} apps` : sources.length > 2 ? ` · ${sources.length} sites` : ''),
    screenshotBlock: shot,
    representativeScreenshotId: shot?.id ?? null,
    unclassifiedCount: unclassified,
    weight: durationMinutes < 10 ? 'short' : durationMinutes < 45 ? 'medium' : 'long',
  }
}

/**
 * Folds a noisy day into Dayflow story cards. Neighbouring blocks of the same
 * category join while the idle time between them stays within `idleGapMs`; a
 * stretch shorter than `detourMs` between two longer stretches of the same
 * work is folded into them. While the day still has more than `maxCards`
 * cards, the shortest card is folded into a neighbour. No card ever spans an
 * idle gap longer than `idleGapMs`, and every block lands in exactly one card.
 */
export function groupIntoStoryCards(blocks: TimelineItem[], options: StoryOptions = {}): StoryCard[] {
  const detourMs = options.detourMs ?? STORY_DETOUR_MS
  const idleGapMs = options.idleGapMs ?? STORY_IDLE_GAP_MS
  const maxCards = Math.max(1, options.maxCards ?? STORY_MAX_CARDS)
  const sorted = [...blocks].sort((left, right) => ms(left.start) - ms(right.start) || left.id.localeCompare(right.id))
  let runs: Run[] = []
  for (const item of sorted) {
    const startMs = ms(item.start)
    const endMs = Math.max(startMs, ms(item.end))
    const run: Run = { items: [item], startMs, endMs, activeMs: endMs - startMs, categoryMs: new Map([[item.categoryId, endMs - startMs]]), category: item.categoryId }
    const last = runs[runs.length - 1]
    if (last && last.category === item.categoryId && startMs - last.endMs <= idleGapMs) absorb(last, run)
    else runs.push(run)
  }
  const linked = (left: Run, right: Run) => right.startMs - left.endMs <= idleGapMs
  // Detours: a short stretch between two longer stretches of the same work folds into them.
  const out: Run[] = []
  for (const run of runs) {
    out.push(run)
    for (;;) {
      const n = out.length
      const c = out[n - 1]!
      const b = out[n - 2]
      const a = out[n - 3]
      if (b && linked(b, c) && b.category === c.category) { absorb(b, c); out.pop(); continue }
      if (a && b && a.category === c.category && b.activeMs < detourMs && a.activeMs > b.activeMs && c.activeMs > b.activeMs && linked(a, b) && linked(b, c)) {
        absorb(absorb(a, b), c); out.length = n - 2; continue
      }
      break
    }
  }
  runs = out
  // Still too many: fold the shortest card into a neighbour (same work first, else the shorter one), so cards
  // grow evenly instead of one card swallowing the day. Idle gaps are never crossed.
  while (runs.length > maxCards) {
    let at = -1
    for (let index = 0; index < runs.length; index++) {
      const run = runs[index]!
      const left = runs[index - 1]
      const right = runs[index + 1]
      if (!(left && linked(left, run)) && !(right && linked(run, right))) continue
      if (at < 0 || run.activeMs < runs[at]!.activeMs) at = index
    }
    if (at < 0) break
    const run = runs[at]!
    const left = at > 0 && linked(runs[at - 1]!, run) ? runs[at - 1]! : null
    const right = at + 1 < runs.length && linked(run, runs[at + 1]!) ? runs[at + 1]! : null
    let toLeft = !!left
    if (left && right) {
      const sameLeft = left.category === run.category
      const sameRight = right.category === run.category
      toLeft = sameLeft !== sameRight ? sameLeft : left.activeMs <= right.activeMs
    }
    if (toLeft) { absorb(left!, run); runs.splice(at, 1) } else { absorb(run, right!); runs.splice(at + 1, 1) }
  }
  return runs.map(toStoryCard)
}

/* ---------- bulk recategorize ---------- */

export interface DayMatch {
  /** What the button names: the site or the app. */
  label: string
  matchType: 'domain' | 'app'
  /** Normalized: lower case, no `www.`, no trailing dot. */
  matchValue: string
  /** Every block of the day with the same site (browsers) or the same app (native apps), chronological. */
  blocks: TimelineItem[]
}

export function normalizeDomain(value: string): string {
  return value.trim().toLowerCase().replace(/\.+$/, '').replace(/^www\./, '')
}

export function normalizeApp(value: string): string {
  return value.trim().toLowerCase()
}

/**
 * Every block of the day that shares the target's site (when the target is a
 * browser block with a domain) or its app (a native app). The count is what
 * "Apply to all … today (N)" promises.
 */
export function findMatchingDayBlocks(allBlocks: TimelineItem[], targetBlock: TimelineItem): DayMatch {
  const domain = itemDomain(targetBlock)
  if (domain && normalizeDomain(domain)) {
    const matchValue = normalizeDomain(domain)
    const blocks = allBlocks.filter(item => item.windows.some(window => window.domain && normalizeDomain(window.domain) === matchValue))
    return { label: matchValue, matchType: 'domain', matchValue, blocks: blocks.sort((left, right) => ms(left.start) - ms(right.start)) }
  }
  const app = itemApp(targetBlock)
  const matchValue = normalizeApp(app)
  const blocks = matchValue ? allBlocks.filter(item => !itemDomain(item) && normalizeApp(itemApp(item)) === matchValue) : []
  return { label: app.trim() || 'Unknown app', matchType: 'app', matchValue, blocks: blocks.sort((left, right) => ms(left.start) - ms(right.start)) }
}

/** Counts used by the filter bar: unclassified blocks and blocks awaiting review. */
export function reviewCounts(items: TimelineItem[]): { unclassified: number; review: number } {
  let unclassified = 0
  let review = 0
  for (const item of items) {
    if (item.categoryId === UNCLASSIFIED) unclassified++
    if (needsReview(item)) review++
  }
  return { unclassified, review }
}

/** Observed minutes; a positive sub-minute span never reads as zero. */
export function fmtObserved(minutes: number): string {
  return minutes > 0 && minutes < 1 ? '<1m' : fmtShort(minutes)
}
