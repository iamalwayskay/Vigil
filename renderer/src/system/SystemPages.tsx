import { CategoriesEditor } from './CategoriesEditor'
import { AttributionSettings } from './AttributionSettings.tsx'
import { CAPTURE_UNAVAILABLE, captureState, sourceSummary, TrackingControls } from './TrackingControls.tsx'
import { SettingRow, SettingsCard, StatusDot, type Tone } from './settings-ui.tsx'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import type { Appearance, ThemePreference } from '../shell/SpaceContent.tsx'
import { Button } from '@/components/ui/button'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { FocusPage } from './FocusPage.tsx'
import { ActionButton, InlineError, LoadBoundary, message, useResource } from './system-kit.tsx'
import React, { useCallback, useEffect, useState, type ReactNode } from 'react'
import { HardDrive, RefreshCw, RotateCcw, ShieldCheck } from 'lucide-react'
import {
  localToday,
  type CaptureKind,
  type CaptureStatus,
  type ClassificationStatus,
  type SystemBridge,
  type StorageInfo,
} from '../bridge.ts'

export type SystemRoute = 'focus' | 'capture' | 'classification' | 'data' | 'privacy' | 'health' | 'settings'

interface SystemPageProps {
  route: SystemRoute
  bridge: SystemBridge
  appearance?: Appearance
  /** The Focus tab from the address (`profiles`, `history`; none is Session). */
  tab?: string
}

const SOURCE_NAMES: Record<CaptureKind, string> = {
  screen: 'Screens',
  window: 'Focused window',
  idle: 'Presence',
  network: 'Browser context',
  input: 'Keyboard and pointer totals',
}

const SOURCE_DETAIL: Record<CaptureKind, string> = {
  screen: 'Screen images, kept on this computer',
  window: 'App names and focused window titles',
  idle: 'Whether you are at the computer',
  network: 'Page addresses and domains from the extension',
  input: 'Keyboard & mouse counts, never typed text',
}

function readiness(value: CaptureStatus['onboarding'][number]['readiness']): string {
  return value === 'ready' ? 'Available' : value === 'unsupported' ? 'Not supported' : 'Unavailable'
}

/** Privacy: which evidence sources are allowed, with Add and Revoke where the service permits it. */
function SourceRows({ value, bridge, refresh }: { value: CaptureStatus; bridge: SystemBridge; refresh(): Promise<void> }) {
  const [busy, setBusy] = useState<CaptureKind | null>(null)
  const [error, setError] = useState<string | null>(null)
  const act = async (kind: CaptureKind, action: () => Promise<unknown>) => {
    setBusy(kind); setError(null)
    try { await action(); await refresh() } catch (caught) { setError(message(caught)) } finally { setBusy(null) }
  }
  const rows = value.onboarding.map(onboarding => ({ onboarding, source: value.sources.find(source => source.kind === onboarding.kind) }))
  return <>
    <div className="setting-rows">{rows.map(({ onboarding, source }) => {
      const label = (text: string) => text.replaceAll('_', ' ').replace(/^./, c => c.toUpperCase())
      const status = source?.recording ? 'Recording'
        : source?.health === 'standby' ? 'Standby'
        : source?.health ? label(source.health)
        : source?.configured ? (source.phase === 'paused' ? 'Paused' : 'Allowed')
        : onboarding.kind === 'network' ? 'Not connected' : readiness(onboarding.readiness)
      const tone: Tone = source?.recording || source?.health === 'standby' ? 'ok' : source?.health ? 'issue' : 'idle'
      const canRevoke = value.writable && onboarding.readiness !== 'unsupported' && source?.configured
      return <SettingRow key={onboarding.kind} label={SOURCE_NAMES[onboarding.kind]} detail={SOURCE_DETAIL[onboarding.kind]} status={<StatusDot tone={tone}>{status}</StatusDot>}>
        {onboarding.canSetup ? <ActionButton size="sm" busy={busy === onboarding.kind || value.pending} onClick={() => void act(onboarding.kind, () => bridge.setupCaptureSource(onboarding.kind))}>Add</ActionButton>
          : canRevoke ? <ActionButton size="sm" variant="outline" busy={busy === onboarding.kind || value.pending} onClick={() => void act(onboarding.kind, () => bridge.revokeCaptureSource(onboarding.kind))}>Revoke</ActionButton>
          : <span className="settings-muted">—</span>}
      </SettingRow>
    })}</div>
    {error && <InlineError>{error}</InlineError>}
  </>
}

const THEMES = [['system', 'System'], ['dark', 'Dark'], ['light', 'Light']] as const

function GeneralCard({ appearance }: { appearance?: Appearance }) {
  return <SettingsCard title="General" className="settings-general">
    <div className="setting-rows">
      <SettingRow label="Theme" detail="Saved on this device" labelId="settings-theme-label">
        <ToggleGroup type="single" variant="outline" size="sm" className="settings-theme" aria-labelledby="settings-theme-label" disabled={!appearance}
          value={appearance?.preference ?? 'system'} onValueChange={value => { if (value) appearance?.setPreference(value as ThemePreference) }}>
          {THEMES.map(([id, label]) => <ToggleGroupItem key={id} value={id}>{label}</ToggleGroupItem>)}
        </ToggleGroup>
      </SettingRow>
    </div>
  </SettingsCard>
}

/** Capture & General: live capture control and General on the left, the four sources on the right. */
function CaptureTab({ bridge, appearance }: { bridge: SystemBridge; appearance?: Appearance }) {
  const load = useCallback(() => bridge.getCapture(), [bridge])
  const resource = useResource(load, 10_000)
  const value = resource.value
    ? (resource.error ? { ...resource.value, statusNotice: `Last update failed · ${resource.error}` } : resource.value)
    : CAPTURE_UNAVAILABLE
  return <div className="settings-body settings-grid settings-grid--capture">
    <TrackingControls value={value} bridge={bridge} refresh={resource.refresh} checking={resource.loading && !resource.value} onRetry={() => void resource.refresh()} />
    <GeneralCard appearance={appearance} />
  </div>
}

const CLASSIFIER: Record<ClassificationStatus['state'], [string, Tone]> = {
  ready: ['Ready', 'ok'], running: ['Running', 'ok'], waiting_capture: ['Waiting for capture', 'idle'], paused_pressure: ['Paused · system busy', 'idle'],
}

function ClassifierCard({ bridge }: { bridge: SystemBridge }) {
  const load = useCallback(() => bridge.getClassification(), [bridge])
  const resource = useResource(load, 10_000)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const retry = async () => {
    setBusy(true); setError(null)
    try {
      await bridge.retryClassification()
      await resource.refresh()
    } catch (caught) { setError(message(caught)) } finally { setBusy(false) }
  }
  const value = resource.value
  const [label, tone] = value ? CLASSIFIER[value.state] : resource.error ? ['Not responding', 'issue' as Tone] : ['Checking', 'idle' as Tone]
  return <SettingsCard title="Classifier queue" className="settings-queue" aside={<StatusDot tone={tone}>{label}</StatusDot>}>
    <LoadBoundary state={resource}>{value => <>
      {/* Calm figures on hairline columns, one weight and one colour; only a failure turns warm. */}
      <div className="system-metric-grid" style={{ '--metric-columns': value.failureCountAvailable === false ? 3 : 4 } as React.CSSProperties}>
        {([['Classified', value.classified], ['Pending', value.pending], ['Abstained', value.abstained], ['Failed', value.failed]] as const)
          .filter(([name]) => name !== 'Failed' || value.failureCountAvailable !== false)
          .map(([name, count]) => <article className={`system-metric${name === 'Failed' && count > 0 ? ' is-danger' : ''}`} key={name}><span>{name}</span><strong>{count.toLocaleString('en-GB')}</strong></article>)}
      </div>
      <div className="settings-foot">
        <p className="settings-muted">{value.failureTrackingSince
          ? `Failure history since ${new Date(value.failureTrackingSince).toLocaleString('en-GB')} · ${value.failedAttempts ?? 0} failed attempts`
          : 'Failure history is unavailable for this tracker version'}</p>
        {value.failed > 0 || value.pending > 0
          ? <ActionButton size="sm" variant="outline" busy={busy} disabled={value.state === 'running'} onClick={() => void retry()}><RotateCcw />{value.failed > 0 ? `Retry ${value.failed} failed` : `Process ${value.pending} pending`}</ActionButton>
          : <span className="settings-muted">{value.failureCountAvailable === false ? 'Nothing pending' : 'Nothing pending or failed'}</span>}
      </div>
      {error && <InlineError>{error}</InlineError>}
    </>}</LoadBoundary>
  </SettingsCard>
}

/** Attribution & Categories: categories, the engine, schedule, rules and the queue, one card each. */
function AttributionTab({ bridge }: { bridge: SystemBridge }) {
  return <div className="settings-body settings-stack">
    <CategoriesEditor />
    <AttributionSettings bridge={bridge} />
    <ClassifierCard bridge={bridge} />
  </div>
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(0)} KB`
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(bytes < 10 * 1024 ** 2 ? 1 : 0)} MB`
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`
}

function shortHome(path: string): string {
  return path.replace(/^\/(?:home|Users)\/[^/]+/, '~')
}

/** Default locations (XDG). VIGIL_DATA_DIR or XDG_DATA_HOME can move the tracker's store. */
const DEFAULT_STORAGE: [string, string, string][] = [
  ['Activity database', '~/.local/share/vigil/context.sqlite3', 'Windows, sites, categories and journal'],
  ['Screenshots', '~/.local/share/vigil/screens', 'Compressed screen images for the Timeline'],
  ['Dashboard key', '~/.config/vigil/app-token', 'Private to your user, never shown'],
]

const GUARANTEES: [string, string][] = [
  ['Stays on this computer', 'No account and no cloud sync'],
  ['Loopback only', 'The dashboard answers on 127.0.0.1 with a private key'],
  ['No keylogging', 'Input is counted, never recorded as text'],
  ['Local AI by default', 'API key and Subscription modes send evidence to the provider you pick'],
]

function ExportCard({ bridge }: { bridge: SystemBridge }) {
  const [date, setDate] = useState(localToday())
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<string | null>(null)
  const exportMarkdown = async () => {
    setBusy(true); setResult(null)
    try {
      const saved = await bridge.exportMarkdown(date)
      setResult(saved.saved ? 'Markdown saved' : 'Export was cancelled')
    } catch (caught) { setResult(message(caught)) } finally { setBusy(false) }
  }
  return <SettingsCard title="Export & retention" className="settings-export">
    <div className="system-form system-export-form">
      <Field><FieldLabel htmlFor="export-day">Day</FieldLabel><Input id="export-day" type="date" value={date} max={localToday()} onChange={event => setDate(event.target.value)} /></Field>
      <ActionButton busy={busy} variant="outline" onClick={() => void exportMarkdown()}><HardDrive />Save Markdown</ActionButton>
    </div>
    {result && <p className="settings-muted" role="status">{result}</p>}
    <div className="setting-rows">
      <SettingRow label="Summary picture" detail="1200 × 2048 PNG of the selected day">
        <Button asChild variant="outline" size="sm"><a href={`#/summary/${date}`}>Open day</a></Button>
      </SettingRow>
    </div>
  </SettingsCard>
}

function ScreenshotControls({ bridge, info, refresh }: { bridge: SystemBridge; info: StorageInfo; refresh(): Promise<void> }) {
  const [days, setDays] = useState(String(info.retention_days))
  const [cap, setCap] = useState(String(info.max_screenshot_bytes / 1024 ** 3))
  const [dayMode, setDayMode] = useState(['0', '30', '90', '365'].includes(days) ? days : 'custom')
  const [capMode, setCapMode] = useState(['0', '2', '5', '10'].includes(cap) ? cap : 'custom')
  const [before, setBefore] = useState(localToday())
  const [all, setAll] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const save = async () => {
    const n = Number(days), gb = Number(cap), bytes = gb * 1024 ** 3
    if (!days.trim() || !Number.isInteger(n) || n < 0 || n > 36500 || !cap.trim() || !Number.isFinite(gb) || gb < 0 || gb > 1024 || !Number.isSafeInteger(bytes)) { setStatus('Enter whole days from 0 to 36,500 and a valid size up to 1,024 GB.'); return }
    if (!bridge.saveStoragePolicy) { setStatus('Storage controls are unavailable.'); return }
    setBusy(true); setStatus('')
    try { await bridge.saveStoragePolicy({ retention_days: n, max_screenshot_bytes: bytes }); await refresh(); setStatus('Policy saved.') } catch (error) { setStatus(message(error)) } finally { setBusy(false) }
  }
  const purge = async () => {
    if (!bridge.purgeScreenshots || (!all && !before)) { setStatus('Choose a date or clear all screenshots.'); return }
    setBusy(true); setStatus('')
    try { const result = await bridge.purgeScreenshots({ before_day: all ? null : before }); await refresh(); setStatus(`Cleared ${result.deleted_files.toLocaleString('en-GB')} screenshots (${formatBytes(result.freed_bytes)} freed). Timeline and OCR kept.`); setConfirm(false) } catch (error) { setStatus(message(error)) } finally { setBusy(false) }
  }
  return <SettingsCard title="Screenshot retention" className="settings-retention">
    <div className="settings-retention-fields">
      <Field><FieldLabel htmlFor="retention-days">Keep screenshots</FieldLabel>
        <Select value={dayMode} onValueChange={value => { setDayMode(value); if (value !== 'custom') setDays(value) }}><SelectTrigger id="retention-days"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="0">Keep forever</SelectItem><SelectItem value="30">30 days</SelectItem><SelectItem value="90">90 days</SelectItem><SelectItem value="365">365 days</SelectItem><SelectItem value="custom">Custom days</SelectItem></SelectContent></Select>
      </Field>
      {dayMode === 'custom' && <Field><FieldLabel htmlFor="custom-days">Days (0 = forever)</FieldLabel><Input id="custom-days" type="number" min="0" max="36500" step="1" value={days} onChange={e => setDays(e.target.value)} /></Field>}
      <Field><FieldLabel htmlFor="retention-cap">Size cap</FieldLabel>
        <Select value={capMode} onValueChange={value => { setCapMode(value); if (value !== 'custom') setCap(value) }}><SelectTrigger id="retention-cap"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="0">Unlimited</SelectItem><SelectItem value="2">2 GB</SelectItem><SelectItem value="5">5 GB</SelectItem><SelectItem value="10">10 GB</SelectItem><SelectItem value="custom">Custom GB</SelectItem></SelectContent></Select>
      </Field>
      {capMode === 'custom' && <Field><FieldLabel htmlFor="custom-cap">GB (0 = unlimited)</FieldLabel><Input id="custom-cap" type="number" min="0" max="1024" step="any" value={cap} onChange={e => setCap(e.target.value)} /></Field>}
    </div>
    <div className="settings-actions"><ActionButton busy={busy} onClick={() => void save()}>Save policy</ActionButton></div>
    <div className="settings-foot settings-clear">
      <div><strong>Clear old screenshots</strong><p className="settings-muted">Deletes screenshot images only. Your timeline, OCR text, summaries, and accepted categories stay intact.</p></div>
      <Field><FieldLabel htmlFor="clear-before">Before date</FieldLabel><Input id="clear-before" type="date" value={before} disabled={all} onChange={e => { setBefore(e.target.value); setConfirm(false) }} /></Field>
      <div className="settings-actions"><Button variant="outline" size="sm" onClick={() => { setAll(!all); setConfirm(false) }}>{all ? 'Choose a date' : 'Clear all instead'}</Button><span className="settings-muted">{all ? 'All screenshots selected' : 'Before the selected date'}</span></div>
      {!confirm ? <div><Button variant="destructive" disabled={busy || (!all && !before)} onClick={() => setConfirm(true)}>Clear screenshots</Button></div> : <div className="settings-actions"><span>Clear {all ? 'all screenshots' : `screenshots before ${before}`}?</span><ActionButton tone="danger" busy={busy} onClick={() => void purge()}>Confirm clear</ActionButton><Button variant="outline" disabled={busy} onClick={() => setConfirm(false)}>Cancel</Button></div>}
    </div>
    {status && <p className="settings-muted" role="status">{status}</p>}
  </SettingsCard>
}

/** Privacy & Data: permissions and guarantees, then where data lives and how to take it out. */
function PrivacyTab({ bridge }: { bridge: SystemBridge }) {
  const load = useCallback(() => bridge.getCapture(), [bridge])
  const resource = useResource(load, 15_000)
  const loadStorage = useCallback(() => bridge.getStorageInfo ? bridge.getStorageInfo() : Promise.resolve(null), [bridge])
  const storage = useResource(loadStorage, 60_000)
  const info = storage.value
  const storageRows: [string, string, string][] = info ? [
    ['Activity database', shortHome(info.database_path), `${formatBytes(info.database_bytes)} · ${info.observations_count.toLocaleString('en-GB')} observations · ${info.journal_entries_count.toLocaleString('en-GB')} journal entries`],
    ['Screenshots', shortHome(info.screenshots_dir), `WebP compressed (quality 68) · ${formatBytes(info.screenshots_bytes)} / ${info.max_screenshot_bytes ? formatBytes(info.max_screenshot_bytes) : "Unlimited"} · ${info.screenshots_count.toLocaleString('en-GB')}${info.screenshots_truncated ? '+' : ''} files`],
    ['Dashboard key', '~/.config/vigil/app-token', 'Private to your user, never shown'],
  ] : DEFAULT_STORAGE
  return <div className="settings-body settings-grid settings-grid--privacy">
    <SettingsCard title="Evidence permissions" className="settings-permissions">
      <LoadBoundary state={resource}>{value => value.available
        ? <SourceRows value={value} bridge={bridge} refresh={resource.refresh} />
        : <p className="settings-muted">Permissions are unavailable while capture is offline · existing data is unchanged</p>}</LoadBoundary>
    </SettingsCard>
    <SettingsCard title="Privacy" className="settings-guarantees">
      <ul className="settings-facts">{GUARANTEES.map(([title, detail]) => <li key={title}><ShieldCheck aria-hidden="true" /><div><strong>{title}</strong><span>{detail}</span></div></li>)}</ul>
    </SettingsCard>
    <SettingsCard title="Stored on this computer" className="settings-storage" aside={<span className="settings-muted tabular-nums">{info ? formatBytes(info.database_bytes + info.screenshots_bytes) : 'Default locations'}</span>}>
      <div className="setting-rows">
        {storageRows.map(([label, path, detail]) => <SettingRow key={label} label={label} detail={detail}><code className="settings-path">{path}</code></SettingRow>)}
      </div>
    </SettingsCard>
    <ExportCard bridge={bridge} />
    {info && <ScreenshotControls bridge={bridge} info={info} refresh={storage.refresh} />}
  </div>
}

function clock(at: number | null): string {
  return at === null ? '—' : new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
}

/** Health: a status board, one row per local service, warm only on a real problem. */
function HealthTab({ bridge }: { bridge: SystemBridge }) {
  const health = useResource(useCallback(() => bridge.getHealth(), [bridge]), 15_000)
  const capture = useResource(useCallback(() => bridge.getCapture(), [bridge]), 15_000)
  const classifier = useResource(useCallback(() => bridge.getClassification(), [bridge]), 15_000)
  const [busy, setBusy] = useState<'queue' | 'refresh' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [checkedAt, setCheckedAt] = useState<number | null>(null)
  const loading = health.loading || capture.loading || classifier.loading
  useEffect(() => { if (!loading) setCheckedAt(Date.now()) }, [loading, health.value, capture.value, classifier.value])
  const run = async (kind: 'queue' | 'refresh', action: () => Promise<unknown>) => {
    setBusy(kind); setError(null)
    try { await action() } catch (caught) { setError(message(caught)) } finally { setBusy(null) }
  }
  const refreshAll = () => Promise.all([health.refresh(), capture.refresh(), classifier.refresh()])
  const process = () => run('queue', async () => { await bridge.retryClassification(); await classifier.refresh() })

  const checking = (state: { loading: boolean; value: unknown }) => state.loading && state.value === null
  const failed = (state: { error: string | null; value: unknown }) => Boolean(state.error) && state.value === null
  const tracker: [string, Tone] = checking(health) ? ['Checking', 'idle'] : failed(health) ? ['Not responding', 'issue'] : health.value!.tracker === 'connected' ? ['Connected', 'ok'] : ['Offline', 'issue']
  const captured: [string, Tone] = checking(capture) ? ['Checking', 'idle'] : failed(capture) ? ['Not responding', 'issue'] : captureState(capture.value!)
  const queue = classifier.value
  const queued: [string, Tone] = checking(classifier) ? ['Checking', 'idle'] : failed(classifier) ? ['Not responding', 'issue'] : queue!.failed > 0 ? [`${queue!.failed} failed`, 'issue'] : CLASSIFIER[queue!.state]
  const anyAnswer = [health, capture, classifier].some(state => state.value !== null)
  const server: [string, Tone] = anyAnswer ? ['Responding', 'ok'] : loading ? ['Checking', 'idle'] : ['Not responding', 'issue']
  const rows: { name: string; detail: string; state: [string, Tone]; action?: ReactNode }[] = [
    { name: 'Tracker daemon', detail: 'Stores windows, sites and screenshots', state: tracker },
    { name: 'Capture service', detail: capture.value ? (capture.value.available ? sourceSummary(capture.value) : 'The coordinator did not answer') : 'Screenshots and input', state: captured,
      action: <Button asChild variant="outline" size="sm"><a href="#/settings">Capture</a></Button> },
    { name: 'Classifier', detail: queue ? `${queue.classified.toLocaleString('en-GB')} classified · ${queue.pending.toLocaleString('en-GB')} pending` : 'Sorts activity into categories', state: queued,
      action: queue && (queue.failed > 0 || queue.pending > 0) ? <ActionButton size="sm" variant="outline" busy={busy === 'queue'} disabled={queue.state === 'running'} onClick={() => void process()}>{queue.failed > 0 ? 'Retry' : 'Process'}</ActionButton> : undefined },
    { name: 'Dashboard server', detail: `${typeof window === 'undefined' ? '127.0.0.1' : window.location.host} · loopback only`, state: server },
  ]
  const issues = rows.filter(row => row.state[1] === 'issue').length
  const overall: [string, Tone] = loading && !anyAnswer ? ['Checking services', 'idle'] : issues ? [`${issues} ${issues === 1 ? 'service needs' : 'services need'} attention`, 'issue'] : ['All services running', 'ok']
  return <div className="settings-body settings-stack">
    <SettingsCard title="Services" className="settings-health" aside={<>
      <span className="settings-muted tabular-nums">Checked {clock(checkedAt)}</span>
      <ActionButton size="sm" variant="ghost" busy={busy === 'refresh'} onClick={() => void run('refresh', refreshAll)}>{busy === 'refresh' ? null : <RefreshCw />}Refresh</ActionButton>
    </>}>
      <div className={`health-banner is-${overall[1]}`} role="status"><StatusDot tone={overall[1]}>{overall[0]}</StatusDot></div>
      <div className="setting-rows health-rows">{rows.map(row => <SettingRow key={row.name} label={row.name} detail={row.detail} status={<StatusDot tone={row.state[1]}>{row.state[0]}</StatusDot>}>
        {row.action ?? <span className="settings-muted" aria-hidden="true" />}
      </SettingRow>)}</div>
      {error && <InlineError>{error}</InlineError>}
    </SettingsCard>
  </div>
}

export { validateFocusStop } from './FocusPage.tsx'

export function SystemPage({ route, bridge, appearance, tab }: SystemPageProps) {
  switch (route) {
    case 'focus': return <FocusPage bridge={bridge} tab={tab} />
    case 'capture':
    case 'settings': return <CaptureTab bridge={bridge} appearance={appearance} />
    case 'classification': return <AttributionTab bridge={bridge} />
    case 'data':
    case 'privacy': return <PrivacyTab bridge={bridge} />
    case 'health': return <HealthTab bridge={bridge} />
  }
}
