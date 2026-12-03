/**
 * Vigil day-board data.
 *
 * Adapted from trench-flow `board/day/types.ts` (MIT, pinned commit
 * 8390d5d1972653a82828c6b5bf0c7f402f64683f). The friend's Day view shapes are
 * kept where they fit; Vigil evidence, review and civil-day fields are added.
 */

export type CategoryKind = 'focus' | 'distraction' | 'neutral'
export type SummaryStatus = 'none' | 'fresh' | 'stale' | 'running' | 'error'

export interface DayDevice {
  id: string
  name: string
  kind: 'desktop' | 'mac' | 'phone' | 'display'
  online: boolean
  lastSeen: string | null
  activeMinutes: number
}

export interface DayCategory {
  id: string
  name: string
  kind: CategoryKind
  /** A colour token: coral, ink, sky, sun, leaf, plum, sand, slate, teal, rose. */
  color: string
  minutes: number
  description?: string
  daily_target_minutes?: number | null
}

export interface DayTargets {
  focusHours: number
  distractionBudgetMinutes: number
}

/** How a window got its category: a rule, a model, a look-alike, you, or nothing yet. */
export type CategoryHow = 'rule' | 'ai' | 'local' | 'you' | 'none'
export type CardRating = 'focused' | 'neutral' | 'distracted'

export interface TimelineWindow {
  app: string
  title: string
  domain: string | null
  minutes: number
  categoryId: string
  how: CategoryHow
  private: boolean
}

/* ---------- Vigil evidence ---------- */

export type EvidenceState = 'ready' | 'unavailable' | 'missing'
export type MonitorRole = 'primary' | 'secondary' | 'additional'

/** One display capture. `id` is an opaque handle the preload resolves to bytes. */
export interface ScreenEvidence {
  id: string | null
  monitorId: string
  monitorName: string
  role: MonitorRole
  capturedAt: string | null
  width: number | null
  height: number | null
  state: EvidenceState
  /** Why this display has no image; never silently substituted. */
  reason: string | null
}

export interface OcrEvidence {
  state: 'ready' | 'unavailable'
  text: string | null
  engine: string | null
  model: string | null
  confidenceBasisPoints: number | null
  reason: string | null
}

export interface InputEvidence {
  state: 'ready' | 'unavailable'
  keyboard: number | null
  mouse: number | null
  source: string | null
}

export interface DictationEvidence {
  state: 'ready' | 'unavailable'
  text: string | null
  source: string | null
  reason: string | null
}

export interface EvidenceGap {
  source: string
  reason: string
}

export interface BrowserEvidence {
  url: string | null
  domain: string | null
  title: string | null
  audible: boolean | null
  incognito: boolean | null
  tabCount: number | null
}

export interface MediaEvidence {
  playing: boolean
  player: string | null
  title: string | null
  source: string | null
}

export interface PresenceEvidence {
  status: 'afk' | 'not-afk'
  source: string | null
  reason: string | null
}

export interface ContextEvidence {
  browser: BrowserEvidence | null
  media: MediaEvidence | null
  presence: PresenceEvidence[]
  focusedOutput: string
  windowGeometry: { x: number | null; y: number | null; width: number | null; height: number | null }
  classification: {
    source: 'decider' | 'reviewed' | 'rule'
    confidenceBasisPoints: number | null
    sourceCategory: string | null
    observationIds: number[]
  }
}

export interface CardEvidence {
  screens: ScreenEvidence[]
  ocr: OcrEvidence
  foregroundOcr: OcrEvidence | null
  input: InputEvidence | null
  dictation: DictationEvidence | null
  context: ContextEvidence | null
  gaps: EvidenceGap[]
}

export interface TimelineItem {
  evidenceRevision?: string
  /** Stable within a day. */
  id: string
  start: string
  end: string
  device: string
  categoryId: string
  title: string
  /** The main window label until a human or model names the block. */
  summary: string | null
  windows: TimelineWindow[]
  rating: CardRating | null
  /** True when the user picked the card's category by hand. */
  categoryLocked: boolean
  /** What "Auto" would pick — shown in the card's category select even when locked. */
  autoCategoryId: string
  /** The day projection can expose availability without loading image bytes. */
  hasScreenshot: boolean
  distractions?: { label: string; minutes: number }[]
  log?: { at: string; text: string }[]
  evidence: CardEvidence
}

export interface ReviewCard {
  id: 'focused' | 'neutral' | 'distracted' | 'unclassified'
  label: string
  minutes: number
  detail: string
}

export interface DayReview {
  cards: ReviewCard[]
  activities: number
  awaitingClassification: number
}

export interface DaySummaryText {
  text: string
  highlights: string[]
  biggestTimeSink: { label: string; minutes: number } | null
}

export interface DayCoverage {
  status: 'complete' | 'partial' | 'unavailable'
  basisPoints: number
}

export interface DaySummary {
  date: string
  /** Start of the selected local civil day; 00:00 in its own timezone. */
  fromMs: number
  /** Start of the next local civil day; rendered as 24:00. */
  toMs: number
  timezone: string
  devices: DayDevice[]
  totals: {
    activeMinutes: number
    focusMinutes: number
    distractionMinutes: number
    neutralMinutes: number
    contextSwitches: number
  }
  targets: DayTargets
  categories: DayCategory[]
  timeline: TimelineItem[]
  topApps: { app: string; minutes: number; categoryId: string }[]
  review: DayReview
  summary: DaySummaryText | null
  summaryStatus: SummaryStatus
  summaryUpdatedAt: string | null
  coverage: DayCoverage
}

/* ---------- bridge requests ---------- */

export type TimelineZoom = 1 | 2 | 4 | 24
export type DayDirection = -1 | 0 | 1

export interface ReviewCorrection {
  date: string
  cardId: string
  rating?: CardRating | null
  categoryId?: string | null
  window?: { app: string; title: string; categoryId: string | null }
}

export interface PngExportRequest {
  date: string
  dataUrl: string
  width: 1200
  height: 2048
}
