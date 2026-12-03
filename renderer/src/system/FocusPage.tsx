/**
 * Focus: the focus guard as a space of its own. One header with Settings' geometry (the
 * 28 px title, the Session | Profiles | History switch beside it, a live dot while a
 * session runs), then 13 px cards straight on the page. Stopping early keeps the
 * configured friction step and always asks for a reason.
 */
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowRight, Play, StopCircle } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Textarea } from '@/components/ui/textarea'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import type { FocusHistory, FocusHistoryEntry, FocusSnapshot, GuardConfig, GuardProfile, SystemBridge } from '../bridge.ts'
import { routeHref } from '../shell/routes.ts'
import { ProfileSettings } from './ProfileSettings.tsx'
import { SettingRow, SettingsCard, StatusDot } from './settings-ui.tsx'
import { ActionButton, InlineError, LoadBoundary, message, useResource } from './system-kit.tsx'

export const FOCUS_TABS = [['', 'Session'], ['profiles', 'Profiles'], ['history', 'History']] as const
export const PRESETS = [25, 45, 60, 90] as const
/** Custom lengths: whole minutes from 1 to 24 hours (the guard accepts 60 s to 24 h). */
const CUSTOM_MAX = 1_440

export function validateFocusStop(challenge: { mode: FocusSnapshot['friction']['mode']; phrase: string }, typedPhrase: string, reason: string): { phrase?: string; reason?: string } {
  const errors: { phrase?: string; reason?: string } = {}
  // Use the same case/whitespace comparison as the authoritative guard boundary.
  const normalize = (value: string) => value.trim().toLowerCase().replace(/\s+/g, ' ')
  if (challenge.mode === 'phrase' && normalize(typedPhrase) !== normalize(challenge.phrase)) {
    errors.phrase = typedPhrase.trim() ? 'The phrase does not match. Check each word.' : 'Enter the phrase shown above.'
  }
  if (reason.trim().length < 4) errors.reason = 'Enter a reason with at least 4 characters.'
  else if (reason.length > 300) errors.reason = 'Keep the reason to 300 characters.'
  return errors
}

/** A countdown in 24-hour clock digits: `MM:SS`, or `H:MM:SS` from an hour up. */
export function countdown(milliseconds: number): string {
  const total = Math.max(0, Math.ceil(milliseconds / 1_000))
  const hours = Math.floor(total / 3_600)
  const minutes = Math.floor((total % 3_600) / 60)
  const seconds = total % 60
  const two = (value: number) => String(value).padStart(2, '0')
  return hours > 0 ? `${hours}:${two(minutes)}:${two(seconds)}` : `${two(minutes)}:${two(seconds)}`
}

/** A length in words: `25m`, `1h 05m`. */
export function span(milliseconds: number): string {
  const minutes = Math.max(0, Math.round(milliseconds / 60_000))
  const hours = Math.floor(minutes / 60)
  return hours > 0 ? `${hours}h ${String(minutes % 60).padStart(2, '0')}m` : `${minutes}m`
}

const time = (at: number) => new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
const when = (at: number) => new Date(at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

const FRICTION: Record<GuardConfig['friction']['mode'], (seconds: number) => string> = {
  phrase: () => 'Type a phrase, then give a reason',
  hold: seconds => `Hold ${seconds} s, then give a reason`,
  none: () => 'Give a reason',
}

type Snapshot = [FocusSnapshot, FocusHistory, GuardConfig | null]

export function FocusPage({ bridge, tab }: { bridge: SystemBridge; tab?: string }) {
  // Profile details are only a summary here, so a config read failure does not hide the session.
  const load = useCallback(async (): Promise<Snapshot> => Promise.all([bridge.getFocus(), bridge.getHistory(30), bridge.getConfig().catch(() => null)]), [bridge])
  const resource = useResource(load, 10_000)
  const current = (FOCUS_TABS.find(([id]) => id === tab)?.[0] ?? '')
  const [profile, setProfile] = useState('')
  const snapshot = resource.value?.[0]
  const active = snapshot?.state.active === true
  const now = useClock(active)
  const go = (next: string) => { window.location.hash = routeHref('focus', null, next || undefined) }
  const remaining = active && snapshot?.state.endsAt ? snapshot.state.endsAt - now : 0

  return <div className="settings focus">
    <header className="settings-head">
      <h1 className="settings-h1">Focus</h1>
      <ToggleGroup type="single" variant="outline" size="sm" className="settings-tabs focus-tabs" aria-label="Focus sections" value={current || 'session'}
        onValueChange={value => { if (value) go(value === 'session' ? '' : value) }}>
        {FOCUS_TABS.map(([id, label]) => <ToggleGroupItem key={id || 'session'} value={id || 'session'}>{label}</ToggleGroupItem>)}
      </ToggleGroup>
      {active && <StatusDot tone="ok" className="focus-live">Session active · <span className="tabular-nums">{countdown(remaining)}</span></StatusDot>}
    </header>
    {current === 'profiles'
      ? <ProfileSettings bridge={bridge} initialProfileId={profile || undefined} activeId={snapshot ? (active ? snapshot.state.profileId : null) : undefined} onSaved={() => void resource.refresh()} />
      : <LoadBoundary state={resource}>{([focus, history, config]) => current === 'history'
        ? <HistoryTab focus={focus} history={history} now={now} onStart={() => go('')} />
        : focus.state.active
          ? <SessionActive bridge={bridge} focus={focus} config={config} now={now} refresh={resource.refresh} />
          : <SessionIdle bridge={bridge} focus={focus} config={config} profile={profile} setProfile={setProfile} refresh={resource.refresh} onEdit={() => go('profiles')} />}
      </LoadBoundary>}
  </div>
}

/** A one-second clock, ticking only while a session runs. */
function useClock(running: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    setNow(Date.now())
    if (!running) return
    const timer = window.setInterval(() => setNow(Date.now()), 1_000)
    return () => window.clearInterval(timer)
  }, [running])
  return now
}

function profileRules(profile: GuardProfile | undefined): string {
  if (!profile) return 'Profile details unavailable'
  const apps = `${profile.apps.length} ${profile.apps.length === 1 ? 'app' : 'apps'}`
  const sites = `${profile.sites.length} ${profile.sites.length === 1 ? 'site' : 'sites'}`
  return profile.mode === 'allow' ? `Allowing only ${apps} and ${sites}` : `Blocking ${apps} and ${sites}`
}

/** A few names as quiet chips, then a count of the rest. */
function Chips({ items, empty }: { items: string[]; empty: string }) {
  if (!items.length) return <span className="settings-muted">{empty}</span>
  const shown = items.slice(0, 6)
  return <span className="focus-chips">
    {shown.map(item => <Badge key={item} variant="outline" className="focus-chip">{item}</Badge>)}
    {items.length > shown.length && <span className="settings-muted">+{items.length - shown.length} more</span>}
  </span>
}

function SessionIdle({ bridge, focus, config, profile, setProfile, refresh, onEdit }: {
  bridge: SystemBridge; focus: FocusSnapshot; config: GuardConfig | null; profile: string
  setProfile(id: string): void; refresh(): Promise<void>; onEdit(): void
}) {
  const [preset, setPreset] = useState<number | null>(45)
  const [custom, setCustom] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [customError, setCustomError] = useState<string | null>(null)
  const selected = focus.profiles.some(item => item.id === profile) ? profile : focus.profiles[0]?.id ?? ''
  const rules = config?.profiles.find(item => item.id === selected)
  const minutes = preset ?? Number(custom)
  const valid = Number.isInteger(minutes) && minutes >= 1 && minutes <= CUSTOM_MAX
  const start = async (event: FormEvent) => {
    event.preventDefault()
    if (!valid) { setCustomError(`Enter whole minutes from 1 to ${CUSTOM_MAX}.`); return }
    setBusy(true); setError(null)
    try { await bridge.startFocus(selected, minutes * 60); await refresh() } catch (caught) { setError(message(caught)) } finally { setBusy(false) }
  }
  if (!focus.profiles.length) {
    return <Empty className="focus-empty"><EmptyHeader><EmptyTitle>No focus profiles</EmptyTitle><EmptyDescription>Add a profile to choose what a session blocks.</EmptyDescription></EmptyHeader><EmptyContent><Button variant="outline" size="sm" onClick={onEdit}>Add a profile</Button></EmptyContent></Empty>
  }
  return <div className="settings-body settings-grid focus-grid">
    <SettingsCard title="Start a focus session" className="focus-start">
      <form className="focus-start__form" onSubmit={event => void start(event)} noValidate>
        <Field>
          <FieldLabel htmlFor="focus-profile">Profile</FieldLabel>
          <Select value={selected} onValueChange={setProfile}>
            <SelectTrigger id="focus-profile" aria-label="Profile"><SelectValue /></SelectTrigger>
            <SelectContent>{focus.profiles.map(item => <SelectItem value={item.id} key={item.id}>{item.emoji ? `${item.emoji} ` : ''}{item.name}</SelectItem>)}</SelectContent>
          </Select>
        </Field>
        <Field data-invalid={Boolean(customError) || undefined}>
          <FieldLabel id="focus-length-label">Length</FieldLabel>
          <div className="focus-length">
            <ToggleGroup type="single" variant="outline" className="focus-presets" aria-labelledby="focus-length-label" value={preset === null ? '' : String(preset)}
              onValueChange={value => { if (value) { setPreset(Number(value)); setCustom(''); setCustomError(null) } }}>
              {PRESETS.map(value => <ToggleGroupItem key={value} value={String(value)} aria-label={`${value} minutes`}>{value}m</ToggleGroupItem>)}
            </ToggleGroup>
            <div className="focus-custom">
              <Input id="focus-custom" type="number" inputMode="numeric" min={1} max={CUSTOM_MAX} step={1} placeholder="Custom" aria-label="Custom length in minutes"
                value={custom} aria-invalid={Boolean(customError)} aria-describedby={customError ? 'focus-custom-error' : undefined}
                onChange={event => { setCustom(event.target.value); setPreset(event.target.value ? null : 45); setCustomError(null) }} />
              <span className="settings-muted" aria-hidden="true">min</span>
            </div>
          </div>
          {customError && <FieldError id="focus-custom-error">{customError}</FieldError>}
        </Field>
        <div className="focus-start__foot">
          <span className="settings-muted tabular-nums">{valid ? `${span(minutes * 60_000)} · ends at ${time(Date.now() + minutes * 60_000)}` : 'Choose a length'}</span>
          <ActionButton type="submit" tone="primary" busy={busy}><Play />Start focus</ActionButton>
        </div>
        {error && <InlineError>{error}</InlineError>}
      </form>
    </SettingsCard>
    <SettingsCard title="Selected profile" className="focus-profile" aside={rules && <Badge variant="outline" className="focus-mode">{rules.mode === 'allow' ? 'Allow list' : 'Block list'}</Badge>}>
      {rules ? <div className="setting-rows focus-profile__rows">
        <SettingRow label={rules.mode === 'allow' ? 'Allowed apps' : 'Blocked apps'} detail={<Chips items={rules.apps.map(app => app.proc)} empty="None listed" />} />
        <SettingRow label={rules.mode === 'allow' ? 'Allowed sites' : 'Blocked sites'} detail={<Chips items={rules.sites} empty="None listed" />} />
        <SettingRow label="Ending early" detail={FRICTION[config!.friction.mode](config!.friction.holdSeconds)} />
      </div> : <p className="settings-muted">Profile details are unavailable right now · the session can still start</p>}
      <div className="settings-foot focus-profile__foot">
        <span className="settings-muted">{rules ? profileRules(rules) : ''}</span>
        <Button variant="ghost" size="sm" onClick={onEdit}>Edit profile<ArrowRight /></Button>
      </div>
    </SettingsCard>
  </div>
}

function SessionActive({ bridge, focus, config, now, refresh }: { bridge: SystemBridge; focus: FocusSnapshot; config: GuardConfig | null; now: number; refresh(): Promise<void> }) {
  const [busy, setBusy] = useState(false)
  const [challenge, setChallenge] = useState<{ token: string; phrase: string; mode: FocusSnapshot['friction']['mode']; holdSeconds: number } | null>(null)
  const [typedPhrase, setTypedPhrase] = useState('')
  const [reason, setReason] = useState('')
  const [actionError, setActionError] = useState<string | null>(null)
  const [fieldErrors, setFieldErrors] = useState<{ phrase?: string; reason?: string }>({})
  const [holding, setHolding] = useState(false)
  const holdTimer = useRef<number | null>(null)
  useEffect(() => () => { if (holdTimer.current !== null) window.clearTimeout(holdTimer.current) }, [])

  const { state } = focus
  const name = focus.profiles.find(item => item.id === state.profileId)?.name ?? 'Focus session'
  const rules = config?.profiles.find(item => item.id === state.profileId)
  const remaining = state.endsAt ? state.endsAt - now : 0

  const act = async (action: () => Promise<void>) => {
    setBusy(true); setActionError(null)
    try { await action(); await refresh() } catch (error) { setActionError(message(error)) } finally { setBusy(false) }
  }
  const beginStop = () => void act(async () => {
    const next = await bridge.beginFocusStop()
    setChallenge({ ...next, ...focus.friction })
    setTypedPhrase(''); setReason(''); setFieldErrors({})
  })
  const confirmStop = () => {
    if (!challenge || busy) return
    const errors = validateFocusStop(challenge, typedPhrase, reason)
    setFieldErrors(errors)
    if (Object.keys(errors).length) return
    void act(async () => {
      await bridge.stopFocus(challenge.token, typedPhrase, reason)
      setChallenge(null); setTypedPhrase(''); setReason('')
    })
  }
  const stop = (event: FormEvent) => { event.preventDefault(); confirmStop() }
  const cancelHold = () => {
    if (holdTimer.current !== null) window.clearTimeout(holdTimer.current)
    holdTimer.current = null
    setHolding(false)
  }
  const beginHold = () => {
    if (!challenge || challenge.mode !== 'hold' || holding || busy) return
    const errors = validateFocusStop(challenge, typedPhrase, reason)
    setFieldErrors(errors)
    if (Object.keys(errors).length) return
    setHolding(true)
    holdTimer.current = window.setTimeout(() => {
      holdTimer.current = null
      setHolding(false)
      confirmStop()
    }, challenge.holdSeconds * 1_000)
  }

  return <div className="settings-body settings-stack">
    {/* The header's live dot already says Active; the card leads with the countdown. */}
    <SettingsCard title="Current session" className="focus-hero">
      <div className="focus-hero__clock">
        <span className="focus-hero__time tabular-nums" role="timer" aria-label={`${countdown(remaining)} remaining`}>{countdown(remaining)}</span>
        <span className="settings-detail tabular-nums">{name} · {state.startedAt === null ? 'start time unavailable' : `started ${time(state.startedAt)}`}{state.endsAt === null ? '' : ` · ends ${time(state.endsAt)}`}</span>
      </div>
      <div className="setting-rows">
        <SettingRow label="Rules" detail={profileRules(rules)}>{rules && <Badge variant="outline" className="focus-mode">{rules.mode === 'allow' ? 'Allow list' : 'Block list'}</Badge>}</SettingRow>
        {rules && <SettingRow label={rules.mode === 'allow' ? 'Allowed' : 'Blocked'} detail={<Chips items={[...rules.apps.map(app => app.proc), ...rules.sites]} empty="Nothing listed" />} />}
        <SettingRow label="Ending early" detail={FRICTION[focus.friction.mode](focus.friction.holdSeconds)} />
      </div>
      {!challenge && <div className="settings-foot">
        <span className="settings-muted">The session ends by itself at {state.endsAt === null ? 'its end time' : time(state.endsAt)}</span>
        <ActionButton variant="outline" busy={busy} onClick={beginStop}><StopCircle />End session early</ActionButton>
      </div>}
      {challenge && (
        <form className="focus-stop" onSubmit={stop} noValidate>
          <div className="focus-stop__heading"><h3>End this session early</h3><p className="settings-muted">Enter a reason to confirm this change.</p></div>
          {challenge.mode === 'phrase' && <>
            <div className="focus-stop__phrase" id="focus-stop-phrase"><span>Confirmation phrase</span><strong>{challenge.phrase}</strong></div>
            <Field data-invalid={Boolean(fieldErrors.phrase) || undefined}>
              <FieldLabel htmlFor="focus-stop-typed">Enter the confirmation phrase</FieldLabel>
              <Input id="focus-stop-typed" value={typedPhrase} onChange={event => { setTypedPhrase(event.target.value); setFieldErrors(current => ({ ...current, phrase: undefined })) }} autoComplete="off" autoCapitalize="off" spellCheck={false} aria-describedby={fieldErrors.phrase ? 'focus-stop-phrase focus-stop-phrase-error' : 'focus-stop-phrase'} aria-invalid={Boolean(fieldErrors.phrase)} aria-required="true" />
              {fieldErrors.phrase && <FieldError id="focus-stop-phrase-error">{fieldErrors.phrase}</FieldError>}
            </Field>
          </>}
          <Field data-invalid={Boolean(fieldErrors.reason) || undefined}>
            <FieldLabel htmlFor="focus-stop-reason">Reason</FieldLabel>
            <Textarea id="focus-stop-reason" value={reason} onChange={event => { setReason(event.target.value); setFieldErrors(current => ({ ...current, reason: undefined })) }} maxLength={300} rows={2} aria-describedby={fieldErrors.reason ? 'focus-stop-reason-error' : undefined} aria-invalid={Boolean(fieldErrors.reason)} aria-required="true" />
            {fieldErrors.reason && <FieldError id="focus-stop-reason-error">{fieldErrors.reason}</FieldError>}
          </Field>
          <div className="settings-actions focus-stop__actions">
            <ActionButton type="button" variant="outline" onClick={() => { cancelHold(); setChallenge(null); setFieldErrors({}); setActionError(null) }}>Keep working</ActionButton>
            {challenge.mode === 'hold' ? <ActionButton
              type="button"
              tone="danger" data-holding={holding || undefined}
              disabled={busy}
              onKeyDown={event => { if (event.key === ' ' || event.key === 'Enter') { event.preventDefault(); if (!event.repeat) beginHold() } }}
              onKeyUp={event => { if (event.key === ' ' || event.key === 'Enter') { event.preventDefault(); cancelHold() } }}
              onBlur={cancelHold}
              onPointerDown={beginHold}
              onPointerUp={cancelHold}
              onPointerLeave={cancelHold}
              onPointerCancel={cancelHold}
            >{holding ? 'Keep holding…' : `Hold for ${challenge.holdSeconds}s to stop`}</ActionButton> : <ActionButton type="submit" busy={busy} tone="danger">Confirm stop</ActionButton>}
          </div>
        </form>
      )}
      {actionError && <InlineError>{actionError}</InlineError>}
    </SettingsCard>
  </div>
}

const SESSION_END: Record<string, string> = { expired: 'Completed', stopped: 'Ended early', vigil: 'Ended by Vigil' }

/** One history row in words: what happened, and its note. */
export function historyEvent(entry: FocusHistoryEntry): { event: string; note: string } {
  if (entry.type === 'session') return { event: SESSION_END[entry.reason ?? ''] ?? 'Session ended', note: entry.detail ?? '' }
  if (entry.type === 'pass') return { event: 'App pass', note: entry.reason ?? '' }
  if (entry.type === 'site-pass') return { event: 'Site pass', note: entry.reason ?? '' }
  if (entry.type === 'block') return { event: 'Blocked', note: '' }
  const words = entry.type.replaceAll(/[_-]/g, ' ')
  return { event: words.charAt(0).toUpperCase() + words.slice(1), note: entry.reason ?? '' }
}

function HistoryTab({ focus, history, now, onStart }: { focus: FocusSnapshot; history: FocusHistory; now: number; onStart(): void }) {
  const names = new Map(focus.profiles.map(item => [item.id, item.name]))
  const at = (entry: FocusHistoryEntry) => entry.startedAt ?? entry.at
  const rows = [...history.entries].sort((left, right) => (at(right) ?? 0) - (at(left) ?? 0)).slice(0, 30)
  const { state } = focus
  const count = rows.length + (state.active ? 1 : 0)
  return <div className="settings-body settings-stack">
    <SettingsCard title="Recent focus history" className="focus-history" aside={<span className="settings-muted tabular-nums">{count ? `${count} ${count === 1 ? 'event' : 'events'}` : ''}</span>}>
      {count === 0
        ? <Empty className="focus-empty"><EmptyHeader><EmptyTitle>No focus history yet</EmptyTitle><EmptyDescription>Finished sessions, early stops and passes appear here.</EmptyDescription></EmptyHeader><EmptyContent><Button variant="outline" size="sm" onClick={onStart}>Start a session</Button></EmptyContent></Empty>
        : <Table className="focus-table">
          <TableHeader><TableRow><TableHead>When</TableHead><TableHead>Event</TableHead><TableHead>Profile</TableHead><TableHead className="focus-table__num">Length</TableHead><TableHead>Note</TableHead></TableRow></TableHeader>
          <TableBody>
            {state.active && <TableRow className="is-live">
              <TableCell className="tabular-nums">{state.startedAt === null ? '—' : when(state.startedAt)}</TableCell>
              <TableCell><StatusDot tone="ok">In progress</StatusDot></TableCell>
              <TableCell>{names.get(state.profileId ?? '') ?? 'Focus session'}</TableCell>
              <TableCell className="focus-table__num tabular-nums">{state.startedAt === null ? '—' : span(now - state.startedAt)}</TableCell>
              <TableCell className="settings-muted tabular-nums">{state.endsAt === null ? '' : `Ends ${time(state.endsAt)}`}</TableCell>
            </TableRow>}
            {rows.map((entry, index) => {
              const { event, note } = historyEvent(entry)
              const started = at(entry)
              return <TableRow key={`${entry.type}-${started}-${index}`}>
                <TableCell className="tabular-nums">{started === null ? '—' : when(started)}</TableCell>
                <TableCell>{event}</TableCell>
                <TableCell>{entry.profileId ? names.get(entry.profileId) ?? 'Removed profile' : '—'}</TableCell>
                <TableCell className="focus-table__num tabular-nums">{entry.startedAt !== null && entry.endedAt !== null ? span(entry.endedAt - entry.startedAt) : '—'}</TableCell>
                <TableCell className="focus-table__note">{note || <span className="settings-muted">—</span>}</TableCell>
              </TableRow>
            })}
          </TableBody>
        </Table>}
      {history.invalid > 0 && <p className="settings-muted">{history.invalid} unreadable {history.invalid === 1 ? 'entry was' : 'entries were'} skipped</p>}
    </SettingsCard>
  </div>
}
