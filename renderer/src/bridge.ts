import { validateModelConfig, validateModelHardware, validateModelDetection, validateModelDownload,
  validateModelDownloadRequest, validateRules, validateCategories, validateJournalEntry, validateJournalRead,
  validateJournalListRequest, validateJournalList, validateJournalTemplate, validateJournalTemplates,
  validateJournalTemplateDelete, validateCheckinsList, validateCheckinSave, validateCheckinDelete, validateCheckinDeleteResult, validateStoragePolicy, validateStoragePurgeRequest, validateStoragePurgeResult } from '../../shared/app-channels.mjs'
/**
 * The one renderer-to-Electron boundary.
 *
 * Copied trench-flow components call this adapter; they never call `fetch`, Hono
 * or a server route. The production preload is expected at
 * `window.tw`; `main.tsx` connects it explicitly. Fixtures live only
 * in `src/dev/` and only a development entry may inject them.
 */
import { validateConfig } from '../../shared/config.mjs'
import type {
  CardEvidence,
  CardRating,
  CategoryHow,
  CategoryKind,
  DayCategory,
  DayDirection,
  DaySummary,
  EvidenceGap,
  EvidenceState,
  InputEvidence,
  DictationEvidence,
  MonitorRole,
  OcrEvidence,
  PngExportRequest,
  ReviewCorrection,
  ScreenEvidence,
  TimelineItem,
  TimelineWindow,
  TimelineZoom,
} from './board/day/types.ts'

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/
const PNG_DATA_URL = /^data:image\/png;base64,[A-Za-z0-9+/]+=*$/
const IMAGE_DATA_URL = /^data:image\/(?:webp|png|jpeg);base64,[A-Za-z0-9+/]+=*$/
const DAY_MS = 86_400_000

export type BridgeErrorCode =
  | 'BRIDGE_UNAVAILABLE'
  | 'INVALID_REQUEST'
  | 'INVALID_PRELOAD_RESPONSE'

export class RendererBridgeError extends Error {
  readonly code: BridgeErrorCode

  constructor(code: BridgeErrorCode, message?: string) {
    super(message ?? code)
    this.name = 'RendererBridgeError'
    this.code = code
  }
}

const invalid = (message: string): never => {
  throw new RendererBridgeError('INVALID_REQUEST', message)
}

const badResponse = (message: string): never => {
  throw new RendererBridgeError('INVALID_PRELOAD_RESPONSE', message)
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

const safeInt = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) >= 0

const text = (value: unknown, max = 4096): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max
    && !/[\u0000-\u001f\u007f]/.test(value)

const nullableText = (value: unknown, max = 4096): value is string | null =>
  value === null || text(value, max)

/* ---------- raw preload shapes ---------- */

export interface RawTarget {
  id: string
  direction: 'minimum' | 'maximum'
  kind: string
  label: string
  actual: number | null
  target: number
  unit: 'milliseconds' | 'count_per_hour'
  status: 'met' | 'missed'
}

export interface RawCategory {
  category: string
  activeMs: number
}

export interface RawWindow {
  app: string
  title: string
  domain?: string | null
  minutes: number
  categoryId: string
  how?: CategoryHow
  private?: boolean
}

export interface RawCard {
  evidenceRevision?: string
  id: string
  startedAt: number
  endedAt: number
  activeMs: number
  applicationId: string
  displayName: string
  category: string
  projectId?: string | null
  evidenceIds?: string[]
  windows?: RawWindow[]
  rating?: CardRating | null
  categoryLocked?: boolean
  autoCategoryId?: string
  distractions?: { label: string; minutes: number }[]
  log?: { at: number | string; text: string }[]
}

export interface RawDay {
  from: number
  to: number
  timezone?: string
  coverage?: { status: 'complete' | 'partial' | 'unavailable'; basisPoints: number }
  totals: {
    activeMs: number
    focusedMs: number
    distractionMs: number
    switches: number
  }
  targets: RawTarget[]
  categories: RawCategory[]
  cards: RawCard[]
  gaps?: { source: string; reason: string }[]
  devices?: {
    id: string
    name: string
    kind?: 'desktop' | 'mac' | 'phone' | 'display'
    online?: boolean
    lastSeen?: number | string | null
    activeMinutes?: number
  }[]
  topApps?: { app: string; minutes: number; categoryId: string }[]
  review?: { activities?: number; awaitingClassification?: number }
  summary?: { text: string; highlights?: string[]; biggestTimeSink?: { label: string; minutes: number } | null }
}

export interface RawScreen {
  id?: string | null
  evidenceId?: string | null
  monitorId?: string
  displayId?: string
  monitorName?: string
  role?: MonitorRole
  capturedAt?: number | string | null
  observedAt?: number
  width?: number | null
  height?: number | null
  state?: EvidenceState
  reason?: string | null
}

export interface RawEvidence {
  screens?: RawScreen[]
  ocr?: {
    state: 'ready' | 'unavailable'
    text?: string | null
    engine?: string | null
    model?: string | null
    confidenceBasisPoints?: number | null
    reason?: string | null
  } | null
  foregroundOcr?: RawEvidence['ocr']
  input?: {
    state: 'ready' | 'unavailable'
    keyboard?: number | null
    mouse?: number | null
    source?: string | null
  } | null
  dictation?: {
    state: 'ready' | 'unavailable'
    text?: string | null
    source?: string | null
    reason?: string | null
  } | null
  context?: {
    browser?: {
      url?: string | null
      domain?: string | null
      title?: string | null
      audible?: boolean | null
      incognito?: boolean | null
      tabCount?: number | null
    } | null
    media?: {
      playing?: boolean
      player?: string | null
      title?: string | null
      source?: string | null
    } | null
    presence?: { status?: string; source?: string | null; reason?: string | null }[]
    focusedOutput?: string
    windowGeometry?: { x?: number | null; y?: number | null; width?: number | null; height?: number | null }
    classification?: {
      source?: string
      confidenceBasisPoints?: number | null
      sourceCategory?: string | null
      observationIds?: number[]
    }
  } | null
  gaps?: EvidenceGap[]
}

/* ---------- expected Electron preload ---------- */

export interface DayRequest {
  date: string
  fromMs: number
  toMs: number
}

export interface EvidenceRequest {
  date: string
  cardId: string
}

export interface ScreenshotRequest {
  date: string
  evidenceId: string
}

export interface ImagePayload {
  dataUrl: string
  width: number
  height: number
}

export type SummaryPeriod = 'week' | 'month' | 'year' | 'all'

export interface PeriodCategory { category: string; activeMs: number }

export interface PeriodTotals {
  activeMs: number
  focusedMs: number
  neutralMs: number
  distractedMs: number
  switches: number
  categories: PeriodCategory[]
  daysWithData: number
  switchesPerHour: number
  medianLongestFocusMs: number
}

export interface PeriodDay {
  date: string
  from: number
  to: number
  hours: number
  activeMs: number
  focusedMs: number
  neutralMs: number
  distractedMs: number
  categories: Record<string, number>
  hourlyFocusedMs: number[]
  longestFocusMs: number
  switches: number
  focusTargetMs: number
}

export interface PeriodApp {
  name: string
  kind: 'app' | 'site'
  activeMs: number
  share: number
  category: string
  categoryShare: number
}

export interface PeriodSummary {
  period: SummaryPeriod
  startDate: string
  endDate: string
  throughDate: string
  today: string
  days: PeriodDay[]
  totals: PeriodTotals
  previous: { startDate: string; endDate: string; totals: PeriodTotals } | null
  heatmap: { mode: 'sum' | 'average'; cells: number[][]; weekdayCount: number[] }
  apps: PeriodApp[]
  focusTargetMs: number
}

export interface VigilPreload {
  readPeriod(request: { period: SummaryPeriod; date: string }): Promise<unknown>
  readDay(request: DayRequest): Promise<RawDay>
  navigateDay(request: { date: string | null; direction: DayDirection }): Promise<{ date: string }>
  readEvidence(request: EvidenceRequest): Promise<RawEvidence>
  readScreenshot(request: ScreenshotRequest): Promise<ImagePayload>
  correctReview(request: ReviewCorrection): Promise<unknown>
  saveTargets(request: DaySummary['targets'] & { date: string }): Promise<DaySummary['targets']>
  setZoom(request: { zoom: TimelineZoom }): Promise<{ zoom: TimelineZoom }>
  exportPng(request: PngExportRequest): Promise<{ saved: boolean }>
}

export interface RendererBridge {
  getDay(date: string): Promise<DaySummary>
  getPeriod(period: SummaryPeriod, date: string): Promise<PeriodSummary>
  navigateDay(date: string | null, direction: DayDirection): Promise<string>
  getCardEvidence(date: string, cardId: string): Promise<CardEvidence>
  getScreenshot(date: string, evidenceId: string): Promise<ImagePayload>
  correctReview(correction: ReviewCorrection): Promise<unknown>
  saveTargets(targets: DaySummary['targets'] & { date: string }): Promise<DaySummary['targets']>
  setZoom(zoom: TimelineZoom): Promise<TimelineZoom>
  exportPng(request: PngExportRequest): Promise<{ saved: boolean }>
}

export type TrackingHealth = 'connected' | 'unavailable'

export interface ShellBridge {
  /** False in the browser tab: the browser owns minimise, maximise and close. */
  readonly windowControls: boolean
  trackingHealth(): Promise<TrackingHealth>
  minimizeWindow(): Promise<void>
  toggleMaximizeWindow(): Promise<boolean>
  closeWindow(): Promise<void>
}

interface ShellPreload {
  trackerStatus(): Promise<unknown>
  winMin(): Promise<unknown>
  winToggleMax(): Promise<unknown>
  winClose(): Promise<unknown>
}

function trackingHealth(value: unknown): TrackingHealth {
  return isObject(value) && value.connected === true ? 'connected' : 'unavailable'
}

export function connectShellBridge(preload: unknown): ShellBridge {
  if (!isObject(preload)) throw new RendererBridgeError('BRIDGE_UNAVAILABLE')
  if (typeof preload.trackerStatus !== 'function') {
    throw new RendererBridgeError('BRIDGE_UNAVAILABLE', 'The preload bridge is missing trackerStatus().')
  }
  const windowControls = ['winMin', 'winToggleMax', 'winClose'].every(method => typeof preload[method] === 'function')
  const api = preload as unknown as ShellPreload
  return Object.freeze({
    windowControls,
    async trackingHealth() { return trackingHealth(await api.trackerStatus()) },
    async minimizeWindow() { if (windowControls) await api.winMin() },
    async toggleMaximizeWindow() {
      if (!windowControls) return false
      const result = await api.winToggleMax()
      return isObject(result) && result.maximized === true
    },
    async closeWindow() { if (windowControls) await api.winClose() },
  })
}

/* ---------- system management ---------- */

export type CaptureKind = 'screen' | 'window' | 'idle' | 'network' | 'input'
export type CaptureState = 'stopped' | 'starting' | 'running' | 'pausing' | 'paused' | 'degraded' | 'failed' | 'unavailable'
export type ClassificationState = 'ready' | 'running' | 'waiting_capture' | 'paused_pressure'

export interface FocusProfile {
  id: string
  name: string
  emoji: string | null
}

export interface FocusSnapshot {
  state: {
    active: boolean
    profileId: string | null
    startedAt: number | null
    endsAt: number | null
  }
  profiles: FocusProfile[]
  friction: { mode: 'phrase' | 'hold' | 'none'; holdSeconds: number }
}

export interface StoragePolicy { retention_days: number; max_screenshot_bytes: number }
export interface StoragePurgeRequest { before_day: string | null }
export interface StoragePurgeResult extends StoragePurgeRequest { deleted_files: number; freed_bytes: number; updated_observations: number }
export interface StorageInfo {
  data_dir: string
  database_path: string
  screenshots_dir: string
  database_bytes: number
  screenshots_bytes: number
  screenshots_count: number
  screenshots_truncated: boolean
  retention_days: number
  max_screenshot_bytes: number
  observations_count: number
  journal_entries_count: number
}

export interface FocusChallenge { token: string; phrase: string }
export interface RunningApp {
  key: string
  displayName: string
  desktopMatched: boolean
}
export interface FocusHistoryEntry {
  type: string
  at: number | null
  startedAt: number | null
  endedAt: number | null
  profileId: string | null
  reason: string | null
  detail?: string | null
}
export interface FocusHistory { entries: FocusHistoryEntry[]; invalid: number }
export interface FocusIntervention {
  proc: string
  profile: string
  until: number | null
  mode: 'phrase' | 'hold' | 'none'
  holdSeconds: number
}

export interface CaptureSource {
  id: string
  kind: CaptureKind
  configured: boolean
  phase: 'stopped' | 'starting' | 'recording' | 'degraded' | 'paused'
  recording: boolean
  capabilities: string[]
  health: string | null
  contextAvailable: boolean | null
  lastGap: { reason: string; at: number } | null
}

export interface CaptureOnboarding {
  kind: CaptureKind
  readiness: 'ready' | 'unavailable' | 'unsupported'
  canSetup: boolean
  canStart: boolean
  canRestore: boolean
  sourceId: string | null
}

export interface CaptureStatus {
  statusNotice?: string
  controlScope?: 'screenshots_ocr_input'
  pending?: boolean
  available: boolean
  writable: boolean
  state: CaptureState
  recording: boolean
  paused: boolean
  mediaAdmissionClosed: boolean
  sources: CaptureSource[]
  onboarding: CaptureOnboarding[]
  session: { locked: boolean | null; sleeping: boolean; connected: boolean; fresh: boolean; loggedOut: boolean } | null
}

export interface ClassificationStatus {
  failedAttempts?: number
  failureTrackingSince?: string
  failureCountAvailable?: boolean
  pending: number
  failed: number
  abstained: number
  classified: number
  state: ClassificationState
  inFlight: number
  inFlightLimit: number
}

export interface GuardProfile {
  id: string
  name: string
  emoji?: string
  mode?: 'block' | 'allow'
  apps: { proc: string; mode: 'kill' | 'freeze' }[]
  sites: string[]
}
export interface GuardConfig {
  version: 1
  profiles: GuardProfile[]
  friction: { mode: 'phrase' | 'hold' | 'none'; holdSeconds: number }
  notifications: 'normal' | 'quiet'
  schedules: { id: string; profileId: string; days: number[]; start: string; end: string; enabled: boolean }[]
}

/** Bound the existing guard schema without dropping its persisted schedules. */
export function normalizeGuardConfig(value: unknown): GuardConfig {
  const fail = () => badResponse('Focus configuration is invalid or exceeds its limits')
  if (!isObject(value) || JSON.stringify(value).length > 65_536 || value.version !== 1
      || !Array.isArray(value.profiles) || value.profiles.length < 1 || value.profiles.length > 50
      || !isObject(value.friction) || !safeInt(value.friction.holdSeconds)
      || value.friction.holdSeconds < 5 || value.friction.holdSeconds > 600
      || !Array.isArray(value.schedules) || value.schedules.length > 100) fail()
  for (const profile of value.profiles as unknown[]) {
    if (!isObject(profile) || !text(profile.id, 64) || !text(profile.name, 120)
        || (profile.emoji !== undefined && (typeof profile.emoji !== 'string' || profile.emoji.length > 16))
        || !Array.isArray(profile.apps) || profile.apps.length > 500
        || !Array.isArray(profile.sites) || profile.sites.length > 500
        || profile.apps.some(app => !isObject(app) || !text(app.proc, 64))
        || profile.sites.some(site => !text(site, 253))) fail()
  }
  if (validateConfig(value).errors.length) fail()
  return structuredClone(value) as unknown as GuardConfig
}

export interface ModelConfig {
  configured?: boolean
  mode: 'rules_only' | 'auto' | 'local' | 'api' | 'subscription' | 'vision_http' | 'vision_command' | 'decision_router'
  vision_url: string | null
  vision_model: string | null
  api_provider: 'openai' | 'anthropic' | 'gemini' | 'openai_compat' | null
  api_url: string | null
  api_model: string | null
  has_api_key: boolean
  api_key_env: string | null
  subscription_cli: 'claude' | 'codex' | 'gemini' | null
  prompt_template: string | null
  schedule: { interval_minutes: number; idle_only: boolean; quiet_hours: { start_hour: number; end_hour: number } | null }
  quick_decider_enabled: boolean
  decider_url: string | null
  ocr_engine: 'auto' | 'none' | 'tesseract' | 'command'
  ocr_command: string[]
  vision_command: string[]
  timeout_seconds: number
}
export type ModelConfigWrite = ModelConfig & { api_key?: string }
export interface CatalogueModel {
  id: string; name: string; role: 'vision' | 'ocr' | 'decider'; provider: 'ollama' | 'hf_gguf' | 'native' | 'command' | 'decision_router'
  pull_id: string | null; min_ram_mb: number; min_vram_mb: number; size_gb: number; summary: string
  fit: 'recommended' | 'good' | 'tight' | 'limited' | 'too_large' | 'unsupported'; installed: boolean
}
export interface ModelHardware {
  hardware: { cpu_cores: number; ram_mb: number; os: string; arch: string; gpu_name: string | null; vram_mb: number | null; accelerator: string | null }
  recommended_id: string | null
  catalogue: CatalogueModel[]
}
export interface ModelDetection {
  models: { name: string; endpoint: string; provider: string; vision_capable: boolean; ocr_capable: boolean }[]
  decision_router_url: string | null
  subscription_clis?: { id: 'claude' | 'codex' | 'gemini'; installed: boolean; binary: string | null }[]
}
export interface ModelDownload {
  status: 'idle' | 'downloading' | 'done' | 'error'
  model: string | null; progress_pct: number | null; detail: string | null
}
export interface TaggingRule {
  id?: string | number; priority: number; match_app?: string | null; match_domain?: string | null; match_title?: string | null
  category: string[]; source?: 'user' | 'learned' | 'builtin'
}
export interface CategorySpec {
  id: string; name: string; kind: 'focus' | 'distraction' | 'neutral'
  color: 'blue' | 'green' | 'amber' | 'violet' | 'orange' | 'teal' | 'rose' | 'slate'
  description: string; daily_target_minutes: number | null
}
export type CheckinKind = 'pomodoro' | 'interval' | 'manual'
export interface CheckinWrite { id?: number; day: string; started_at_ms: number; ended_at_ms: number; interval_minutes: number; kind: CheckinKind; note: string; productivity: number }
export interface Checkin extends CheckinWrite { id: number; created_at_ms: number; updated_at_ms: number }
export type CheckinsRequest = { day: string; limit?: number } | { from: string; to: string; limit?: number }

export type JournalCadence = 'daily' | 'weekly' | 'monthly' | 'custom'
export type JournalFieldType = 'text' | 'textarea' | 'number' | 'rating' | 'slider' | 'boolean' | 'select' | 'multiselect'
/** One custom value: a scalar, text, or the chosen options of a multiselect. */
export type JournalValue = string | number | boolean | string[] | null
export interface JournalEntryWrite {
  day: string; mood: number | null; wins: string; friction: string; tomorrow: string; notes: string
  /** Optional on write (a legacy caller writes the default daily entry); always present on read. */
  template_id?: string; cadence?: JournalCadence; values?: Record<string, JournalValue>
}
export interface JournalEntry extends JournalEntryWrite {
  updated_at_ms: number; template_id: string; cadence: JournalCadence; values: Record<string, JournalValue>
}
export interface JournalListRequest { limit?: number; q?: string; cadence?: JournalCadence; template_id?: string }
export interface JournalField {
  id: string; label: string; type: JournalFieldType; placeholder: string | null
  min: number | null; max: number | null; step: number | null; unit: string | null; options: string[] | null
}
export interface JournalTemplate {
  id: string; name: string; cadence: JournalCadence; description: string; fields: JournalField[]; is_default: boolean; updated_at_ms: number
}
export type JournalTemplateWrite = Omit<JournalTemplate, 'updated_at_ms'> & { updated_at_ms?: number }

export interface SystemBridge {
  categoriesList(): Promise<{ categories: CategorySpec[] }>
  categoriesSave(value: { categories: CategorySpec[] }): Promise<{ categories: CategorySpec[] }>
  checkinsList(value: CheckinsRequest): Promise<{ checkins: Checkin[] }>
  checkinSave(value: CheckinWrite): Promise<{ checkin: Checkin }>
  checkinDelete(value: { id: number }): Promise<{ id: number; deleted: boolean }>
  journalRead(value: { day: string; template_id?: string }): Promise<JournalEntry>
  journalSave(value: JournalEntryWrite): Promise<JournalEntry>
  journalList(value: JournalListRequest): Promise<{ entries: JournalEntry[] }>
  journalTemplatesList(): Promise<{ templates: JournalTemplate[] }>
  journalTemplateSave(value: JournalTemplateWrite): Promise<{ templates: JournalTemplate[] }>
  journalTemplateDelete(value: { id: string }): Promise<{ templates: JournalTemplate[] }>
  modelsHardware(): Promise<ModelHardware>
  modelsDetect(): Promise<ModelDetection>
  modelsConfig(): Promise<ModelConfig>
  modelsSaveConfig(value: ModelConfigWrite): Promise<ModelConfig>
  modelsDownload(value: { provider: 'ollama'; model: string }): Promise<ModelDownload>
  modelsDownloadStatus(): Promise<ModelDownload>
  rulesList(): Promise<TaggingRule[]>
  rulesSave(value: TaggingRule[]): Promise<TaggingRule[]>
  getConfig(): Promise<GuardConfig>
  saveConfig(config: GuardConfig): Promise<void>
  getRunningApps?(): Promise<RunningApp[]>
  getFocus(): Promise<FocusSnapshot>
  startFocus(profileId: string, durationSec: number): Promise<void>
  beginFocusStop(): Promise<FocusChallenge>
  stopFocus(token: string, phrase: string, reason: string): Promise<void>
  requestPass(proc: string, token: string, phrase: string, reason: string): Promise<void>
  dismissIntervention(): Promise<void>
  onIntervention(listener: (value: FocusIntervention | null) => void): () => void
  getHistory(limit?: number): Promise<FocusHistory>
  getCapture(): Promise<CaptureStatus>
  startCapture(): Promise<CaptureStatus>
  stopCapture(): Promise<CaptureStatus>
  pauseCapture(): Promise<CaptureStatus>
  resumeCapture(): Promise<CaptureStatus>
  setupCaptureSource(kind: CaptureKind): Promise<CaptureStatus>
  revokeCaptureSource(kind: CaptureKind): Promise<CaptureStatus>
  getClassification(): Promise<ClassificationStatus>
  retryClassification(): Promise<ClassificationStatus>
  exportMarkdown(date: string): Promise<{ saved: boolean }>
  getStorageInfo?(): Promise<StorageInfo>
  saveStoragePolicy?(value: StoragePolicy): Promise<StoragePolicy>
  purgeScreenshots?(value: StoragePurgeRequest): Promise<StoragePurgeResult>
  getHealth(): Promise<{ tracker: TrackingHealth; daemon: string }>
  restartDaemon(): Promise<{ ok: boolean }>
}

interface SystemPreload {
  categoriesList(): Promise<unknown>
  categoriesSave(value: { categories: CategorySpec[] }): Promise<unknown>
  checkinsList(value: CheckinsRequest): Promise<unknown>
  checkinSave(value: CheckinWrite): Promise<unknown>
  checkinDelete(value: { id: number }): Promise<unknown>
  journalRead(value: { day: string; template_id?: string }): Promise<unknown>
  journalSave(value: JournalEntryWrite): Promise<unknown>
  journalList(value: JournalListRequest): Promise<unknown>
  journalTemplatesList(): Promise<unknown>
  journalTemplateSave(value: JournalTemplateWrite): Promise<unknown>
  journalTemplateDelete(value: { id: string }): Promise<unknown>
  modelsHardware(): Promise<unknown>
  modelsDetect(): Promise<unknown>
  modelsConfig(): Promise<unknown>
  modelsSaveConfig(value: ModelConfigWrite): Promise<unknown>
  modelsDownload(value: { provider: 'ollama'; model: string }): Promise<unknown>
  modelsDownloadStatus(): Promise<unknown>
  rulesList(): Promise<unknown>
  rulesSave(value: TaggingRule[]): Promise<unknown>
  saveConfig(config: GuardConfig): Promise<unknown>
  getState(): Promise<unknown>
  requestPs?(): Promise<unknown>
  start(profileId: string, durationSec: number): Promise<unknown>
  beginStop(): Promise<unknown>
  stop(token: string, phrase: string, reason: string): Promise<unknown>
  pass(request: { proc: string; durationSec: number; reason: string; frictionToken: string; typedPhrase: string }): Promise<unknown>
  popupDismiss(): Promise<unknown>
  onIntervention(listener: (value: unknown) => void): () => void
  history(options: { limit: number }): Promise<unknown>
  captureStatus(): Promise<unknown>
  captureStart(): Promise<unknown>
  captureStop(): Promise<unknown>
  capturePause(): Promise<unknown>
  captureResume(): Promise<unknown>
  captureSetupSource(kind: CaptureKind): Promise<unknown>
  captureRevokeSource(kind: CaptureKind): Promise<unknown>
  activityClassification(): Promise<unknown>
  activityRetryClassification(): Promise<unknown>
  saveActivityMarkdown(range: { from: number; to: number }): Promise<unknown>
  storageInfo?(): Promise<unknown>
  storageSavePolicy?(value: StoragePolicy): Promise<unknown>
  storagePurgeScreenshots?(value: StoragePurgeRequest): Promise<unknown>
  trackerStatus(): Promise<unknown>
  daemonStatus(): Promise<unknown>
  restartDaemon(): Promise<unknown>
}

const CAPTURE_KINDS = new Set<CaptureKind>(['screen', 'window', 'idle', 'network', 'input'])
const CAPTURE_STATES = new Set<CaptureState>(['stopped', 'starting', 'running', 'pausing', 'paused', 'degraded', 'failed', 'unavailable'])
const CAPTURE_PHASES = new Set(['stopped', 'starting', 'recording', 'degraded', 'paused'])
const CLASSIFICATION_STATES = new Set<ClassificationState>(['ready', 'running', 'waiting_capture', 'paused_pressure'])

function resultOk(value: unknown, method: string): void {
  if (!isObject(value) || value.ok !== true) {
    const details = isObject(value) && Array.isArray(value.errors)
      ? value.errors.filter(item => typeof item === 'string').join('. ')
      : ''
    badResponse(`${method} failed${details ? `: ${details}` : ''}`)
  }
}

function normalizeFocus(value: unknown): FocusSnapshot {
  if (!isObject(value)) badResponse('getState returned an invalid focus projection')
  const root = value as Record<string, unknown>
  if (!isObject(root.state) || !isObject(root.config) || !Array.isArray(root.config.profiles)) {
    badResponse('getState returned an invalid focus projection')
  }
  const rawState = root.state as Record<string, unknown>
  const rawConfig = root.config as Record<string, unknown>
  if (typeof rawState.active !== 'boolean') badResponse('focus state must declare active')
  const active = rawState.active as boolean
  const nullableTime = (item: unknown): number | null => item === undefined || item === null
    ? null
    : safeInt(item) ? item : badResponse('focus timestamps must be non-negative integers')
  const rawProfiles = rawConfig.profiles as unknown[]
  const profiles = rawProfiles.map((item: unknown): FocusProfile => {
    if (!isObject(item) || !text(item.id, 64) || !text(item.name, 120)) badResponse('focus profile is invalid')
    const row = item as Record<string, unknown>
    return { id: row.id as string, name: row.name as string, emoji: typeof row.emoji === 'string' && row.emoji.length <= 16 ? row.emoji : null }
  })
  if (profiles.length < 1 || profiles.length > 50 || new Set(profiles.map(item => item.id)).size !== profiles.length) {
    badResponse('focus profiles are invalid')
  }
  const rawFriction = isObject(rawConfig.friction) ? rawConfig.friction : {}
  const mode = ['phrase', 'hold', 'none'].includes(String(rawFriction.mode))
    ? rawFriction.mode as 'phrase' | 'hold' | 'none'
    : 'phrase'
  const holdSeconds = safeInt(rawFriction.holdSeconds) && rawFriction.holdSeconds <= 600 ? rawFriction.holdSeconds : 60
  const profileId = typeof rawState.profileId === 'string' ? rawState.profileId : null
  return {
    state: {
      active,
      profileId: active ? profileId : null,
      startedAt: active ? nullableTime(rawState.startedAt) : null,
      endsAt: active ? nullableTime(rawState.endsAt) : null,
    },
    profiles,
    friction: { mode, holdSeconds },
  }
}

function normalizeCapture(value: unknown): CaptureStatus {
  if (!isObject(value)) badResponse('captureStatus returned an invalid projection')
  const root = value as Record<string, unknown>
  if (typeof root.available !== 'boolean' || typeof root.state !== 'string'
      || !CAPTURE_STATES.has(root.state as CaptureState) || typeof root.recording !== 'boolean'
      || typeof root.paused !== 'boolean' || !Array.isArray(root.sources) || root.sources.length > 24
      || !Array.isArray(root.onboarding) || root.onboarding.length > 5) {
    badResponse('captureStatus returned an invalid projection')
  }
  const rawSources = root.sources as unknown[]
  const sources = rawSources.map((item: unknown): CaptureSource => {
    if (!isObject(item) || !text(item.id, 64) || !CAPTURE_KINDS.has(item.kind as CaptureKind)
        || typeof item.configured !== 'boolean' || !CAPTURE_PHASES.has(String(item.phase))
        || typeof item.recording !== 'boolean' || !Array.isArray(item.capabilities)
        || item.capabilities.some(capability => !text(capability, 64))) {
      badResponse('capture source is invalid')
    }
    const row = item as Record<string, unknown>
    let lastGap: CaptureSource['lastGap'] = null
    if (row.lastGap !== null && row.lastGap !== undefined) {
      if (!isObject(row.lastGap) || !text(row.lastGap.reason, 64) || !safeInt(row.lastGap.at)) badResponse('capture gap is invalid')
      const gap = row.lastGap as Record<string, unknown>
      lastGap = { reason: gap.reason as string, at: gap.at as number }
    }
    return {
      id: row.id as string,
      kind: row.kind as CaptureKind,
      configured: row.configured as boolean,
      phase: row.phase as CaptureSource['phase'],
      recording: row.recording as boolean,
      capabilities: row.capabilities as string[],
      health: row.health === null || row.health === undefined ? null : text(row.health, 64) ? row.health : badResponse('capture health is invalid'),
      contextAvailable: row.contextAvailable === null || row.contextAvailable === undefined
        ? null : typeof row.contextAvailable === 'boolean' ? row.contextAvailable : badResponse('capture context is invalid'),
      lastGap,
    }
  })
  const rawOnboarding = root.onboarding as unknown[]
  const onboarding = rawOnboarding.map((item: unknown): CaptureOnboarding => {
    if (!isObject(item) || !CAPTURE_KINDS.has(item.kind as CaptureKind)
        || !['ready', 'unavailable', 'unsupported'].includes(String(item.readiness))
        || typeof item.canSetup !== 'boolean' || typeof item.canStart !== 'boolean'
        || typeof item.canRestore !== 'boolean' || !(item.sourceId === null || text(item.sourceId, 64))) {
      badResponse('capture onboarding state is invalid')
    }
    return item as CaptureOnboarding
  })
  let session: CaptureStatus['session'] = null
  if (root.session !== null && root.session !== undefined) {
    const item = root.session
    if (!isObject(item) || !(item.locked === null || typeof item.locked === 'boolean')
        || typeof item.sleeping !== 'boolean' || typeof item.connected !== 'boolean'
        || typeof item.fresh !== 'boolean' || typeof item.loggedOut !== 'boolean') {
      badResponse('capture session is invalid')
    }
    session = item as unknown as NonNullable<CaptureStatus['session']>
  }
  return {
    statusNotice: text(root.statusNotice, 512) ? root.statusNotice : undefined,
    available: root.available as boolean,
    writable: root.writable !== false,
    controlScope: root.controlScope === 'screenshots_ocr_input' ? root.controlScope : undefined,
    pending: root.pending === true,
    state: root.state as CaptureState,
    recording: root.recording as boolean,
    paused: root.paused as boolean,
    mediaAdmissionClosed: root.mediaAdmissionClosed === true,
    sources,
    onboarding,
    session,
  }
}

function normalizeClassification(value: unknown): ClassificationStatus {
  if (!isObject(value) || !CLASSIFICATION_STATES.has(value.state as ClassificationState)
      || !['pending', 'failed', 'abstained', 'classified', 'inFlight', 'inFlightLimit']
        .every(key => safeInt(value[key]))) {
    badResponse('classification status is invalid')
  }
  if (value.failedAttempts !== undefined && !safeInt(value.failedAttempts)) badResponse('failure attempts are invalid')
  if (value.failureTrackingSince !== undefined && (typeof value.failureTrackingSince !== 'string' || !Number.isFinite(Date.parse(value.failureTrackingSince)))) badResponse('failure history start is invalid')
  if (value.failureCountAvailable !== undefined && typeof value.failureCountAvailable !== 'boolean') badResponse('failure count availability is invalid')
  return value as unknown as ClassificationStatus
}

function normalizeHistory(value: unknown): FocusHistory {
  if (!isObject(value)) badResponse('history returned an invalid projection')
  const root = value as Record<string, unknown>
  if (!Array.isArray(root.entries) || root.entries.length > 500 || !safeInt(root.invalid)) {
    badResponse('history returned an invalid projection')
  }
  const time = (item: unknown): number | null => safeInt(item) ? item : null
  const rawEntries = root.entries as unknown[]
  return {
    invalid: root.invalid as number,
    entries: rawEntries.map((item: unknown): FocusHistoryEntry => {
      if (!isObject(item) || !text(item.type, 64)) badResponse('history entry is invalid')
      const row = item as Record<string, unknown>
      return {
        type: row.type as string,
        at: time(row.at),
        startedAt: time(row.startedAt),
        endedAt: time(row.endedAt),
        profileId: typeof row.profileId === 'string' ? row.profileId.slice(0, 64) : null,
        reason: typeof row.reason === 'string' ? row.reason.slice(0, 300) : null,
        detail: typeof row.detail === 'string' ? row.detail.slice(0, 300) : null,
      }
    }),
  }
}

function normalizeRunningApps(value: unknown): RunningApp[] {
  if (!isObject(value) || !Array.isArray(value.rows)) return []
  const seen = new Set<string>()
  const out: RunningApp[] = []
  for (const item of value.rows as unknown[]) {
    if (!isObject(item) || !text(item.key, 64)) continue
    const key = (item.key as string).trim()
    const lower = key.toLowerCase()
    if (!key || seen.has(lower)) continue
    seen.add(lower)
    const displayName = text(item.displayName, 120) ? (item.displayName as string).trim() : key
    out.push({ key, displayName, desktopMatched: item.desktopMatched === true })
    if (out.length >= 200) break
  }
  return out.sort((a, b) => Number(b.desktopMatched) - Number(a.desktopMatched) || a.displayName.localeCompare(b.displayName))
}

function normalizeIntervention(value: unknown): FocusIntervention | null {
  if (value === null) return null
  if (!isObject(value) || !/^[A-Za-z0-9._+-]{1,64}$/.test(String(value.proc ?? ''))
      || !text(value.profile, 120) || !(value.until === null || safeInt(value.until))
      || !['phrase', 'hold', 'none'].includes(String(value.mode))
      || !safeInt(value.holdSeconds) || value.holdSeconds > 600) {
    badResponse('intervention returned an invalid projection')
  }
  return value as unknown as FocusIntervention
}

const SYSTEM_PRELOAD_METHODS = [
  'getState', 'start', 'beginStop', 'stop', 'pass', 'popupDismiss', 'onIntervention', 'history',
  'captureStatus', 'captureStart', 'captureStop', 'capturePause', 'captureResume',
  'captureSetupSource', 'captureRevokeSource', 'activityClassification',
  'activityRetryClassification', 'saveActivityMarkdown', 'trackerStatus',
  'daemonStatus', 'restartDaemon',
] as const

export function connectSystemBridge(preload: unknown): SystemBridge {
  if (!isObject(preload)) throw new RendererBridgeError('BRIDGE_UNAVAILABLE')
  for (const method of SYSTEM_PRELOAD_METHODS) {
    if (typeof preload[method] !== 'function') {
      throw new RendererBridgeError('BRIDGE_UNAVAILABLE', `The local app bridge is missing ${method}().`)
    }
  }
  const api = preload as unknown as SystemPreload
  const captureAction = async (action: () => Promise<unknown>) => {
    const value = await action()
    if (!isObject(value)) badResponse('capture action returned an invalid result')
    const result = value as Record<string, unknown>
    if (typeof result.ok !== 'boolean' || !('status' in result)) {
      badResponse('capture action returned an invalid result')
    }
    if (!result.ok) badResponse('capture action was not accepted')
    return normalizeCapture(result.status)
  }
  const result: SystemBridge = {
    async categoriesList() { return validateCategories(await api.categoriesList()) as { categories: CategorySpec[] } },
    async categoriesSave(value) { return validateCategories(await api.categoriesSave(validateCategories(value))) as { categories: CategorySpec[] } },
    async checkinsList(value) { return validateCheckinsList(await api.checkinsList(validateCheckinsList(value, true))) as { checkins: Checkin[] } },
    async checkinSave(value) { return validateCheckinSave(await api.checkinSave(validateCheckinSave(value)), true) as { checkin: Checkin } },
    async checkinDelete(value) { return validateCheckinDeleteResult(await api.checkinDelete(validateCheckinDelete(value))) as { id: number; deleted: boolean } },
    async journalRead(value) { return validateJournalEntry(await api.journalRead(validateJournalRead(value))) as JournalEntry },
    async journalSave(value) { return validateJournalEntry(await api.journalSave(validateJournalEntry(value, true))) as JournalEntry },
    async journalList(value) { return validateJournalList(await api.journalList(validateJournalListRequest(value))) as { entries: JournalEntry[] } },
    async journalTemplatesList() { return validateJournalTemplates(await api.journalTemplatesList()) as { templates: JournalTemplate[] } },
    async journalTemplateSave(value) { return validateJournalTemplates(await api.journalTemplateSave(validateJournalTemplate(value, true))) as { templates: JournalTemplate[] } },
    async journalTemplateDelete(value) { return validateJournalTemplates(await api.journalTemplateDelete(validateJournalTemplateDelete(value))) as { templates: JournalTemplate[] } },
    async modelsHardware() { return validateModelHardware(await api.modelsHardware()) as ModelHardware },
    async modelsDetect() { return validateModelDetection(await api.modelsDetect()) as ModelDetection },
    async modelsConfig() { return validateModelConfig(await api.modelsConfig()) as ModelConfig },
    async modelsSaveConfig(value) { const { configured: _configured, ...write } = value; return validateModelConfig(await api.modelsSaveConfig(validateModelConfig(write, true))) as ModelConfig },
    async modelsDownload(value) { return validateModelDownload(await api.modelsDownload(validateModelDownloadRequest(value))) as ModelDownload },
    async modelsDownloadStatus() { return validateModelDownload(await api.modelsDownloadStatus()) as ModelDownload },
    async rulesList() { return validateRules(await api.rulesList()) as TaggingRule[] },
    async rulesSave(value) { return validateRules(await api.rulesSave(validateRules(value))) as TaggingRule[] },
    async getConfig() {
      const snapshot = await api.getState()
      if (!isObject(snapshot)) badResponse('getState returned an invalid configuration')
      return normalizeGuardConfig(snapshot.config)
    },
    async getRunningApps() {
      if (typeof api.requestPs === 'function') {
        const ps = await api.requestPs()
        const rows = normalizeRunningApps(ps)
        if (rows.length) return rows
      }
      const snapshot = await api.getState()
      return isObject(snapshot) ? normalizeRunningApps(snapshot.ps) : []
    },
    async saveConfig(config: GuardConfig) {
      let checked: GuardConfig
      try { checked = normalizeGuardConfig(config) }
      catch { invalid('Focus configuration is invalid or exceeds its limits') }
      if (typeof api.saveConfig !== 'function') throw new RendererBridgeError('BRIDGE_UNAVAILABLE', 'Configuration saving is unavailable')
      resultOk(await api.saveConfig(checked!), 'saveConfig')
    },
    async getFocus() { return normalizeFocus(await api.getState()) },
    async startFocus(profileId: string, durationSec: number) {
      if (!text(profileId, 64) || !Number.isSafeInteger(durationSec)
          || durationSec < 60 || durationSec > 7 * DAY_MS / 1000) invalid('focus request is invalid')
      resultOk(await api.start(profileId, durationSec), 'startFocus')
    },
    async beginFocusStop() {
      const value = await api.beginStop()
      if (!isObject(value) || !text(value.token, 256) || typeof value.phrase !== 'string' || value.phrase.length > 256) {
        badResponse('beginStop returned an invalid challenge')
      }
      const result = value as Record<string, unknown>
      return { token: result.token as string, phrase: result.phrase as string }
    },
    async stopFocus(token: string, phrase: string, reason: string) {
      if (!text(token, 256) || typeof phrase !== 'string' || phrase.length > 256 || reason.trim().length < 4 || reason.length > 300) {
        invalid('focus stop needs the challenge and a reason')
      }
      resultOk(await api.stop(token, phrase, reason.trim()), 'stopFocus')
    },
    async requestPass(proc: string, token: string, phrase: string, reason: string) {
      if (!/^[A-Za-z0-9._+-]{1,64}$/.test(proc) || !text(token, 256)
          || typeof phrase !== 'string' || phrase.length > 256
          || reason.trim().length < 4 || reason.length > 300) {
        invalid('pass needs an application, challenge and reason')
      }
      resultOk(await api.pass({
        proc, durationSec: 300, reason: reason.trim(), frictionToken: token, typedPhrase: phrase,
      }), 'requestPass')
    },
    async dismissIntervention() { await api.popupDismiss() },
    onIntervention(listener: (value: FocusIntervention | null) => void) {
      if (typeof listener !== 'function') invalid('intervention listener is required')
      const unsubscribe = api.onIntervention(value => listener(normalizeIntervention(value)))
      if (typeof unsubscribe !== 'function') badResponse('onIntervention must return an unsubscribe function')
      return unsubscribe
    },
    async getHistory(limit = 50) {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) invalid('history limit must be from 1 to 500')
      return normalizeHistory(await api.history({ limit }))
    },
    async getCapture() { return normalizeCapture(await api.captureStatus()) },
    async startCapture() { return captureAction(() => api.captureStart()) },
    async stopCapture() { return captureAction(() => api.captureStop()) },
    async pauseCapture() { return captureAction(() => api.capturePause()) },
    async resumeCapture() { return captureAction(() => api.captureResume()) },
    async setupCaptureSource(kind: CaptureKind) {
      if (!CAPTURE_KINDS.has(kind)) invalid('capture source kind is invalid')
      return captureAction(() => api.captureSetupSource(kind))
    },
    async revokeCaptureSource(kind: CaptureKind) {
      if (!CAPTURE_KINDS.has(kind)) invalid('capture source kind is invalid')
      return captureAction(() => api.captureRevokeSource(kind))
    },
    async getClassification() { return normalizeClassification(await api.activityClassification()) },
    async retryClassification() {
      return normalizeClassification(await api.activityRetryClassification())
    },
    async exportMarkdown(date: string) {
      const { fromMs, toMs } = civilDay(date)
      const value = await api.saveActivityMarkdown({ from: fromMs, to: toMs })
      if (!isObject(value)) badResponse('saveActivityMarkdown returned an invalid result')
      const result = value as Record<string, unknown>
      if (typeof result.saved !== 'boolean') badResponse('saveActivityMarkdown returned an invalid result')
      return { saved: result.saved as boolean }
    },
    async getStorageInfo() {
      if (typeof api.storageInfo !== 'function') throw new RendererBridgeError('BRIDGE_UNAVAILABLE')
      const raw = await api.storageInfo()
      if (!isObject(raw) || typeof raw.data_dir !== 'string' || typeof raw.database_bytes !== 'number') {
        badResponse('storageInfo returned an invalid result')
      }
      return raw as unknown as StorageInfo
    },
    async saveStoragePolicy(value) {
      validateStoragePolicy(value)
      if (!api.storageSavePolicy) throw new RendererBridgeError('BRIDGE_UNAVAILABLE')
      return validateStoragePolicy(await api.storageSavePolicy(value)) as StoragePolicy
    },
    async purgeScreenshots(value) {
      validateStoragePurgeRequest(value)
      if (!api.storagePurgeScreenshots) throw new RendererBridgeError('BRIDGE_UNAVAILABLE')
      const result = validateStoragePurgeResult(await api.storagePurgeScreenshots(value)) as StoragePurgeResult
      if (result.before_day !== value.before_day) badResponse('purgeScreenshots returned an invalid date')
      return result
    },
    async getHealth() {
      const [tracker, daemon] = await Promise.all([api.trackerStatus(), api.daemonStatus()])
      if (!isObject(daemon)) badResponse('daemonStatus returned an invalid result')
      const result = daemon as Record<string, unknown>
      if (typeof result.status !== 'string' || result.status.length > 64) badResponse('daemonStatus returned an invalid result')
      return { tracker: trackingHealth(tracker), daemon: result.status as string }
    },
    async restartDaemon() {
      const value = await api.restartDaemon()
      if (!isObject(value)) badResponse('restartDaemon returned an invalid result')
      const result = value as Record<string, unknown>
      if (typeof result.ok !== 'boolean') badResponse('restartDaemon returned an invalid result')
      return { ok: result.ok as boolean }
    },
  }
  return Object.freeze(result)
}

const PRELOAD_METHODS = [
  'readDay',
  'readPeriod',
  'navigateDay',
  'readEvidence',
  'readScreenshot',
  'correctReview',
  'saveTargets',
  'setZoom',
  'exportPng',
] as const

/** The exact preload surface this renderer expects. No method is optional. */
export function connectRendererBridge(preload: unknown): RendererBridge {
  if (!isObject(preload)) {
    throw new RendererBridgeError(
      'BRIDGE_UNAVAILABLE',
      'The local app bridge is not available.',
    )
  }
  for (const method of PRELOAD_METHODS) {
    if (typeof preload[method] !== 'function') {
      throw new RendererBridgeError(
        'BRIDGE_UNAVAILABLE',
        `The local app bridge is missing ${method}().`,
      )
    }
  }
  const api = preload as unknown as VigilPreload
  return Object.freeze({
    async getDay(date: string): Promise<DaySummary> {
      const range = civilDay(date)
      const raw = await api.readDay({ date, ...range })
      if (!isObject(raw) || raw.from !== range.fromMs || raw.to !== range.toMs) {
        badResponse('readDay must return the requested 00:00–24:00 civil day')
      }
      return normalizeDay(raw, date)
    },
    async getPeriod(period: SummaryPeriod, date: string): Promise<PeriodSummary> {
      if (!['week', 'month', 'year', 'all'].includes(period) || !isDate(date)) invalid('a period needs week, month, year or all and a date')
      return normalizePeriod(await api.readPeriod({ period, date }), period)
    },
    async navigateDay(date: string | null, direction: DayDirection): Promise<string> {
      if (![-1, 0, 1].includes(direction)) invalid('direction must be -1, 0 or 1')
      if (direction !== 0 && !DATE.test(date ?? '')) invalid('date is required for that move')
      const answer = await api.navigateDay({ date, direction })
      if (!isObject(answer) || !isDate(answer.date)) badResponse('navigateDay must return a date')
      return answer.date
    },
    async getCardEvidence(date: string, cardId: string): Promise<CardEvidence> {
      if (!isDate(date) || !text(cardId, 512)) invalid('evidence needs a date and card id')
      return normalizeEvidence(await api.readEvidence({ date, cardId }))
    },
    async getScreenshot(date: string, evidenceId: string): Promise<ImagePayload> {
      if (!isDate(date) || !text(evidenceId, 512)) invalid('screenshot needs a date and evidence id')
      const value = await api.readScreenshot({ date, evidenceId })
      if (!isObject(value) || typeof value.dataUrl !== 'string'
          || !IMAGE_DATA_URL.test(value.dataUrl) || value.dataUrl.length > 24_000_000
          || !isPositiveInt(value.width) || !isPositiveInt(value.height)) {
        badResponse('readScreenshot must return a bounded image data URL and size')
      }
      return { dataUrl: value.dataUrl, width: value.width, height: value.height }
    },
    async correctReview(correction: ReviewCorrection): Promise<unknown> {
      validateCorrection(correction)
      return api.correctReview(correction)
    },
    async saveTargets(targets: DaySummary['targets'] & { date: string }): Promise<DaySummary['targets']> {
      validateTargets(targets)
      if (!isDate(targets.date)) invalid('targets need the selected date')
      const saved = await api.saveTargets(targets)
      validateTargets(saved)
      return saved
    },
    async setZoom(zoom: TimelineZoom): Promise<TimelineZoom> {
      if (![1, 2, 4, 24].includes(zoom)) invalid('zoom must be 1, 2, 4 or 24')
      const saved = await api.setZoom({ zoom })
      if (!isObject(saved) || ![1, 2, 4, 24].includes(saved.zoom as number)) {
        badResponse('setZoom must return 1, 2 or 4')
      }
      return saved.zoom as TimelineZoom
    },
    async exportPng(request: PngExportRequest): Promise<{ saved: boolean }> {
      if (!isDate(request.date) || request.width !== 1200 || request.height !== 2048
          || typeof request.dataUrl !== 'string' || !PNG_DATA_URL.test(request.dataUrl)
          || request.dataUrl.length > 12_000_000) invalid('exportPng needs a 1200×2048 PNG')
      const result = await api.exportPng(request)
      if (!isObject(result) || typeof result.saved !== 'boolean') {
        badResponse('exportPng must return { saved: boolean }')
      }
      return { saved: result.saved }
    },
  })
}

/* ---------- civil dates ---------- */

function isPositiveInt(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) > 0
}

export function isDate(value: unknown): value is string {
  return typeof value === 'string' && DATE.test(value)
}

function parseDate(date: string): Date {
  if (!isDate(date)) invalid('date must be YYYY-MM-DD')
  const [, year, month, day] = DATE.exec(date)!
  const value = new Date(Number(year), Number(month) - 1, Number(day))
  if (value.getFullYear() !== Number(year) || value.getMonth() !== Number(month) - 1
      || value.getDate() !== Number(day)) invalid('date is not a real civil day')
  return value
}

/** Selected local civil day, exactly midnight to the next local midnight (DST aware). */
export function civilDay(date: string): { fromMs: number; toMs: number } {
  const from = parseDate(date)
  const to = new Date(from.getFullYear(), from.getMonth(), from.getDate() + 1)
  return { fromMs: from.getTime(), toMs: to.getTime() }
}

export function localTimezone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'local'
}

export function localToday(now = new Date()): string {
  const value = new Date(now)
  return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`
}

/* ---------- normalisation ---------- */

export const CATEGORY_META: Record<string, { name: string; kind: CategoryKind; color: string }> = {
  focused_work: { name: 'Focused work', kind: 'focus', color: 'blue' },
  useful_communication: { name: 'Communication', kind: 'neutral', color: 'aqua' },
  administration: { name: 'Administration', kind: 'neutral', color: 'amber' },
  break: { name: 'Break', kind: 'neutral', color: 'magenta' },
  personal: { name: 'Personal', kind: 'neutral', color: 'violet' },
  distraction: { name: 'Distraction', kind: 'distraction', color: 'orange' },
  unclassified: { name: 'Unclassified', kind: 'neutral', color: 'slate' },
}

const minutes = (milliseconds: number): number => Math.max(0, Math.round(milliseconds / 60_000))

function iso(value: number | string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? badResponse('invalid timestamp') : date.toISOString()
}

function normalizeCategory(value: RawCategory): DayCategory {
  if (!isObject(value) || !text(value.category, 64) || !safeInt(value.activeMs)) {
    badResponse('each category needs a name and activeMs')
  }
  const known = CATEGORY_META[value.category]
  return {
    id: value.category,
    name: known?.name ?? value.category.replaceAll('_', ' '),
    kind: known?.kind ?? 'neutral',
    color: known?.color ?? 'slate',
    minutes: minutes(value.activeMs),
  }
}

function normalizeTargets(raw: RawTarget[]): DaySummary['targets'] {
  let focusHours = 0
  let distractionBudgetMinutes = 0
  for (const target of raw) {
    if (!isObject(target) || target.unit !== 'milliseconds' || !safeInt(target.target)) continue
    if (target.direction === 'minimum' && target.kind === 'category_minutes'
        && /focus/i.test(target.label)) {
      focusHours = Math.round((target.target / 3_600_000) * 10) / 10
    }
    if (target.direction === 'maximum' && /distract/i.test(target.label)) {
      distractionBudgetMinutes = minutes(target.target)
    }
  }
  return { focusHours, distractionBudgetMinutes }
}

function normalizeWindow(value: RawWindow): TimelineWindow {
  if (!isObject(value) || !text(value.app, 255) || !text(value.title, 4096)
      || !text(value.categoryId, 64) || !safeInt(value.minutes)) {
    badResponse('each window needs app, title, category and minutes')
  }
  return {
    app: value.app,
    title: value.title,
    domain: nullableText(value.domain, 253) ? value.domain : null,
    minutes: value.minutes,
    categoryId: value.categoryId,
    how: (['rule', 'ai', 'local', 'you', 'none'] as const).includes(value.how as CategoryHow)
      ? (value.how as CategoryHow) : 'none',
    private: value.private === true,
  }
}

export function emptyEvidence(): CardEvidence {
  return {
    screens: [],
    ocr: unavailableOcr('No OCR record supplied.'),
    foregroundOcr: null,
    input: null,
    dictation: null,
    context: null,
    gaps: [],
  }
}

function unavailableOcr(reason: string): OcrEvidence {
  return {
    state: 'unavailable',
    text: null,
    engine: null,
    model: null,
    confidenceBasisPoints: null,
    reason,
  }
}

function normalizeCard(value: RawCard): TimelineItem {
  if (!isObject(value) || !text(value.id, 512) || !safeInt(value.startedAt)
      || !safeInt(value.endedAt) || value.endedAt <= value.startedAt
      || !text(value.displayName, 255) || !text(value.category, 64)) {
    badResponse('each timeline card needs id, interval, title and category')
  }
  const windows = Array.isArray(value.windows) ? value.windows.map(normalizeWindow) : []
  const log = Array.isArray(value.log)
    ? value.log.filter(row => isObject(row) && text(row.text, 4096))
      .map(row => ({ at: iso(row.at as number | string), text: row.text as string }))
    : []
  return {
    id: value.id,
    start: iso(value.startedAt),
    end: iso(value.endedAt),
    device: 'This device',
    categoryId: value.category,
    title: value.displayName,
    summary: null,
    windows,
    rating: (['focused', 'neutral', 'distracted'] as const).includes(value.rating as CardRating)
      ? (value.rating as CardRating) : null,
    categoryLocked: value.categoryLocked === true,
    autoCategoryId: text(value.autoCategoryId, 64) ? value.autoCategoryId : value.category,
    evidenceRevision: text(value.evidenceRevision, 128) ? value.evidenceRevision : undefined,
    hasScreenshot: Array.isArray(value.evidenceIds)
      && value.evidenceIds.some(id => text(id, 512)),
    distractions: Array.isArray(value.distractions) ? value.distractions : [],
    log,
    evidence: emptyEvidence(),
  }
}

function normalizeDevice(value: NonNullable<RawDay['devices']>[number]) {
  if (!isObject(value) || !text(value.id, 128) || !text(value.name, 128)) {
    badResponse('each device needs id and name')
  }
  return {
    id: value.id,
    name: value.name,
    kind: (['desktop', 'mac', 'phone', 'display'] as const).includes(value.kind as 'desktop')
      ? value.kind as 'desktop' | 'mac' | 'phone' | 'display' : 'desktop' as const,
    online: value.online !== false,
    lastSeen: value.lastSeen === null || value.lastSeen === undefined
      ? null : iso(value.lastSeen as number | string),
    activeMinutes: safeInt(value.activeMinutes) ? value.activeMinutes : 0,
  }
}

function buildReview(day: Omit<DaySummary, 'review' | 'summary'>, raw: RawDay): DaySummary['review'] {
  const unclassified = day.categories.find(category => category.id === 'unclassified')?.minutes ?? 0
  const remaining = day.targets.distractionBudgetMinutes - day.totals.distractionMinutes
  const focusPercent = day.targets.focusHours > 0
    ? Math.round((day.totals.focusMinutes / (day.targets.focusHours * 60)) * 100) : null
  const cards = [
    {
      id: 'focused' as const,
      label: 'Focused',
      minutes: day.totals.focusMinutes,
      detail: focusPercent === null ? 'No target set' : `${focusPercent}% of target`,
    },
    {
      id: 'neutral' as const,
      label: 'Neutral',
      minutes: day.totals.neutralMinutes,
      detail: unclassified ? `${unclassified}m unclassified` : (raw.review?.awaitingClassification ?? 0) > 0 ? '<1m unclassified' : 'All time classified',
    },
    {
      id: 'distracted' as const,
      label: 'Distracted',
      minutes: day.totals.distractionMinutes,
      detail: remaining < 0 ? `${-remaining}m over budget` : `${remaining}m budget left`,
    },
  ]
  return {
    cards,
    activities: raw.review?.activities ?? day.timeline.length,
    awaitingClassification: raw.review?.awaitingClassification
      ?? raw.cards.filter(card => card.category === 'unclassified').length,
  }
}

function buildSummary(day: Omit<DaySummary, 'review' | 'summary'>, raw: RawDay) {
  if (raw.summary && text(raw.summary.text, 8192)) {
    return {
      text: raw.summary.text,
      highlights: Array.isArray(raw.summary.highlights)
        ? raw.summary.highlights.filter(row => text(row, 512)).slice(0, 3) : [],
      biggestTimeSink: raw.summary.biggestTimeSink ?? null,
    }
  }
  const top = [...day.categories].sort((left, right) => right.minutes - left.minutes)[0]
  const highlights = day.categories.filter(category => category.minutes > 0)
    .sort((left, right) => right.minutes - left.minutes).slice(0, 3)
    .map(category => `${category.name}: ${category.minutes}m`)
  return {
    text: `Observed ${day.totals.activeMinutes}m of activity: ${day.totals.focusMinutes}m focused, `
      + `${day.totals.distractionMinutes}m distracted and ${day.totals.neutralMinutes}m neutral.`,
    highlights,
    biggestTimeSink: top ? { label: top.name, minutes: top.minutes } : null,
  }
}

export function normalizeDay(raw: RawDay, date: string): DaySummary {
  parseDate(date)
  if (!isObject(raw) || !safeInt(raw.from) || !safeInt(raw.to) || raw.to <= raw.from
      || !isObject(raw.totals) || !safeInt(raw.totals.activeMs)
      || !safeInt(raw.totals.focusedMs) || !safeInt(raw.totals.distractionMs)
      || !safeInt(raw.totals.switches) || !Array.isArray(raw.categories)
      || !Array.isArray(raw.cards) || !Array.isArray(raw.targets)) {
    badResponse('readDay returned an invalid day')
  }
  if (raw.totals.focusedMs + raw.totals.distractionMs > raw.totals.activeMs) {
    badResponse('focused and distracted time exceed observed time')
  }
  const categories = raw.categories.map(normalizeCategory)
  if (raw.categories.reduce((sum, category) => sum + category.activeMs, 0) !== raw.totals.activeMs) {
    badResponse('category durations do not sum to observed time')
  }
  // Allocate rounded minutes once so the legend, review and total always add up.
  const whole = raw.categories.map(category => Math.floor(category.activeMs / 60_000))
  const order = raw.categories.map((category, index) => ({ index, fraction: category.activeMs % 60_000 }))
    .sort((left, right) => right.fraction - left.fraction || left.index - right.index)
  const extra = minutes(raw.totals.activeMs) - whole.reduce((sum, value) => sum + value, 0)
  for (let index = 0; index < extra; index++) whole[order[index].index]++
  categories.forEach((category, index) => { category.minutes = whole[index] })
  const timeline = raw.cards.map(normalizeCard)
    .sort((left, right) => right.start.localeCompare(left.start))
  const totals = {
    activeMinutes: minutes(raw.totals.activeMs),
    focusMinutes: categories.filter(category => category.kind === 'focus').reduce((sum, category) => sum + category.minutes, 0),
    distractionMinutes: categories.filter(category => category.kind === 'distraction').reduce((sum, category) => sum + category.minutes, 0),
    neutralMinutes: categories.filter(category => category.kind === 'neutral').reduce((sum, category) => sum + category.minutes, 0),
    contextSwitches: raw.totals.switches,
  }
  const topApps = Array.isArray(raw.topApps)
    ? raw.topApps.filter(row => isObject(row) && text(row.app, 255) && safeInt(row.minutes)
      && text(row.categoryId, 64))
    : (() => {
      const apps = new Map<string, { app: string; minutes: number; categoryId: string }>()
      for (const window of timeline.flatMap(card => card.windows)) {
        const previous = apps.get(window.app)
        apps.set(window.app, {
          app: window.app,
          minutes: (previous?.minutes ?? 0) + window.minutes,
          categoryId: previous?.categoryId ?? window.categoryId,
        })
      }
      return [...apps.values()].sort((left, right) => right.minutes - left.minutes)
    })()
  const devices = Array.isArray(raw.devices) && raw.devices.length
    ? raw.devices.map(normalizeDevice)
    : [{ id: 'this-device', name: 'This device', kind: 'desktop' as const, online: true, lastSeen: null, activeMinutes: totals.activeMinutes }]
  const base: Omit<DaySummary, 'review' | 'summary'> = {
    date,
    fromMs: raw.from,
    toMs: raw.to,
    timezone: text(raw.timezone, 128) ? raw.timezone : localTimezone(),
    devices,
    totals,
    targets: normalizeTargets(raw.targets),
    categories,
    timeline,
    topApps: topApps.slice(0, 6),
    summaryStatus: 'fresh',
    summaryUpdatedAt: null,
    coverage: {
      status: (['complete', 'partial', 'unavailable'] as const).includes(raw.coverage?.status as 'complete')
        ? raw.coverage!.status : 'partial',
      basisPoints: safeInt(raw.coverage?.basisPoints) ? raw.coverage!.basisPoints : 0,
    },
  }
  return { ...base, review: buildReview(base, raw), summary: buildSummary(base, raw) }
}

function normalizeScreen(value: RawScreen, index: number): ScreenEvidence {
  if (!isObject(value)) badResponse('each screen must be an object')
  const role: MonitorRole = value.role === 'primary' || value.role === 'secondary'
    ? value.role : index === 0 ? 'primary' : index === 1 ? 'secondary' : 'additional'
  const state: EvidenceState = value.state === 'ready' || value.state === 'missing'
    ? value.state : 'unavailable'
  return {
    id: state === 'ready' && text(value.id ?? value.evidenceId, 512)
      ? (value.id ?? value.evidenceId) as string : null,
    monitorId: text(value.monitorId, 128) ? value.monitorId
      : text(value.displayId, 128) ? value.displayId : role,
    monitorName: text(value.monitorName, 255) ? value.monitorName
      : role === 'primary' ? 'Primary display' : role === 'secondary' ? 'Second display' : 'Display',
    role,
    capturedAt: value.capturedAt === null || value.capturedAt === undefined
      ? value.observedAt !== undefined ? iso(value.observedAt) : null
      : iso(value.capturedAt),
    width: isPositiveInt(value.width) ? value.width : null,
    height: isPositiveInt(value.height) ? value.height : null,
    state,
    reason: state === 'ready' ? null
      : text(value.reason, 512) ? value.reason : 'Capture unavailable for this display.',
  }
}

function withBothMonitors(screens: ScreenEvidence[]): ScreenEvidence[] {
  const composite = screens.find(screen => screen.monitorId === 'all-displays-composite')
  if (composite) return [{ ...composite, role: 'primary' }]
  const missing = (role: 'primary' | 'secondary'): ScreenEvidence => ({
    id: null,
    monitorId: role,
    monitorName: role === 'primary' ? 'Primary display' : 'Second display',
    role,
    capturedAt: null,
    width: null,
    height: null,
    state: 'missing',
    reason: 'No capture supplied for this display.',
  })
  const primarySource = screens.find(screen => screen.role === 'primary') ?? screens[0]
  const secondarySource = screens.find(screen => screen.role === 'secondary' && screen !== primarySource)
    ?? screens.find(screen => screen !== primarySource)
  const primary = primarySource
    ? { ...primarySource, role: 'primary' as const } : missing('primary')
  const secondary = secondarySource
    ? { ...secondarySource, role: 'secondary' as const } : missing('secondary')
  const rest = screens
    .filter(screen => screen !== primarySource && screen !== secondarySource)
    .map(screen => ({ ...screen, role: 'additional' as const }))
  return [primary, secondary, ...rest]
}

export function normalizeEvidence(raw: RawEvidence): CardEvidence {
  if (!isObject(raw)) badResponse('readEvidence returned an invalid record')
  const screens = Array.isArray(raw.screens) ? raw.screens.map(normalizeScreen) : []
  const ocr = raw.ocr && isObject(raw.ocr)
    ? raw.ocr.state === 'ready' && text(raw.ocr.text, 12_000)
      ? {
        state: 'ready' as const,
        text: raw.ocr.text,
        engine: text(raw.ocr.engine, 255) ? raw.ocr.engine : null,
        model: text(raw.ocr.model, 255) ? raw.ocr.model : null,
        confidenceBasisPoints: safeInt(raw.ocr.confidenceBasisPoints)
          && raw.ocr.confidenceBasisPoints <= 10_000 ? raw.ocr.confidenceBasisPoints : null,
        reason: null,
      }
      : unavailableOcr(text(raw.ocr.reason, 512) ? raw.ocr.reason : 'OCR not available for this block.')
    : unavailableOcr('No OCR record supplied.')
  const foregroundOcr = raw.foregroundOcr && isObject(raw.foregroundOcr)
    ? raw.foregroundOcr.state === 'ready' && text(raw.foregroundOcr.text, 12_000)
      ? {
        state: 'ready' as const,
        text: raw.foregroundOcr.text,
        engine: text(raw.foregroundOcr.engine, 255) ? raw.foregroundOcr.engine : null,
        model: text(raw.foregroundOcr.model, 255) ? raw.foregroundOcr.model : null,
        confidenceBasisPoints: safeInt(raw.foregroundOcr.confidenceBasisPoints)
          && raw.foregroundOcr.confidenceBasisPoints <= 10_000
          ? raw.foregroundOcr.confidenceBasisPoints : null,
        reason: null,
      }
      : unavailableOcr(text(raw.foregroundOcr.reason, 512)
        ? raw.foregroundOcr.reason : 'Focused window OCR is not available for this block.')
    : null
  const input: InputEvidence | null = raw.input && isObject(raw.input)
    ? {
      state: raw.input.state === 'ready' ? 'ready' : 'unavailable',
      keyboard: safeInt(raw.input.keyboard) ? raw.input.keyboard : null,
      mouse: safeInt(raw.input.mouse) ? raw.input.mouse : null,
      source: text(raw.input.source, 255) ? raw.input.source : null,
    }
    : null
  const dictation: DictationEvidence | null = raw.dictation && isObject(raw.dictation)
    ? {
      state: raw.dictation.state === 'ready' && text(raw.dictation.text, 12_000) ? 'ready' : 'unavailable',
      text: raw.dictation.state === 'ready' && text(raw.dictation.text, 12_000) ? raw.dictation.text : null,
      source: text(raw.dictation.source, 255) ? raw.dictation.source : null,
      reason: text(raw.dictation.reason, 512) ? raw.dictation.reason : null,
    }
    : null
  const gaps = Array.isArray(raw.gaps)
    ? raw.gaps.filter(gap => isObject(gap) && text(gap.source, 255) && text(gap.reason, 64))
    : []
  const context = normalizeContextEvidence(raw.context)
  return { screens: withBothMonitors(screens), ocr, foregroundOcr, input, dictation, context, gaps }
}

function normalizeContextEvidence(value: RawEvidence['context']): CardEvidence['context'] {
  if (!value || !isObject(value)) return null
  const browser = value.browser && isObject(value.browser) ? {
    url: nullableText(value.browser.url, 2048) ? value.browser.url ?? null : null,
    domain: nullableText(value.browser.domain, 255) ? value.browser.domain ?? null : null,
    title: nullableText(value.browser.title, 255) ? value.browser.title ?? null : null,
    audible: typeof value.browser.audible === 'boolean' ? value.browser.audible : null,
    incognito: typeof value.browser.incognito === 'boolean' ? value.browser.incognito : null,
    tabCount: safeInt(value.browser.tabCount) && value.browser.tabCount <= 10_000
      ? value.browser.tabCount : null,
  } : null
  const media = value.media && isObject(value.media) ? {
    playing: value.media.playing === true,
    player: nullableText(value.media.player, 255) ? value.media.player ?? null : null,
    title: nullableText(value.media.title, 512) ? value.media.title ?? null : null,
    source: nullableText(value.media.source, 64) ? value.media.source ?? null : null,
  } : null
  const presence = Array.isArray(value.presence) ? value.presence.slice(0, 32).flatMap(row => {
    if (!isObject(row) || !['afk', 'not-afk'].includes(String(row.status))) return []
    return [{
      status: row.status as 'afk' | 'not-afk',
      source: nullableText(row.source, 64) ? row.source ?? null : null,
      reason: nullableText(row.reason, 128) ? row.reason ?? null : null,
    }]
  }) : []
  const geometry = value.windowGeometry && isObject(value.windowGeometry) ? value.windowGeometry : {}
  const signed = (input: unknown) => Number.isSafeInteger(input) ? input as number : null
  const classification = value.classification && isObject(value.classification) ? value.classification : {}
  const source = ['decider', 'reviewed', 'rule'].includes(String(classification.source))
    ? classification.source as 'decider' | 'reviewed' | 'rule' : 'rule'
  const observationIds = Array.isArray(classification.observationIds)
    ? classification.observationIds.filter(id => Number.isSafeInteger(id) && id > 0).slice(0, 128) : []
  return {
    browser,
    media,
    presence,
    focusedOutput: text(value.focusedOutput, 255) ? value.focusedOutput : '',
    windowGeometry: { x: signed(geometry.x), y: signed(geometry.y), width: signed(geometry.width), height: signed(geometry.height) },
    classification: {
      source,
      confidenceBasisPoints: safeInt(classification.confidenceBasisPoints) && classification.confidenceBasisPoints <= 10_000
        ? classification.confidenceBasisPoints : null,
      sourceCategory: nullableText(classification.sourceCategory, 512) ? classification.sourceCategory ?? null : null,
      observationIds,
    },
  }
}

/* ---------- request validation ---------- */

function validateCorrection(value: ReviewCorrection): void {
  if (!isObject(value) || !isDate(value.date) || !text(value.cardId, 512)) {
    invalid('correction needs a date and card id')
  }
  const present = ['rating', 'categoryId', 'window'].filter(key => key in value)
  if (present.length !== 1) invalid('send exactly one correction')
  if ('rating' in value && value.rating !== null
      && !['focused', 'neutral', 'distracted'].includes(value.rating as string)) {
    invalid('rating must be focused, neutral, distracted or null')
  }
  if ('categoryId' in value && value.categoryId !== null && !text(value.categoryId, 64)) {
    invalid('categoryId must be a category or null')
  }
  if ('window' in value) {
    const window = value.window
    if (!isObject(window) || !text(window.app, 255) || !text(window.title, 4096)
        || window.categoryId !== null && !text(window.categoryId, 64)) {
      invalid('window correction needs app, title and a category')
    }
  }
}

function validateTargets(value: unknown): asserts value is DaySummary['targets'] {
  if (!isObject(value)
      || typeof value.focusHours !== 'number' || !Number.isFinite(value.focusHours)
      || value.focusHours <= 0 || value.focusHours > 24
      || typeof value.distractionBudgetMinutes !== 'number'
      || !Number.isSafeInteger(value.distractionBudgetMinutes)
      || value.distractionBudgetMinutes < 0 || value.distractionBudgetMinutes > 1440) {
    invalid('targets need focus hours 0.5–24 and a budget of 0–1440 minutes')
  }
}

export { DAY_MS }

const PERIOD_MAX_DAYS = 731
const nonNegative = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0

function periodTotals(value: unknown): PeriodTotals {
  if (!isObject(value)) badResponse('readPeriod returned invalid totals')
  const row = value as Record<string, unknown>
  for (const key of ['activeMs', 'focusedMs', 'neutralMs', 'distractedMs', 'switches', 'daysWithData', 'switchesPerHour', 'medianLongestFocusMs']) {
    if (!nonNegative(row[key])) badResponse(`readPeriod totals.${key} is invalid`)
  }
  if (!Array.isArray(row.categories) || row.categories.length > 64 || !row.categories.every(item =>
    isObject(item) && typeof item.category === 'string' && nonNegative(item.activeMs))) badResponse('readPeriod categories are invalid')
  return row as unknown as PeriodTotals
}

/** Bounded shape check of the server's period read; no fixture fallback. */
export function normalizePeriod(value: unknown, period: SummaryPeriod): PeriodSummary {
  if (!isObject(value)) badResponse('readPeriod returned no period')
  const row = value as Record<string, unknown>
  if (row.period !== period || ![row.startDate, row.endDate, row.throughDate, row.today].every(isDate)) {
    badResponse('readPeriod returned another period')
  }
  if (!Array.isArray(row.days) || row.days.length > PERIOD_MAX_DAYS || !row.days.every(day =>
    isObject(day) && isDate(day.date) && nonNegative(day.activeMs) && nonNegative(day.focusedMs) &&
    nonNegative(day.neutralMs) && nonNegative(day.distractedMs) && nonNegative(day.longestFocusMs) &&
    nonNegative(day.focusTargetMs) && nonNegative(day.hours) && isObject(day.categories) &&
    Array.isArray(day.hourlyFocusedMs) && day.hourlyFocusedMs.length === 24 && day.hourlyFocusedMs.every(nonNegative))) {
    badResponse('readPeriod returned invalid days')
  }
  periodTotals(row.totals)
  if (row.previous !== null) {
    if (!isObject(row.previous) || !isDate(row.previous.startDate) || !isDate(row.previous.endDate)) badResponse('readPeriod previous is invalid')
    periodTotals(row.previous.totals)
  }
  const heatmap = row.heatmap as Record<string, unknown> | undefined
  if (!isObject(heatmap) || !['sum', 'average'].includes(heatmap.mode as string) || !Array.isArray(heatmap.cells) ||
      heatmap.cells.length !== 7 || !heatmap.cells.every(cells => Array.isArray(cells) && cells.length === 24 && cells.every(nonNegative)) ||
      !Array.isArray(heatmap.weekdayCount) || heatmap.weekdayCount.length !== 7) badResponse('readPeriod heatmap is invalid')
  if (!Array.isArray(row.apps) || row.apps.length > 50 || !row.apps.every(app => isObject(app) && text(app.name, 512) &&
    (app.kind === 'app' || app.kind === 'site') && nonNegative(app.activeMs) && nonNegative(app.share) &&
    typeof app.category === 'string' && nonNegative(app.categoryShare))) badResponse('readPeriod apps are invalid')
  if (!nonNegative(row.focusTargetMs)) badResponse('readPeriod focus target is invalid')
  return row as unknown as PeriodSummary
}
