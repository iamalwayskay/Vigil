import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const { SystemPage } = await import('../renderer/src/system/SystemPages.tsx')
const { SettingsSpace, SETTINGS_TABS } = await import('../renderer/src/shell/SpaceContent.tsx')

const bridge = new Proxy({}, { get: () => async () => ({}) })
const appearance = { theme: 'dark', preference: 'system', setPreference() {} }
const h1s = html => html.match(/<h1\b[^>]*>.*?<\/h1>/g) ?? []

for (const [tab, label] of [[undefined, 'Session'], ['profiles', 'Profiles'], ['history', 'History']]) {
  test(`Focus (${label}) has Settings' one-row header: one h1 and the three tabs beside it`, () => {
    const html = renderToStaticMarkup(React.createElement(SystemPage, { route: 'focus', tab, bridge }))
    assert.deepEqual(h1s(html).map(tag => tag.replace(/<[^>]+>/g, '')), ['Focus'])
    const head = html.match(/<header class="settings-head">[\s\S]*?<\/header>/)?.[0] ?? ''
    assert.match(head, /<h1 class="settings-h1">Focus<\/h1>/)
    assert.equal((head.match(/role="radio"/g) ?? []).length, 3)
    for (const name of ['Session', 'Profiles', 'History']) assert.ok(head.includes(`>${name}</button>`), name)
    assert.match(head, new RegExp(`aria-checked="true"[^>]*>${label}<`))
    assert.match(html, /^<div class="settings focus">/)
    assert.doesNotMatch(html, /<hr\b|class="[^"]*\bsystem-(panel|page)\b|iframe|webview/i)
  })
}

test('Focus helpers: 24-hour countdown digits, lengths and history in words', async () => {
  const { countdown, span, historyEvent, PRESETS, FOCUS_TABS } = await import('../renderer/src/system/FocusPage.tsx')
  assert.deepEqual(FOCUS_TABS.map(([, label]) => label), ['Session', 'Profiles', 'History'])
  assert.deepEqual([...PRESETS], [25, 45, 60, 90])
  assert.equal(countdown(25 * 60_000), '25:00')
  assert.equal(countdown(59_001), '01:00')
  assert.equal(countdown(3_723_000), '1:02:03')
  assert.equal(countdown(-5), '00:00')
  assert.equal(span(65 * 60_000), '1h 05m')
  assert.equal(span(25 * 60_000), '25m')
  const entry = { at: null, startedAt: 1, endedAt: 2, profileId: 'deep-work' }
  assert.deepEqual(historyEvent({ ...entry, type: 'session', reason: 'expired' }), { event: 'Completed', note: '' })
  assert.deepEqual(historyEvent({ ...entry, type: 'session', reason: 'stopped' }), { event: 'Ended early', note: '' })
  assert.deepEqual(historyEvent({ ...entry, type: 'pass', reason: 'Need the build log' }), { event: 'App pass', note: 'Need the build log' })
  assert.deepEqual(historyEvent({ ...entry, type: 'site-pass', reason: 'Docs' }), { event: 'Site pass', note: 'Docs' })
})

test('Focus profiles: protected processes, bad domains and bad schedules are named before the guard sees them', async () => {
  const { profileIssues } = await import('../renderer/src/system/ProfileSettings.tsx')
  const { DEFAULT_CONFIG } = await import('../shared/config.mjs')
  const good = structuredClone(DEFAULT_CONFIG)
  good.profiles[0].apps = [{ proc: 'discord', mode: 'freeze' }]
  good.schedules = [{ id: 's1', profileId: good.profiles[0].id, days: [1, 2], start: '09:00', end: '12:00', enabled: true }]
  assert.deepEqual(profileIssues(good), [])
  const bad = structuredClone(good)
  bad.profiles[0].apps = [{ proc: 'systemd', mode: 'kill' }, { proc: '', mode: 'freeze' }]
  bad.profiles[0].sites = ['not a domain']
  bad.schedules[0] = { ...bad.schedules[0], days: [], start: '9:00' }
  bad.friction.holdSeconds = 2
  const issues = profileIssues(bad).join('\n')
  assert.match(issues, /“systemd” is a protected system process/)
  assert.match(issues, /an application row is empty/)
  assert.match(issues, /“not a domain” is not a domain/)
  assert.match(issues, /Pick at least one day/)
  assert.match(issues, /24-hour HH:MM/)
  assert.match(issues, /Hold duration is 5 to 600 seconds/)
})

test('Focus keeps its invariants: friction-gated stop, unmount flush, active-profile lock, Settings kit only', () => {
  const page = fs.readFileSync(new URL('../renderer/src/system/FocusPage.tsx', import.meta.url), 'utf8')
  const profiles = fs.readFileSync(new URL('../renderer/src/system/ProfileSettings.tsx', import.meta.url), 'utf8')
  assert.match(page, /bridge\.beginFocusStop\(\)/)
  assert.match(page, /validateFocusStop\(challenge, typedPhrase, reason\)/)
  assert.match(page, /bridge\.stopFocus\(challenge\.token, typedPhrase, reason\)/)
  assert.match(page, /Hold for \$\{challenge\.holdSeconds\}s to stop/)
  assert.match(profiles, /return \(\) => \{ window\.removeEventListener\('pagehide', flush\); flush\(\) \}/)
  assert.match(profiles, /const locked = profile\.id === activeId/)
  assert.match(profiles, /disabled=\{locked\}/)
  assert.match(profiles, /sanitizeDomain/)
  for (const source of [page, profiles]) {
    assert.match(source, /SettingsCard/)
    assert.doesNotMatch(source, /system-panel|innerHTML|hour12: true|hourCycle: 'h12'/)
  }
})

for (const route of ['capture', 'classification', 'data', 'privacy', 'health', 'settings']) {
  test(`Settings tab body ${route} adds no heading of its own and is built from cards`, () => {
    const html = renderToStaticMarkup(React.createElement(SystemPage, { route, bridge, appearance }))
    assert.equal(h1s(html).length, 0)
    assert.match(html, /class="[^"]*settings-card/)
    assert.doesNotMatch(html, /<hr\b|class="[^"]*\bsystem-panel\b/)
    assert.doesNotMatch(html, /iframe|webview/i)
  })
}

for (const [tab] of SETTINGS_TABS) {
  test(`Settings header (${tab || 'default'}) is one h1 with the four tabs beside it`, () => {
    const html = renderToStaticMarkup(React.createElement(SettingsSpace, { tab: tab || undefined, system: bridge, appearance }))
    assert.deepEqual(h1s(html).map(tag => tag.replace(/<[^>]+>/g, '')), ['Settings'])
    const head = html.match(/<header class="settings-head">[\s\S]*?<\/header>/)?.[0] ?? ''
    for (const label of ['Capture &amp; General', 'Attribution &amp; Categories', 'Privacy &amp; Data', 'Health']) assert.ok(head.includes(label), label)
    assert.equal((head.match(/role="radio"/g) ?? []).length, 4)
    assert.match(head, new RegExp(`aria-checked="true"[^>]*aria-label="${SETTINGS_TABS.find(([id]) => id === tab)[1].replace('&', '&amp;')}"`))
  })
}

test('Capture & General shows the capture control, the four sources and General, without the guard editor', async () => {
  const { createFixtureSystem } = await import('../renderer/src/dev/mockBridge.ts')
  const html = renderToStaticMarkup(React.createElement(SystemPage, { route: 'capture', bridge: createFixtureSystem(), appearance }))
  for (const title of ['Capture', 'Tracking sources', 'General']) assert.match(html, new RegExp(`<h2[^>]*>${title}</h2>`))
  for (const label of ['Active windows', 'Browser URLs &amp; domains', 'Screenshots', 'Input activity totals', 'Theme', 'System', 'Dark', 'Light']) assert.ok(html.includes(label), label)
  assert.doesNotMatch(html, /href="#\/focus"/)
  assert.doesNotMatch(html, /Focus settings|Not available in the preview/)
})

test('Focus history preserves typed early-stop detail notes', async () => {
  const { historyEvent } = await import('../renderer/src/system/FocusPage.tsx')
  assert.deepEqual(
    historyEvent({ type: 'session', at: null, startedAt: 1, endedAt: 2, profileId: 'p1', reason: 'stopped', detail: 'Urgent call' }),
    { event: 'Ended early', note: 'Urgent call' },
  )
  assert.deepEqual(
    historyEvent({ type: 'session', at: null, startedAt: 1, endedAt: 2, profileId: 'p1', reason: 'expired', detail: null }),
    { event: 'Completed', note: '' },
  )
})
