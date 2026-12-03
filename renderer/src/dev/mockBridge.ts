/**
 * Development-only bridge. Never imported by `main.tsx` or any production
 * module; `main.dev.tsx` is the only entry that supplies it.
 *
 * Scenarios come from `?state=` on the preview URL:
 *   normal       a plausible working day (default)
 *   empty        a day with no recorded activity
 *   error        the day read fails
 *   loading      the day read never answers
 *   unavailable  the tracker is down: health says so and the day read fails
 *   long         very long titles and many blocks in one hour
 *   attention    distraction over its budget and an unclassified backlog
 *   heavy        a real capture day: 1,800 short blocks from 06:00, a third unconfirmed
 * Every total is computed from the blocks, so the ring, review strip, targets
 * and timeline agree with each other.
 */
import type { GuardConfig, ModelConfig, ModelHardware, ModelDetection, ModelDownload, TaggingRule, CaptureStatus, RendererBridge, ShellBridge, SystemBridge, RawCard, RawDay, SummaryPeriod, PeriodSummary, PeriodDay, CategorySpec, JournalEntry, JournalTemplate, FocusSnapshot, Checkin } from '../bridge.ts'
import type { CardEvidence, TimelineZoom } from '../board/day/types.ts'
import { civilDay, localToday, normalizeDay } from '../bridge.ts'
import { shiftDate } from '../board/day/format.ts'
import { sampleJournal, starterTemplates } from './journalFixtures.ts'

export type FixtureScenario = 'normal' | 'empty' | 'error' | 'loading' | 'unavailable' | 'long' | 'attention' | 'heavy' | 'onboarding'

const SCENARIOS: readonly FixtureScenario[] = ['normal', 'empty', 'error', 'loading', 'unavailable', 'long', 'attention', 'heavy', 'onboarding']

export function fixtureScenario(search: string): FixtureScenario {
  const value = new URLSearchParams(search).get('state')
  return SCENARIOS.includes(value as FixtureScenario) ? value as FixtureScenario : 'normal'
}

/** A 16 × 9 grey frame drawn as an SVG data URL, so thumbnails have a real aspect ratio. */
function frame(label: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#232325"/><rect x="12" y="12" width="296" height="20" rx="4" fill="#2e2e31"/><rect x="12" y="44" width="180" height="124" rx="4" fill="#2a2a2d"/><rect x="204" y="44" width="104" height="58" rx="4" fill="#2a2a2d"/><text x="20" y="27" font-family="sans-serif" font-size="11" fill="#85858b">${label}</text></svg>`
  return `data:image/svg+xml;base64,${btoa(svg)}`
}

const evidence: CardEvidence = {
  screens: [
    {
      id: 'mock-primary', monitorId: 'DP-1', monitorName: 'Primary display • DP-1', role: 'primary',
      capturedAt: '2026-11-21T09:32:00.000Z', width: 2560, height: 1440,
      state: 'ready', reason: null,
    },
    {
      id: 'mock-secondary', monitorId: 'DP-2', monitorName: 'Second display • DP-2', role: 'secondary',
      capturedAt: '2026-11-21T09:32:00.000Z', width: 1920, height: 1080,
      state: 'ready', reason: null,
    },
  ],
  ocr: {
    state: 'ready',
    text: 'renderer/src/board/day/Day.tsx\nfunction Timeline({ day, bridge, zoom })\nconst groups = groupItems(day, items)',
    engine: 'rapidocr_onnxruntime/1.4.4;onnxruntime/1.24.3',
    model: 'PP-OCRv4',
    confidenceBasisPoints: 9200,
    reason: null,
  },
  input: { state: 'ready', keyboard: 412, mouse: 96, source: 'KDE input bucket' },
  foregroundOcr: null,
  dictation: null,
  context: null,
  gaps: [],
}

const CATEGORY_ORDER = ['focused_work', 'useful_communication', 'administration', 'break', 'personal', 'distraction', 'unclassified']

interface Block {
  at: string // HH:MM or HH:MM:SS local
  minutes: number
  title: string
  app: string
  category: string
  window: string
  domain?: string
  reviewed?: boolean
  rating?: 'focused' | 'neutral' | 'distracted'
}

const NORMAL: Block[] = [
  { at: '08:40', minutes: 20, title: 'Morning email and calendar', app: 'Thunderbird', category: 'useful_communication', window: 'Inbox — Thunderbird', reviewed: true },
  { at: '09:00', minutes: 95, title: 'Timeline grouping and the evidence panel', app: 'Code', category: 'focused_work', window: 'Day.tsx — Vigil', reviewed: true, rating: 'focused' },
  { at: '10:35', minutes: 10, title: 'Release notes for the capture helper', app: 'Firefox', category: 'focused_work', window: 'capture releases', domain: 'github.com' },
  { at: '10:45', minutes: 15, title: 'Coffee break', app: 'Idle', category: 'break', window: 'Screen locked', reviewed: true },
  { at: '11:00', minutes: 6, title: 'Triage of overnight issues', app: 'Firefox', category: 'administration', window: 'Issues · vigil', domain: 'github.com' },
  { at: '11:06', minutes: 5, title: 'Reply to the hosting invoice', app: 'Thunderbird', category: 'administration', window: 'Invoice 2026-11 — Thunderbird' },
  { at: '11:11', minutes: 4, title: 'Issue tracker board: move finished cards', app: 'Firefox', category: 'administration', window: 'Issue tracker — vigil', domain: 'localhost' },
  { at: '11:15', minutes: 7, title: 'Chat with the design review thread', app: 'Signal', category: 'useful_communication', window: 'Signal' },
  { at: '11:22', minutes: 5, title: 'News headlines', app: 'Firefox', category: 'distraction', window: 'Front page', domain: 'news.ycombinator.com' },
  { at: '11:27', minutes: 6, title: 'Bank transfer for rent', app: 'Firefox', category: 'personal', window: 'Online banking', domain: 'bank.example' },
  { at: '11:33', minutes: 9, title: 'Read the WebKitGTK font report', app: 'Okular', category: 'focused_work', window: 'measurements.pdf — Okular' },
  { at: '11:42', minutes: 8, title: 'Sorting downloads and screenshots', app: 'Dolphin', category: 'administration', window: 'Downloads — Dolphin' },
  { at: '11:50', minutes: 10, title: 'A short video that ran long', app: 'Firefox', category: 'distraction', window: 'Video', domain: 'youtube.com', rating: 'distracted' },
  { at: '13:00', minutes: 110, title: 'Rust tray menu and status handling', app: 'Code', category: 'focused_work', window: 'main.rs — traybar', reviewed: true, rating: 'focused' },
  { at: '14:50', minutes: 25, title: 'Pairing call about the cutover plan', app: 'Firefox', category: 'useful_communication', window: 'Call', domain: 'meet.jit.si' },
  { at: '15:15', minutes: 15, title: 'Unlabelled window activity', app: 'kitty', category: 'unclassified', window: 'kitty' },
  { at: '15:30', minutes: 20, title: 'Forum thread on keyboard switches', app: 'Firefox', category: 'distraction', window: 'Thread', domain: 'reddit.com' },
  { at: '15:50', minutes: 40, title: 'Tests for the day read model', app: 'Code', category: 'focused_work', window: 'day-read-model.test.mjs — Vigil' },
]

const ATTENTION: Block[] = [
  ...NORMAL,
  { at: '16:30', minutes: 45, title: 'Video essays, one after another', app: 'Firefox', category: 'distraction', window: 'Video', domain: 'youtube.com', rating: 'distracted' },
  { at: '17:15', minutes: 21, title: 'Forum thread on monitors', app: 'Firefox', category: 'distraction', window: 'Thread', domain: 'reddit.com' },
]

function longBlocks(): Block[] {
  const base: Block[] = []
  for (let index = 0; index < 14; index++) {
    base.push({
      at: `10:${String(index * 4).padStart(2, '0')}`,
      minutes: 4,
      title: index % 3 === 0
        ? 'Reviewing the very long pull request about moving the always-on tray into a Rust program while Electron runs only while the window is open, part ' + (index + 1)
        : `Inbox sweep ${index + 1}: replies to the supplier, the landlord and the accountant about November`,
      app: index % 2 ? 'Thunderbird' : 'Firefox',
      category: index % 4 === 0 ? 'focused_work' : index % 4 === 1 ? 'administration' : index % 4 === 2 ? 'useful_communication' : 'distraction',
      window: index % 2 ? 'Inbox — Thunderbird' : 'Pull request #412 · vigil/vigil · a title that keeps going well past the width of any column',
      domain: index % 2 ? undefined : 'github.com',
    })
  }
  return [...NORMAL.filter(block => !block.at.startsWith('10:') && !block.at.startsWith('11:')), ...base]
}

/** 1,800 blocks of 10–40 s (06:00 to about 21:00) in runs of the same app, like a real capture day (the Timeline's load test). */
function heavyBlocks(): Block[] {
  const apps: [string, string, string | undefined, string][] = [
    ['Code', 'focused_work', undefined, 'timeline-model.ts — Vigil'],
    ['Firefox', 'focused_work', 'github.com', 'Pull request #418 · vigil'],
    ['Firefox', 'distraction', 'youtube.com', 'Video'],
    ['Signal', 'useful_communication', undefined, 'Signal'],
    ['kitty', 'unclassified', undefined, 'kitty'],
    ['Thunderbird', 'administration', undefined, 'Inbox — Thunderbird'],
  ]
  const blocks: Block[] = []
  let seconds = 6 * 3600
  for (let index = 0; index < 1800; index++) {
    const [app, category, domain, window] = apps[Math.floor(index / 5) % apps.length]!
    const length = 10 + ((index * 7) % 31)
    const clock = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60].map(value => String(value).padStart(2, '0')).join(':')
    blocks.push({ at: clock, minutes: length / 60, title: `${window} ${index + 1}`, app, category, window, domain, reviewed: index % 3 !== 0 })
    seconds += length + ((index * 13) % 11)
  }
  return blocks
}

function rawDay(date: string, blocks: Block[], overrides: Map<string, string>, awaitingClassification = 0): RawDay {
  const { fromMs, toMs } = civilDay(date)
  const at = (clock: string) => {
    const [hours, minutes, seconds = 0] = clock.split(':').map(Number)
    return new Date(`${date}T${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`).getTime()
  }
  const cards: RawCard[] = blocks.map((block, index) => {
    const id = `mock-card-${index + 1}`
    const startedAt = at(block.at)
    const corrected = overrides.get(id)
    const category = corrected ?? block.category
    return {
      id, startedAt, endedAt: startedAt + Math.round(block.minutes * 60_000), activeMs: Math.round(block.minutes * 60_000),
      applicationId: block.app.toLowerCase(), displayName: block.title, category,
      windows: [{ app: block.app, title: block.window, domain: block.domain, minutes: Math.round(block.minutes), categoryId: category, how: block.reviewed || corrected ? 'you' : 'ai' }],
      rating: block.rating ?? null,
      categoryLocked: Boolean(block.reviewed || corrected),
      autoCategoryId: block.category,
      evidenceIds: index % 3 === 0 ? [] : [`mock-evidence-${index}`],
      log: block.minutes >= 40 ? [{ at: startedAt, text: 'Opened the project' }, { at: startedAt + 30 * 60_000, text: 'Ran the tests' }] : [],
    } as RawCard
  })
  const byCategory = new Map<string, number>()
  for (const card of cards) byCategory.set(card.category, (byCategory.get(card.category) ?? 0) + card.activeMs)
  const activeMs = cards.reduce((sum, card) => sum + card.activeMs, 0)
  const focusedMs = byCategory.get('focused_work') ?? 0
  const distractionMs = byCategory.get('distraction') ?? 0
  return {
    from: fromMs,
    to: toMs,
    coverage: { status: cards.length ? 'complete' : 'unavailable', basisPoints: cards.length ? 9_700 : 0 },
    totals: { activeMs, focusedMs, distractionMs, switches: cards.length ? cards.length * 3 + 4 : 0 },
    targets: [
      { id: 'mock-focus', direction: 'minimum', kind: 'category_minutes', label: 'Focused work', actual: focusedMs, target: 5 * 3_600_000, unit: 'milliseconds', status: focusedMs >= 5 * 3_600_000 ? 'met' : 'missed' },
      { id: 'mock-distract', direction: 'maximum', kind: 'category_minutes', label: 'Distraction budget', actual: distractionMs, target: 45 * 60_000, unit: 'milliseconds', status: distractionMs <= 45 * 60_000 ? 'met' : 'missed' },
    ],
    categories: CATEGORY_ORDER.filter(id => byCategory.has(id)).map(category => ({ category, activeMs: byCategory.get(category)! })),
    cards,
    ...(awaitingClassification ? { review: { awaitingClassification } } : {}),
  }
}

const pending = <T>() => new Promise<T>(() => {})

const iso = (value: Date) => `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`
const parseIso = (value: string) => { const [y, m, d] = value.split('-').map(Number); return new Date(y!, m! - 1, d!) }

/** Sample period for the isolated preview only (labelled sample data, never shipped). */
function fixturePeriod(period: SummaryPeriod, value: string, empty: boolean): PeriodSummary {
  const anchor = parseIso(value)
  const today = localToday()
  const start = period === 'week' ? new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate() - (anchor.getDay() + 6) % 7)
    : period === 'month' ? new Date(anchor.getFullYear(), anchor.getMonth(), 1) : new Date(anchor.getFullYear(), anchor.getMonth() - 1, 15)
  const end = period === 'week' ? new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6)
    : period === 'month' ? new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0) : parseIso(today)
  const days: PeriodDay[] = []
  for (let at = new Date(start); iso(at) <= iso(end) && iso(at) <= today; at.setDate(at.getDate() + 1)) {
    const seed = (at.getDate() * 37 + at.getMonth() * 11) % 17
    const weekend = at.getDay() === 0 || at.getDay() === 6
    const focusedMs = empty ? 0 : (weekend ? 1 : 3 + seed / 5) * 3_600_000
    const distractedMs = empty ? 0 : (0.5 + (seed % 5) / 4) * 3_600_000
    const neutralMs = empty ? 0 : (1 + (seed % 3) / 2) * 3_600_000
    const hourly = new Array(24).fill(0)
    if (focusedMs) for (let h = 9; h < 17; h += 1) hourly[h] = focusedMs / 8
    days.push({ date: iso(at), from: at.getTime(), to: at.getTime() + 86_400_000, hours: 24,
      activeMs: focusedMs + distractedMs + neutralMs, focusedMs, neutralMs, distractedMs,
      categories: { focused_work: focusedMs, distraction: distractedMs, useful_communication: neutralMs },
      hourlyFocusedMs: hourly, longestFocusMs: focusedMs / 3, switches: empty ? 0 : 40 + seed, focusTargetMs: 4 * 3_600_000 })
  }
  const sum = (key: 'activeMs' | 'focusedMs' | 'neutralMs' | 'distractedMs' | 'switches') => days.reduce((total, day) => total + day[key], 0)
  const totals = { activeMs: sum('activeMs'), focusedMs: sum('focusedMs'), neutralMs: sum('neutralMs'), distractedMs: sum('distractedMs'),
    switches: sum('switches'), daysWithData: days.filter(day => day.activeMs).length,
    switchesPerHour: sum('activeMs') ? sum('switches') / (sum('activeMs') / 3_600_000) : 0,
    medianLongestFocusMs: empty ? 0 : 75 * 60_000,
    categories: CATEGORY_ORDER.map(category => ({ category, activeMs: days.reduce((total, day) => total + (day.categories[category] ?? 0), 0) })) }
  const cells = Array.from({ length: 7 }, () => new Array(24).fill(0))
  for (const day of days) day.hourlyFocusedMs.forEach((ms, hour) => { cells[(parseIso(day.date).getDay() + 6) % 7]![hour] += ms })
  return { period, startDate: iso(start), endDate: iso(end), throughDate: days.at(-1)?.date ?? iso(start), today, days, totals,
    previous: period === 'all' ? null : { startDate: iso(start), endDate: iso(end), totals: { ...totals, focusedMs: totals.focusedMs * 0.8, distractedMs: totals.distractedMs * 1.2 } },
    heatmap: { mode: period === 'week' ? 'sum' : 'average', cells, weekdayCount: [1, 1, 1, 1, 1, 1, 1] },
    apps: empty ? [] : [
      { name: 'code', kind: 'app', activeMs: totals.focusedMs * 0.6, share: 0.4, category: 'focused_work', categoryShare: 0.9 },
      { name: 'youtube.com', kind: 'site', activeMs: totals.distractedMs * 0.7, share: 0.12, category: 'distraction', categoryShare: 0.95 },
      { name: 'thunderbird', kind: 'app', activeMs: totals.neutralMs * 0.5, share: 0.08, category: 'useful_communication', categoryShare: 1 },
      { name: 'firefox', kind: 'app', activeMs: totals.activeMs * 0.18, share: 0.18, category: 'focused_work', categoryShare: 0.4 },
      { name: 'kitty', kind: 'app', activeMs: totals.focusedMs * 0.12, share: 0.05, category: 'focused_work', categoryShare: 0.95 },
      { name: 'signal', kind: 'app', activeMs: totals.neutralMs * 0.2, share: 0.03, category: 'useful_communication', categoryShare: 1 },
      { name: 'okular', kind: 'app', activeMs: totals.focusedMs * 0.05, share: 0.02, category: 'focused_work', categoryShare: 1 },
      { name: 'github.com', kind: 'site', activeMs: totals.focusedMs * 0.15, share: 0.07, category: 'focused_work', categoryShare: 0.8 },
      { name: 'reddit.com', kind: 'site', activeMs: totals.distractedMs * 0.2, share: 0.03, category: 'distraction', categoryShare: 1 },
      { name: 'meet.jit.si', kind: 'site', activeMs: totals.neutralMs * 0.15, share: 0.02, category: 'useful_communication', categoryShare: 1 },
      { name: 'news.ycombinator.com', kind: 'site', activeMs: totals.distractedMs * 0.1, share: 0.01, category: 'distraction', categoryShare: 1 },
    ],
    focusTargetMs: 4 * 3_600_000 }
}

export function createFixtureBridge(scenario: FixtureScenario = 'normal'): RendererBridge {
  let date = localToday()
  let zoom: TimelineZoom = 1
  const corrections = new Map<string, Map<string, string>>()
  const blocks = scenario === 'empty' ? [] : scenario === 'long' ? longBlocks() : scenario === 'attention' ? ATTENTION : scenario === 'heavy' ? heavyBlocks() : NORMAL
  return {
    async getDay(value: string) {
      date = value
      if (scenario === 'loading') return pending()
      if (scenario === 'error') throw new Error('The tracker answered with an unreadable day')
      if (scenario === 'unavailable') throw new Error('The tracker is not running')
      return normalizeDay(rawDay(value, blocks, corrections.get(value) ?? new Map(), scenario === 'attention' ? 340 : 0), value)
    },
    async getPeriod(period, value) {
      if (scenario === 'loading') return pending()
      if (scenario === 'error') throw new Error('The tracker answered with an unreadable day')
      if (scenario === 'unavailable') throw new Error('The tracker is not running')
      // A short wait in the browser preview, like the real server, so the dimmed previous view can be checked.
      if (typeof window !== 'undefined') await new Promise(resolve => setTimeout(resolve, 300))
      return fixturePeriod(period, value, scenario === 'empty')
    },
    async navigateDay(value: string | null, direction: -1 | 0 | 1) {
      if (direction === 0) return localToday()
      return shiftDate(value ?? date, direction)
    },
    async getCardEvidence(_date: string, cardId: string) {
      const index = Number(/(\d+)$/.exec(cardId)?.[1] ?? 1) - 1
      return index % 3 === 0 ? { ...evidence, screens: [] } : evidence
    },
    async getScreenshot(_date: string, id: string) {
      return { dataUrl: frame(id === 'mock-secondary' ? 'DP-2' : 'DP-1'), width: 320, height: 180 }
    },
    async correctReview(correction) {
      const categoryId = correction.categoryId ?? correction.window?.categoryId
      if (!categoryId) throw new Error('A category is required.')
      const day = corrections.get(correction.date) ?? new Map<string, string>()
      day.set(correction.cardId, categoryId)
      corrections.set(correction.date, day)
      return { ok: true }
    },
    async saveTargets(targets) {
      return targets
    },
    async setZoom(value) {
      zoom = value
      return zoom
    },
    async exportPng() {
      return { saved: true }
    },
  }
}

export function createFixtureShell(scenario: FixtureScenario = 'normal'): ShellBridge {
  let maximized = false
  return {
    async trackingHealth() { return scenario === 'unavailable' ? 'unavailable' : 'connected' },
    windowControls: false,
    async minimizeWindow() {},
    async toggleMaximizeWindow() { maximized = !maximized; return maximized },
    async closeWindow() {},
  }
}

/** Isolated, in-memory system fixtures. No live service calls or persisted secrets. */
export function createFixtureSystem(scenario?: FixtureScenario): SystemBridge {
  let storagePolicy = { retention_days: 3650, max_screenshot_bytes: 5 * 1024 * 1024 * 1024 }
  let categories: CategorySpec[] = [
    { id: 'focused_work', name: 'Focused work', kind: 'focus', color: 'blue', description: 'Concentrated work', daily_target_minutes: 240 },
    { id: 'useful_communication', name: 'Communication', kind: 'neutral', color: 'teal', description: 'Useful conversations', daily_target_minutes: null },
    { id: 'distraction', name: 'Distraction', kind: 'distraction', color: 'orange', description: 'Unplanned distractions', daily_target_minutes: 60 },
  ]
  // Journal entries keyed by `day|template`, like the tracker's (day, template_id) key.
  const journalKey = (day: string, template: string) => `${day}|${template}`
  const journal = new Map<string, JournalEntry>(scenario === 'empty' ? [] : sampleJournal(localToday()).map(entry => [journalKey(entry.day, entry.template_id), entry]))
  let checkins: Checkin[] = scenario === 'empty' ? [] : [{ id: 1, day: localToday(), started_at_ms: Date.now() - 1800000, ended_at_ms: Date.now(), interval_minutes: 30, kind: 'interval', note: 'Reviewed the project plan', productivity: 4, created_at_ms: Date.now(), updated_at_ms: Date.now() }]
  let templates: JournalTemplate[] = starterTemplates()
  const cadenceOf = (id: string) => templates.find(t => t.id === id)?.cadence
  const settleDefaults = (cadence: string, prefer?: string) => {
    if (prefer) templates = templates.map(t => t.cadence === cadence ? { ...t, is_default: t.id === prefer } : t)
    if (!templates.some(t => t.cadence === cadence && t.is_default)) {
      const first = templates.find(t => t.cadence === cadence)
      if (first) templates = templates.map(t => t === first ? { ...t, is_default: true } : t)
    }
  }
  let focus: FocusSnapshot = { state: { active: false, profileId: null, startedAt: null, endsAt: null }, profiles: [{ id: 'deep-work', name: 'Deep work', emoji: null }], friction: { mode: 'phrase', holdSeconds: 5 } }
  let config: ModelConfig = {
    ...(scenario === undefined ? {} : { configured: scenario !== 'onboarding' }),
    mode: 'local', vision_url: 'http://127.0.0.1:11434', vision_model: 'qwen3-vl:2b-instruct',
    api_provider: 'openai', api_url: null, api_model: null, has_api_key: false, api_key_env: null,
    subscription_cli: null, prompt_template: null, schedule: { interval_minutes: 15, idle_only: true, quiet_hours: null },
    quick_decider_enabled: false, decider_url: null, ocr_engine: 'auto', ocr_command: [], vision_command: [], timeout_seconds: 120,
  }
  const hardware: ModelHardware = {
    hardware: { cpu_cores: 16, ram_mb: 65536, os: 'linux', arch: 'x86_64', gpu_name: 'NVIDIA GPU', vram_mb: 16384, accelerator: 'cuda' },
    recommended_id: 'qwen3-vl-4b', catalogue: [
      { id: 'qwen3-vl-4b', name: 'Qwen3 VL 4B', role: 'vision', provider: 'ollama', pull_id: 'qwen3-vl:4b', min_ram_mb: 8192, min_vram_mb: 4096, size_gb: 3.3, summary: 'Balanced screen understanding for everyday activity.', fit: 'recommended', installed: false },
      { id: 'gemma3-4b', name: 'Gemma 3 4B', role: 'vision', provider: 'ollama', pull_id: 'gemma3:4b', min_ram_mb: 8192, min_vram_mb: 4096, size_gb: 3.3, summary: 'A compact model for screen context.', fit: 'good', installed: true },
      { id: 'qwen3-vl-32b', name: 'Qwen3 VL 32B', role: 'vision', provider: 'ollama', pull_id: 'qwen3-vl:32b', min_ram_mb: 65536, min_vram_mb: 24576, size_gb: 21, summary: 'Detailed screen understanding with higher memory needs.', fit: 'tight', installed: false },
      { id: 'tesseract', name: 'Tesseract', role: 'ocr', provider: 'native', pull_id: null, min_ram_mb: 512, min_vram_mb: 0, size_gb: 0.1, summary: 'Local text recognition.', fit: 'good', installed: true },
    ],
  }
  const detection: ModelDetection = {
    models: [
      { name: 'qwen3-vl:2b-instruct', endpoint: 'http://127.0.0.1:11434', provider: 'ollama', vision_capable: true, ocr_capable: true },
      { name: 'gemma3:4b', endpoint: 'http://127.0.0.1:11434', provider: 'ollama', vision_capable: true, ocr_capable: true },
    ], decision_router_url: 'http://127.0.0.1:8080',
    subscription_clis: [{ id: 'claude', installed: true, binary: '/usr/bin/claude' }, { id: 'codex', installed: true, binary: '/usr/bin/codex' }, { id: 'gemini', installed: false, binary: null }],
  }
  let rules: TaggingRule[] = [
    { id: 1, priority: 100, match_app: 'Code', category: ['focused_work'], source: 'user' },
    { id: 2, priority: 50, match_domain: 'meet.google.com', category: ['useful_communication'], source: 'learned' },
  ]
  let download: ModelDownload = { status: 'idle', model: null, progress_pct: null, detail: null }
  const capture: CaptureStatus = {
    available: true, writable: true, controlScope: 'screenshots_ocr_input', pending: false,
    state: 'running', paused: false, recording: true, mediaAdmissionClosed: false, session: null,
    sources: ['window', 'network', 'screen', 'input'].map(kind => ({ id: `fixture-${kind}`, kind: kind as 'window', configured: true, phase: 'recording', recording: true, capabilities: [], health: null, contextAvailable: true, lastGap: null })),
    onboarding: ['window', 'network', 'screen', 'input'].map(kind => ({ kind: kind as 'window', readiness: kind === 'window' || kind === 'network' ? 'unsupported' : 'ready', canSetup: false, canStart: false, canRestore: false, sourceId: `fixture-${kind}` })),
  }
  const copy = <T,>(value: T): T => structuredClone(value)
  const captureMode = (state: 'running' | 'paused' | 'stopped') => {
    capture.state = state; capture.paused = state === 'paused'
    for (const source of capture.sources) if (['screen', 'input'].includes(source.kind)) {
      source.recording = state === 'running' && source.configured
      source.phase = source.recording ? 'recording' : state === 'paused' ? 'paused' : 'stopped'
    }
    for (const item of capture.onboarding) item.canStart = state === 'stopped' && ['screen', 'input'].includes(item.kind)
    return copy(capture)
  }
  let guard: GuardConfig = {
    version: 1, notifications: 'normal', schedules: [], friction: { mode: 'phrase', holdSeconds: 5 },
    profiles: [{ id: 'deep-work', name: 'Deep work', mode: 'block', apps: [{ proc: 'steam', mode: 'freeze' }], sites: ['youtube.com', 'reddit.com'] }],
  }
  // `?state=attention`: capture paused and two failed decisions; `?state=unavailable`: the services do not answer.
  if (scenario === 'attention') captureMode('paused')
  const queue = { classified: 842, pending: 12, abstained: 3, failed: scenario === 'attention' ? 2 : 0, state: 'ready' as const, inFlight: 0, inFlightLimit: 1 }
  const fixture: Partial<SystemBridge> = {
    async getFocus() { return copy(focus) },
    async getConfig() { return copy(guard) },
    async saveConfig(value) { guard = copy(value) },
    async getRunningApps() {
      return [
        { key: 'discord', displayName: 'Discord', desktopMatched: true },
        { key: 'steam', displayName: 'Steam', desktopMatched: true },
        { key: 'zen', displayName: 'Firefox', desktopMatched: true },
        { key: 'telegram-desktop', displayName: 'Telegram', desktopMatched: true },
        { key: 'obsidian', displayName: 'Obsidian', desktopMatched: true },
      ]
    },
    async getHistory() { return { entries: [], invalid: 0 } },
    async exportMarkdown() { return { saved: true } },
    async saveStoragePolicy(value) { storagePolicy = copy(value); return copy(storagePolicy) },
    async purgeScreenshots(value) { return { ...value, deleted_files: 0, freed_bytes: 0, updated_observations: 0 } },
    async getStorageInfo() {
      return {
        data_dir: '~/.local/share/vigil',
        database_path: '~/.local/share/vigil/context.sqlite3',
        screenshots_dir: '~/.local/share/vigil/screens',
        database_bytes: 184 * 1024 * 1024,
        screenshots_bytes: 920 * 1024 * 1024,
        screenshots_count: 14200,
        screenshots_truncated: false,
        ...storagePolicy,
        observations_count: 32400,
        journal_entries_count: 10,
      }
    },
    async getHealth() {
      if (scenario === 'unavailable') return { tracker: 'unavailable', daemon: 'failed' }
      return { tracker: 'connected', daemon: 'active' }
    },
    async restartDaemon() { return { ok: true } },
    async startFocus(profileId, durationSec) { focus = { ...focus, state: { active: true, profileId, startedAt: Date.now(), endsAt: Date.now() + durationSec * 1000 } } },
    async categoriesList() { return copy({ categories }) },
    async categoriesSave(value) { categories = copy(value.categories); return copy({ categories }) },
    async checkinsList(value) { return { checkins: copy(checkins.filter(c => 'day' in value ? c.day === value.day : c.day >= value.from && c.day <= value.to).slice(0, value.limit ?? 200)) } },
    async checkinSave(value) {
      const old = checkins.find(c => c.id === value.id)
      const checkin: Checkin = { ...value, note: value.note.trim(), id: value.id ?? Math.max(0, ...checkins.map(c => c.id)) + 1, created_at_ms: old?.created_at_ms ?? Date.now(), updated_at_ms: Date.now() }
      checkins = [...checkins.filter(c => c.id !== checkin.id), checkin]; return { checkin: copy(checkin) }
    },
    async checkinDelete({ id }) { const deleted = checkins.some(c => c.id === id); checkins = checkins.filter(c => c.id !== id); return { id, deleted } },
    async journalRead({ day, template_id = 'daily-default' }) {
      return copy(journal.get(journalKey(day, template_id)) ?? { day, updated_at_ms: 0, mood: null, wins: '', friction: '', tomorrow: '', notes: '', template_id, cadence: cadenceOf(template_id) ?? 'daily', values: {} })
    },
    async journalSave(value) {
      const template_id = value.template_id ?? 'daily-default'
      const previous = journal.get(journalKey(value.day, template_id))
      const entry: JournalEntry = { ...copy(value), template_id, cadence: cadenceOf(template_id) ?? value.cadence ?? 'daily', values: copy(value.values ?? previous?.values ?? {}), updated_at_ms: Date.now() }
      journal.set(journalKey(entry.day, template_id), entry)
      return copy(entry)
    },
    async journalList({ limit = 20, q = '', cadence, template_id }) {
      const query = q.toLowerCase()
      const text = (entry: JournalEntry) => [entry.wins, entry.friction, entry.tomorrow, entry.notes, ...Object.values(entry.values).flatMap(v => typeof v === 'string' ? [v] : Array.isArray(v) ? v : [])].join(' ').toLowerCase()
      return { entries: copy([...journal.values()].filter(entry => (!cadence || entry.cadence === cadence) && (!template_id || entry.template_id === template_id) && text(entry).includes(query))
        .sort((a, b) => b.day.localeCompare(a.day) || a.template_id.localeCompare(b.template_id)).slice(0, limit)) }
    },
    async journalTemplatesList() { return copy({ templates }) },
    async journalTemplateSave(value) {
      const previous = templates.find(t => t.id === value.id)
      if (!previous && templates.length >= 50) throw new Error('Too many templates')
      const saved: JournalTemplate = { ...copy(value), updated_at_ms: Date.now() }
      templates = previous ? templates.map(t => t.id === value.id ? saved : t) : [...templates, saved]
      settleDefaults(saved.cadence, saved.is_default ? saved.id : undefined)
      if (previous && previous.cadence !== saved.cadence) settleDefaults(previous.cadence)
      return copy({ templates })
    },
    async journalTemplateDelete({ id }) {
      const gone = templates.find(t => t.id === id)
      if (!gone || templates.length <= 1) throw new Error('The last template cannot be deleted')
      templates = templates.filter(t => t.id !== id)
      settleDefaults(gone.cadence)
      return copy({ templates })
    },
    async modelsConfig() { return copy(config) },
    async modelsSaveConfig(value) { const { api_key, ...safe } = value; config = copy({ ...safe, configured: true, has_api_key: Boolean(api_key) || config.has_api_key }); return copy(config) },
    async modelsHardware() { return copy(hardware) },
    async modelsDetect() { return copy(detection) },
    async modelsDownload(value) { download = { status: 'downloading', model: value.model, progress_pct: 0, detail: null }; return copy(download) },
    async modelsDownloadStatus() {
      if (download.status === 'downloading') {
        download.progress_pct = Math.min(100, (download.progress_pct ?? 0) + 50)
        if (download.progress_pct === 100) {
          download.status = 'done'
          const model = hardware.catalogue.find(item => item.pull_id === download.model)
          if (model) model.installed = true
        }
      }
      return copy(download)
    },
    async rulesList() { return copy(rules) },
    async rulesSave(value) { rules = copy(value); return copy(rules) },
    async getClassification() { return { ...queue } },
    async retryClassification() { return { classified: 854, pending: 0, abstained: 3, failed: 0, state: 'ready', inFlight: 0, inFlightLimit: 1 } },
    async getCapture() {
      if (scenario === 'unavailable') throw new Error('The capture service did not answer.')
      return copy(capture)
    },
    async pauseCapture() { return captureMode('paused') },
    async resumeCapture() { return captureMode('running') },
    async startCapture() { return captureMode('running') },
    async stopCapture() { return captureMode('stopped') },
    async setupCaptureSource(kind) {
      const source = capture.sources.find(item => item.kind === kind)!
      source.configured = true
      capture.onboarding.find(item => item.kind === kind)!.canSetup = false
      return captureMode(capture.state as 'running' | 'paused' | 'stopped')
    },
    async revokeCaptureSource(kind) {
      const source = capture.sources.find(item => item.kind === kind)!
      source.configured = false
      capture.onboarding.find(item => item.kind === kind)!.canSetup = true
      return captureMode(capture.state as 'running' | 'paused' | 'stopped')
    },
  }
  return new Proxy(fixture as SystemBridge, {
    get(target, name) {
      if (name in target) return target[name as keyof SystemBridge]
      if (typeof name === 'string' && /^on[A-Z]/.test(name)) return () => () => {}
      return async () => { throw new Error('Not available in the preview') }
    },
  })
}
