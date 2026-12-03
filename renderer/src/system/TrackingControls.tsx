import { useEffect, useState } from 'react'
import { LoaderCircle } from 'lucide-react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import type { CaptureKind, CaptureStatus, SystemBridge } from '../bridge.ts'
import { SettingRow, SettingsCard, StatusDot, type Tone } from './settings-ui.tsx'

/** Every source Vigil records, in the order a person thinks of them. */
const SOURCES: { kind: CaptureKind; name: string; note: string }[] = [
  { kind: 'window', name: 'Active windows', note: 'App names and focused window titles' },
  { kind: 'network', name: 'Browser URLs & domains', note: 'Vigil extension for Chrome, Firefox, Zen or Safari' },
  { kind: 'screen', name: 'Screenshots', note: 'Screen images for the Timeline, kept on this computer' },
  { kind: 'input', name: 'Input activity totals', note: 'Keyboard & mouse counts only, never typed text' },
]

/** The capture service could not be read: everything shows as unavailable and every control is disabled. */
export const CAPTURE_UNAVAILABLE: CaptureStatus = {
  available: false, writable: false, state: 'unavailable', recording: false, paused: false,
  mediaAdmissionClosed: false, sources: [], onboarding: [], session: null,
}

type Intent = 'pause' | 'resume' | 'start' | 'stop' | 'source'
const WAITING = { pause: 'Pausing', resume: 'Resuming', start: 'Starting' } as const
/** What the primary slot is waiting for: the button pressed here, else the coordinator's own in-between state. */
function waitingFor(intent: Intent | null, state: CaptureStatus['state']): keyof typeof WAITING | null {
  if (intent === 'pause' || intent === 'resume' || intent === 'start') return intent
  return state === 'pausing' ? 'pause' : state === 'starting' ? 'start' : null
}

const STATE: Record<CaptureStatus['state'], [string, Tone]> = {
  running: ['Recording', 'ok'], degraded: ['Recording with gaps', 'issue'], starting: ['Starting', 'idle'],
  pausing: ['Pausing', 'idle'], paused: ['Paused', 'idle'], stopped: ['Stopped', 'idle'],
  failed: ['Failed', 'issue'], unavailable: ['Unavailable', 'issue'],
}

export function captureState(value: CaptureStatus): [string, Tone] {
  return value.available ? STATE[value.state] : STATE.unavailable
}

export function sourceSummary(value: CaptureStatus): string {
  const recording = value.sources.filter(source => source.recording).length
  const standby = value.sources.filter(source => !source.recording && source.health === 'standby').length
  if (standby > 0 && recording + standby === value.sources.length) {
    return `All ${value.sources.length} sources active · browser on standby`
  }
  return `${recording} of ${value.sources.length} sources recording`
}

function sourceStatus(value: CaptureStatus, kind: CaptureKind): [string, Tone] {
  const source = value.sources.find(item => item.kind === kind)
  const onboarding = value.onboarding.find(item => item.kind === kind)
  // The Capture card already flags the outage once; the rows stay grey instead of repeating it.
  if (!value.available) return ['Unavailable', 'idle']
  if (source?.recording) return [kind === 'network' ? 'Connected' : 'Recording', 'ok']
  if (source?.health === 'standby') return ['Standby', 'ok']
  if (source?.phase === 'paused') return ['Paused', 'idle']
  if (source?.health) return [source.health.replaceAll('_', ' ').replace(/^./, c => c.toUpperCase()), 'issue']
  if (source?.configured) return ['Idle', 'idle']
  if (onboarding?.readiness === 'unsupported') return ['Not supported', 'idle']
  return [kind === 'network' ? 'Not connected' : 'Off', 'idle']
}

/**
 * Capture & General, cards 1 and 2: the live capture control and the four sources.
 * Both share one busy flag, so a toggle and a Pause can never race each other.
 */
export function TrackingControls({ value, bridge, refresh, onRetry, checking = false }: { value: CaptureStatus; bridge: SystemBridge; refresh(): Promise<void>; onRetry?: () => void; checking?: boolean }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // The last button pressed, so the waiting label says what is happening (Pausing…, not Start).
  const [intent, setIntent] = useState<Intent | null>(null)
  const pending = value.pending === true
  const moving = pending || value.state === 'pausing' || value.state === 'starting'

  // While a change waits for the coordinator, read it back every second instead of every 10:
  // one request at a time (the next starts only after the last settles), stopped the moment it confirms.
  useEffect(() => {
    if (!pending) return
    let alive = true
    let timer = window.setTimeout(function tick() {
      void refresh().finally(() => { if (alive) timer = window.setTimeout(tick, 1_000) })
    }, 1_000)
    return () => { alive = false; window.clearTimeout(timer) }
  }, [pending, refresh])
  useEffect(() => { if (!moving && !busy) setIntent(null) }, [moving, busy])

  const act = async (next: Intent, action: () => Promise<unknown>) => {
    if (busy) return
    setBusy(true); setError(null); setIntent(next)
    try { await action(); await refresh() }
    catch { setError('The capture change was not confirmed. Refresh and try again.'); setIntent(null) }
    finally { setBusy(false) }
  }
  const disabled = busy || pending || !value.available || !value.writable
  const waiting = busy || moving ? waitingFor(intent, value.state) : null
  const media = value.controlScope === 'screenshots_ocr_input'
  const scope = media ? 'screenshots & input' : 'capture'
  const [label, tone] = checking ? ['Checking', 'idle' as Tone] : captureState(value)
  const running = value.available && ['running', 'degraded'].includes(value.state)
  const canStart = value.onboarding.some(item => item.canStart)
  const what = media ? 'Screenshots & input' : 'Capture'
  const detail = checking ? 'Checking capture…' : !value.available ? 'The capture service did not answer · existing activity is unchanged'
    : value.pending ? 'Change saved · waiting for capture to confirm'
    : value.statusNotice ? value.statusNotice
    : `${what} ${running ? 'recording' : value.state === 'paused' ? 'paused' : value.state === 'stopped' ? 'stopped' : label.toLowerCase()}${media ? ' · windows and browser are tracked separately' : ''}`

  return <>
    <SettingsCard title="Capture" className="settings-capture" aside={<StatusDot tone={tone}>{label}</StatusDot>}>
      <div className="settings-capture__status">
        <p className="settings-detail" role="status">{detail}</p>
        {value.available && !checking && <p className="settings-muted tabular-nums">{sourceSummary(value)}</p>}
      </div>
      <div className="settings-actions">
        {/* One primary slot that is Pause, Resume or Start, then Stop: the buttons never jump around.
            While a change is on its way the slot says so (Pausing…, Resuming…) instead of offering Start. */}
        {waiting
          ? <Button disabled aria-label={`${WAITING[waiting]} ${scope}`}><LoaderCircle className="system-spin" aria-hidden="true" />{WAITING[waiting]}…</Button>
          : value.available && value.state === 'paused'
            ? <Button disabled={disabled} aria-label={`Resume ${scope}`} onClick={() => void act('resume', () => bridge.resumeCapture())}>Resume</Button>
            : running
              ? <Button variant="outline" disabled={disabled} aria-label={`Pause ${scope}`} onClick={() => void act('pause', () => bridge.pauseCapture())}>Pause</Button>
              : <Button disabled={disabled || !canStart} aria-label={`Start ${scope}`} onClick={() => void act('start', () => bridge.startCapture())}>Start</Button>}
        {(busy || moving) && intent === 'stop'
          ? <Button variant="outline" disabled aria-label={`Stopping ${scope}`}><LoaderCircle className="system-spin" aria-hidden="true" />Stopping…</Button>
          : <Button variant="outline" disabled={disabled || ['stopped', 'unavailable'].includes(value.state)} aria-label={`Stop ${scope}`} onClick={() => void act('stop', () => bridge.stopCapture())}>Stop</Button>}
        {onRetry && !value.available && !checking && <Button variant="ghost" onClick={onRetry}>Try again</Button>}
      </div>
      {error && <Alert variant="destructive" role="alert"><AlertDescription>{error}</AlertDescription></Alert>}
    </SettingsCard>

    <SettingsCard title="Tracking sources" className="settings-sources">
      <div className="setting-rows">{SOURCES.map(({ kind, name, note }) => {
        const source = value.sources.find(item => item.kind === kind)
        const onboarding = value.onboarding.find(item => item.kind === kind)
        // Window/browser providers remain read-only when the coordinator exposes only media policy.
        const editable = !media || kind === 'screen' || kind === 'input'
        const canChange = value.available && editable && onboarding?.readiness !== 'unsupported' && (source?.configured || onboarding?.canSetup)
        const [status, statusTone] = checking ? ['Checking', 'idle' as Tone] : sourceStatus(value, kind)
        return <SettingRow key={kind} label={name} detail={note} labelId={`tracking-${kind}-label`} detailId={`tracking-${kind}-note`}
          status={<StatusDot tone={statusTone}>{status}</StatusDot>}>
          {canChange
            ? <Switch aria-labelledby={`tracking-${kind}-label`} aria-describedby={`tracking-${kind}-note`} checked={source?.configured ?? false} disabled={disabled} onCheckedChange={checked => void act('source', () => checked ? bridge.setupCaptureSource(kind) : bridge.revokeCaptureSource(kind))} />
            : <span className="settings-muted">{!value.available ? '—' : editable ? 'Unavailable' : 'Managed by the tracker'}</span>}
        </SettingRow>
      })}</div>
    </SettingsCard>
  </>
}
