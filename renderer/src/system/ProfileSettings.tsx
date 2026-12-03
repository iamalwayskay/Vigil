/**
 * Focus → Profiles: the guard profiles editor, built from the Settings kit. One card picks
 * and names the profile and its rule mode; then applications, websites, schedules and the
 * early-stop friction, one card each; one sticky save bar. Unsaved, valid changes are saved
 * when the editor closes (tab switch, route change, page hide), so nothing typed is lost.
 */
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Plus, Trash2, X } from 'lucide-react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Skeleton } from '@/components/ui/skeleton'
import type { GuardConfig, GuardProfile, RunningApp, SystemBridge } from '../bridge.ts'
import { isProtectedProc, sanitizeDomain, validateConfig } from '../../../shared/config.mjs'
import { SettingRow, SettingsCard } from './settings-ui.tsx'

type Schedule = GuardConfig['schedules'][number]

/** Monday first; the guard counts Sunday as 0. */
const DAYS: [number, string, string][] = [[1, 'M', 'Monday'], [2, 'T', 'Tuesday'], [3, 'W', 'Wednesday'], [4, 'T', 'Thursday'], [5, 'F', 'Friday'], [6, 'S', 'Saturday'], [0, 'S', 'Sunday']]
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/
const PROC = /^[A-Za-z0-9._+-]{1,64}$/

/** Plain-words problems that would stop a save, checked before the guard sees the file. */
export function profileIssues(config: GuardConfig): string[] {
  const issues = new Set<string>()
  for (const profile of config.profiles) {
    const name = profile.name.trim() || 'A profile'
    if (!profile.name.trim()) issues.add('Every profile needs a name')
    for (const app of profile.apps) {
      if (!app.proc.trim()) issues.add(`${name}: an application row is empty`)
      else if (isProtectedProc(app.proc)) issues.add(`${name}: “${app.proc}” is a protected system process and cannot be listed`)
      else if (!PROC.test(app.proc)) issues.add(`${name}: “${app.proc}” is not an executable name (letters, digits, . _ + -)`)
    }
    for (const site of profile.sites) if (sanitizeDomain(site) === null) issues.add(`${name}: “${site}” is not a domain`)
  }
  for (const schedule of config.schedules) {
    if (!schedule.days.length) issues.add('Pick at least one day for each schedule')
    if (!HHMM.test(schedule.start) || !HHMM.test(schedule.end)) issues.add('Schedule times are 24-hour HH:MM, for example 09:00')
    else if (schedule.start === schedule.end) issues.add('A schedule needs different start and end times')
  }
  const hold = config.friction.holdSeconds
  if (!Number.isInteger(hold) || hold < 5 || hold > 600) issues.add('Hold duration is 5 to 600 seconds')
  if (!issues.size) for (const error of validateConfig(config).errors) issues.add(error)
  return [...issues]
}

function linesToSites(text: string): string[] {
  const values = text.split('\n').map(value => value.trim()).filter(Boolean)
  return [...new Set(values.map(value => sanitizeDomain(value) ?? value))]
}

export function ProfileSettings({ bridge, initialProfileId, activeId: activeFromPage, onSaved }: {
  bridge: SystemBridge
  initialProfileId?: string
  /** The running session's profile from the page's poll; `undefined` until the page knows. */
  activeId?: string | null
  onSaved?: () => void
}) {
  const [draft, setDraft] = useState<GuardConfig | null>(null)
  const [saved, setSaved] = useState('')
  const [selected, setSelected] = useState('')
  const [loadedActive, setLoadedActive] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [issues, setIssues] = useState<string[]>([])
  const [note, setNote] = useState<string | null>(null)
  const [sitesText, setSitesText] = useState('')
  const [runningApps, setRunningApps] = useState<RunningApp[]>([])
  const [reloadKey, setReloadKey] = useState(0)
  const activeId = activeFromPage !== undefined ? activeFromPage : loadedActive

  useEffect(() => {
    let alive = true
    setError(null)
    void Promise.all([
      bridge.getConfig(),
      bridge.getFocus(),
      bridge.getRunningApps ? bridge.getRunningApps().catch(() => []) : Promise.resolve([]),
    ]).then(([value, focus, apps]) => {
      if (!alive) return
      const first = value.profiles.find(row => row.id === initialProfileId) ?? value.profiles[0]!
      setDraft(value); setSaved(JSON.stringify(value)); setSelected(first.id)
      setSitesText(first.sites.join('\n')); setLoadedActive(focus.state.active ? focus.state.profileId : null)
      setRunningApps(apps)
    }).catch(reason => { if (alive) setError(reason instanceof Error ? reason.message : 'Could not load focus profiles') })
    return () => { alive = false }
    // The initial profile only matters for the first read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bridge, reloadKey])

  const profile = draft?.profiles.find(value => value.id === selected)
  const dirty = draft !== null && (JSON.stringify(draft) !== saved || sitesText !== (profile?.sites.join('\n') ?? ''))
  /** The draft with the websites box folded into the selected profile. */
  const complete = (value: GuardConfig): GuardConfig => ({ ...value, profiles: value.profiles.map(row => row.id === selected ? { ...row, sites: linesToSites(sitesText) } : row) })

  // Unmount flush: the latest draft, saved once on close when it changed and is valid.
  const latest = useRef<{ value: GuardConfig; dirty: boolean } | null>(null)
  latest.current = draft ? { value: complete(draft), dirty } : null
  const savedHook = useRef(onSaved)
  savedHook.current = onSaved
  useEffect(() => {
    const flush = () => {
      const pending = latest.current
      if (!pending?.dirty || profileIssues(pending.value).length) return
      latest.current = { ...pending, dirty: false }
      void bridge.saveConfig(pending.value).then(() => savedHook.current?.(), () => {})
    }
    window.addEventListener('pagehide', flush)
    return () => { window.removeEventListener('pagehide', flush); flush() }
  }, [bridge])

  const change = (next: GuardConfig) => { setDraft(next); setNote(null); setIssues([]) }
  const updateProfile = (patch: Partial<GuardProfile>) => {
    if (draft) change({ ...draft, profiles: draft.profiles.map(row => row.id === selected ? { ...row, ...patch } : row) })
  }
  const updateSchedule = (id: string, patch: Partial<Schedule>) => {
    if (draft) change({ ...draft, schedules: draft.schedules.map(row => row.id === id ? { ...row, ...patch } : row) })
  }
  const selectProfile = (id: string) => {
    if (!draft || !profile) return
    setDraft(complete(draft))
    setSelected(id); setSitesText(draft.profiles.find(value => value.id === id)!.sites.join('\n')); setNote(null)
  }
  const addProfile = () => {
    if (!draft || draft.profiles.length >= 50) return
    const next: GuardProfile = { id: `profile-${crypto.randomUUID()}`, name: 'New profile', mode: 'block', apps: [], sites: [] }
    change({ ...complete(draft), profiles: [...complete(draft).profiles, next] })
    setSelected(next.id); setSitesText('')
  }
  const scheduleCount = draft?.schedules.filter(value => value.profileId === selected).length ?? 0
  const deleteReason = !draft ? null : selected === activeId ? 'This profile is in an active session'
    : scheduleCount ? `${scheduleCount} ${scheduleCount === 1 ? 'schedule uses' : 'schedules use'} this profile`
    : draft.profiles.length <= 1 ? 'Keep at least one profile' : null
  const removeProfile = () => {
    if (!draft || deleteReason) return
    const profiles = draft.profiles.filter(value => value.id !== selected)
    change({ ...draft, profiles }); setSelected(profiles[0]!.id); setSitesText(profiles[0]!.sites.join('\n'))
  }
  const addSchedule = () => {
    if (!draft || draft.schedules.length >= 100) return
    change({ ...draft, schedules: [...draft.schedules, { id: `schedule-${crypto.randomUUID()}`, profileId: selected, days: [1, 2, 3, 4, 5], start: '09:00', end: '12:00', enabled: true }] })
  }
  const save = async (event: FormEvent) => {
    event.preventDefault()
    if (!draft) return
    const value = complete(draft)
    const problems = profileIssues(value)
    setIssues(problems); setNote(null); setError(null)
    if (problems.length) return
    setBusy(true)
    try {
      await bridge.saveConfig(value)
      const actual = await bridge.getConfig()
      setDraft(actual); setSaved(JSON.stringify(actual)); setSitesText(actual.profiles.find(row => row.id === selected)?.sites.join('\n') ?? '')
      setNote('Profiles saved'); onSaved?.()
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not save focus profiles') }
    finally { setBusy(false) }
  }

  if (!draft || !profile) {
    return error
      ? <Empty className="focus-empty settings-body"><EmptyHeader><EmptyTitle>Focus profiles are unavailable</EmptyTitle><EmptyDescription>{error}</EmptyDescription></EmptyHeader><EmptyContent><Button variant="outline" size="sm" onClick={() => setReloadKey(value => value + 1)}>Try again</Button></EmptyContent></Empty>
      : <div className="settings-body" role="status" aria-label="Loading focus profiles"><Skeleton className="settings-loading" /></div>
  }
  const locked = profile.id === activeId
  const mode = profile.mode ?? 'block'
  const schedules = draft.schedules.filter(value => value.profileId === selected)
  const otherSchedules = draft.schedules.length - schedules.length
  const siteCount = linesToSites(sitesText).length
  const status = busy ? 'Saving…' : error ? null : note ? note : dirty ? 'Unsaved changes' : 'All changes saved'

  return <form className="settings-body focus-profiles" onSubmit={event => void save(event)} noValidate>
    <fieldset disabled={busy} className="focus-profiles__fields">
      <SettingsCard title="Profile" className="focus-profiles__profile" aside={<>
        <Button type="button" variant="ghost" size="sm" onClick={addProfile} disabled={draft.profiles.length >= 50}><Plus />Add profile</Button>
        <Button type="button" variant="ghost" size="sm" onClick={removeProfile} disabled={!!deleteReason} title={deleteReason ?? undefined}><Trash2 />Remove</Button>
      </>}>
        <div className="setting-rows">
          <SettingRow label="Editing" detail={deleteReason ?? `${draft.profiles.length} of 50 profiles`} labelId="profile-pick-label">
            <Select value={selected} onValueChange={selectProfile}>
              <SelectTrigger className="focus-profiles__select" aria-labelledby="profile-pick-label"><SelectValue /></SelectTrigger>
              <SelectContent>{draft.profiles.map(value => <SelectItem key={value.id} value={value.id}>{value.name || 'Unnamed profile'}</SelectItem>)}</SelectContent>
            </Select>
          </SettingRow>
          <SettingRow label="Name" labelId="profile-name-label">
            <Input id="profile-name" className="focus-profiles__name" aria-labelledby="profile-name-label" value={profile.name} maxLength={120} required onChange={event => updateProfile({ name: event.target.value })} />
          </SettingRow>
          <SettingRow label="Rule mode" labelId="profile-mode-label" detail={locked ? 'Locked while this profile’s session runs'
            : mode === 'allow' ? 'Only listed apps and sites run · protected system apps stay available' : 'Listed apps and sites are blocked during a session'}>
            <ToggleGroup type="single" variant="outline" size="sm" className="focus-profiles__mode" aria-labelledby="profile-mode-label" disabled={locked}
              value={mode} onValueChange={value => { if (value) updateProfile({ mode: value as 'block' | 'allow' }) }}>
              <ToggleGroupItem value="block">Block</ToggleGroupItem>
              <ToggleGroupItem value="allow">Allow</ToggleGroupItem>
            </ToggleGroup>
          </SettingRow>
        </div>
      </SettingsCard>

      <div className="settings-grid focus-profiles__grid">
        <SettingsCard title="Applications" className="focus-apps-card" aside={<>
          <span className="settings-muted tabular-nums">{profile.apps.length}</span>
          {(() => {
            const listed = new Set(profile.apps.map(a => a.proc.toLowerCase()))
            const pickable = runningApps.filter(app => !isProtectedProc(app.key) && !listed.has(app.key.toLowerCase()) && (mode !== 'allow' || app.desktopMatched))
            if (!pickable.length || profile.apps.length >= 500) return null
            return <Select value="" onValueChange={proc => { if (proc) updateProfile({ apps: [...profile.apps, { proc, mode: 'freeze' }] }) }}>
              <SelectTrigger aria-label="Pick running app" className="h-8 w-auto min-w-[140px]"><SelectValue placeholder="Pick running app" /></SelectTrigger>
              <SelectContent>{pickable.map(app => <SelectItem key={app.key} value={app.key}>{app.displayName === app.key ? app.key : `${app.displayName} (${app.key})`}</SelectItem>)}</SelectContent>
            </Select>
          })()}
          <Button type="button" variant="ghost" size="sm" disabled={profile.apps.length >= 500} onClick={() => updateProfile({ apps: [...profile.apps, { proc: '', mode: 'freeze' }] })}><Plus />Add</Button>
        </>}>
          <p className="settings-muted">Executable names as in the process list, for example <span className="settings-strong">discord</span> · protected system processes are never blocked</p>
          {profile.apps.length === 0
            ? <p className="settings-muted">No applications listed</p>
            : <ul className="focus-apps">{profile.apps.map((app, index) => <li key={index}>
              <Input aria-label={`Application ${index + 1} executable`} value={app.proc} maxLength={64} placeholder="executable" autoCapitalize="off" spellCheck={false}
                onChange={event => updateProfile({ apps: profile.apps.map((value, at) => at === index ? { ...value, proc: event.target.value.trim() } : value) })} />
              <Select value={app.mode} onValueChange={value => updateProfile({ apps: profile.apps.map((row, at) => at === index ? { ...row, mode: value as 'kill' | 'freeze' } : row) })}>
                <SelectTrigger aria-label={`Application ${index + 1} block action`}><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="freeze">Pause it</SelectItem><SelectItem value="kill">Close it</SelectItem></SelectContent>
              </Select>
              <Button type="button" variant="ghost" size="icon" aria-label={`Remove application ${index + 1}`} onClick={() => updateProfile({ apps: profile.apps.filter((_, at) => at !== index) })}><X /></Button>
            </li>)}</ul>}
        </SettingsCard>

        <SettingsCard title="Websites" className="focus-sites-card" aside={<span className="settings-muted tabular-nums">{siteCount}</span>}>
          <Field>
            <FieldLabel htmlFor="profile-websites" className="settings-muted">One domain or address per line</FieldLabel>
            <Textarea id="profile-websites" rows={7} value={sitesText} placeholder={'youtube.com\nreddit.com'} autoCapitalize="off" spellCheck={false}
              onChange={event => { setSitesText(event.target.value); setNote(null); setIssues([]) }} />
          </Field>
        </SettingsCard>

        <SettingsCard title="Schedules" className="focus-schedules-card" aside={<Button type="button" variant="ghost" size="sm" disabled={draft.schedules.length >= 100} onClick={addSchedule}><Plus />Add</Button>}>
          {schedules.length === 0
            ? <p className="settings-muted">No schedules · this profile starts only when you start it</p>
            : <ul className="focus-schedules">{schedules.map((schedule, index) => <li key={schedule.id}>
              <ToggleGroup type="multiple" variant="outline" size="sm" className="focus-days" aria-label={`Schedule ${index + 1} days`}
                value={schedule.days.map(String)} onValueChange={values => updateSchedule(schedule.id, { days: values.map(Number).sort((a, b) => a - b) })}>
                {DAYS.map(([day, short, long]) => <ToggleGroupItem key={day} value={String(day)} aria-label={long}>{short}</ToggleGroupItem>)}
              </ToggleGroup>
              <span className="focus-times">
                <Input aria-label={`Schedule ${index + 1} start, 24-hour`} className="focus-time tabular-nums" value={schedule.start} maxLength={5} inputMode="numeric" placeholder="09:00"
                  onChange={event => updateSchedule(schedule.id, { start: event.target.value })} />
                <span className="settings-muted" aria-hidden="true">–</span>
                <Input aria-label={`Schedule ${index + 1} end, 24-hour`} className="focus-time tabular-nums" value={schedule.end} maxLength={5} inputMode="numeric" placeholder="12:00"
                  onChange={event => updateSchedule(schedule.id, { end: event.target.value })} />
              </span>
              <Switch aria-label={`Schedule ${index + 1} on`} checked={schedule.enabled} onCheckedChange={enabled => updateSchedule(schedule.id, { enabled })} />
              <Button type="button" variant="ghost" size="icon" aria-label={`Remove schedule ${index + 1}`} onClick={() => change({ ...draft, schedules: draft.schedules.filter(row => row.id !== schedule.id) })}><X /></Button>
            </li>)}</ul>}
          {otherSchedules > 0 && <p className="settings-muted">{otherSchedules} more {otherSchedules === 1 ? 'schedule belongs' : 'schedules belong'} to other profiles</p>}
        </SettingsCard>

        <SettingsCard title="Ending sessions early" className="focus-friction-card">
          <div className="setting-rows">
            <SettingRow label="Challenge" detail="A written reason is always required, also for app passes" labelId="friction-label">
              <Select value={draft.friction.mode} onValueChange={value => change({ ...draft, friction: { ...draft.friction, mode: value as GuardConfig['friction']['mode'] } })}>
                <SelectTrigger className="focus-profiles__challenge" aria-labelledby="friction-label"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="phrase">Type a phrase</SelectItem>
                  <SelectItem value="hold">Hold the button</SelectItem>
                  <SelectItem value="none">Reason only</SelectItem>
                </SelectContent>
              </Select>
            </SettingRow>
            {draft.friction.mode === 'hold' && <SettingRow label="Hold for" detail="5 to 600 seconds" labelId="hold-label">
              <span className="focus-seconds">
                <Input id="hold-seconds" type="number" aria-labelledby="hold-label" min={5} max={600} step={1} required value={draft.friction.holdSeconds}
                  onChange={event => change({ ...draft, friction: { ...draft.friction, holdSeconds: Number(event.target.value) } })} />
                <span className="settings-muted" aria-hidden="true">s</span>
              </span>
            </SettingRow>}
            <SettingRow label="Notifications" labelId="notify-label">
              <ToggleGroup type="single" variant="outline" size="sm" aria-labelledby="notify-label" value={draft.notifications}
                onValueChange={value => { if (value) change({ ...draft, notifications: value as GuardConfig['notifications'] }) }}>
                <ToggleGroupItem value="normal">Normal</ToggleGroupItem>
                <ToggleGroupItem value="quiet">Quiet</ToggleGroupItem>
              </ToggleGroup>
            </SettingRow>
          </div>
        </SettingsCard>
      </div>

      <div className="attribution-save focus-save">
        {status && <span className={dirty && !note ? 'settings-detail' : 'settings-muted'} role="status">{status}</span>}
        <Button type="submit" disabled={busy || !dirty}>Save changes</Button>
        {(issues.length > 0 || error) && <Alert variant="destructive" role="alert" className="attribution-save__error"><AlertDescription>
          {error ?? <ul className="focus-issues">{issues.map(issue => <li key={issue}>{issue}</li>)}</ul>}
        </AlertDescription></Alert>}
      </div>
    </fieldset>
  </form>
}
