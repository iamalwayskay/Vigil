import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import test from 'node:test'

import { DEFAULT_ROUTE, NAV_ROUTES, parseRoute, routeHref } from '../renderer/src/shell/routes.ts'

const read = relative => fs.readFileSync(new URL(`../${relative}`, import.meta.url), 'utf8')

test('the top dock lists four spaces: Overview, Timeline, Journal, Settings', () => {
  assert.equal(DEFAULT_ROUTE, 'summary')
  assert.deepEqual(NAV_ROUTES.map(route => route.id), ['summary', 'timeline', 'journal', 'settings'])
  assert.deepEqual(NAV_ROUTES.map(route => route.label), ['Overview', 'Timeline', 'Journal', 'Settings'])
  assert.doesNotMatch(read('renderer/src/shell/Navigation.tsx'), /focus:/)
})

test('Focus is a dateless space with Session, Profiles and History tabs, and old Goals links land on Overview', () => {
  assert.deepEqual(parseRoute('#/focus'), { id: 'focus', date: null })
  assert.deepEqual(parseRoute('#/focus?tab=profiles'), { id: 'focus', date: null, tab: 'profiles' })
  assert.deepEqual(parseRoute('#/focus?tab=history'), { id: 'focus', date: null, tab: 'history' })
  assert.deepEqual(parseRoute('#/focus/2026-10-29?tab=targets'), { id: 'focus', date: null })
  assert.equal(routeHref('focus', '2026-10-29', 'history'), '#/focus?tab=history')
  assert.equal(routeHref('goals', '2026-10-29'), '#/summary/2026-10-29')
  assert.deepEqual(parseRoute('#/goals'), { id: 'summary', date: null })
  // The legacy segment bar is gone: Focus owns its header like Settings.
  assert.doesNotMatch(read('renderer/src/shell/SpaceContent.tsx'), /SpaceSegments/)
  assert.doesNotMatch(read('renderer/src/shell/AppShell.tsx'), /SpaceSegments|tab === 'targets'/)
})

test('every Settings tab and legacy Settings hash still resolves', () => {
  assert.deepEqual(parseRoute('#/settings'), { id: 'settings', date: null })
  for (const tab of ['attribution', 'privacy', 'health']) {
    assert.deepEqual(parseRoute(`#/settings?tab=${tab}`), { id: 'settings', date: null, tab })
    assert.equal(routeHref('settings', null, tab), `#/settings?tab=${tab}`)
  }
  assert.deepEqual(parseRoute('#/capture'), { id: 'settings', date: null })
  assert.deepEqual(parseRoute('#/classification'), { id: 'settings', date: null, tab: 'attribution' })
  assert.deepEqual(parseRoute('#/data'), { id: 'settings', date: null, tab: 'privacy' })
  assert.deepEqual(parseRoute('#/privacy'), { id: 'settings', date: null, tab: 'privacy' })
  assert.deepEqual(parseRoute('#/health'), { id: 'settings', date: null, tab: 'health' })
  const space = read('renderer/src/shell/SpaceContent.tsx')
  assert.match(space, /<h1 className="settings-h1">Settings<\/h1>/)
  assert.doesNotMatch(read('renderer/src/system/SystemPages.tsx'), /title="Settings"|<h1>Settings/)
})

test('route parser accepts only dashboard routes and keeps a bounded civil date', () => {
  assert.deepEqual(parseRoute('#/timeline/2026-10-29'), { id: 'timeline', date: '2026-10-29' })
  assert.deepEqual(parseRoute('#/health'), { id: 'settings', date: null, tab: 'health' })
  assert.deepEqual(parseRoute('#/unknown'), { id: 'summary', date: null })
  assert.deepEqual(parseRoute('#/summary/../../etc'), { id: 'summary', date: null })
  assert.equal(routeHref('review', '2026-10-29'), '#/timeline/2026-10-29?tab=review')
  assert.equal(routeHref('capture', '2026-10-29'), '#/settings')
})

test('shell design contract: one 56 px top dock, a centred 1280 px page, Fibonacci radii, theme tokens and reduced motion', () => {
  const tokens = read('renderer/src/theme/vigil-tokens.css')
  const app = read('renderer/src/app.css')
  const navigation = read('renderer/src/shell/Navigation.tsx')
  const shell = read('renderer/src/shell/AppShell.tsx')
  const main = read('renderer/src/main.tsx')
  assert.match(tokens, /--v-titlebar-height:\s*56px/)
  assert.match(tokens, /--v-page-max:\s*1280px/)
  for (const [name, px] of [['xs', 3], ['sm', 5], ['md', 8], ['lg', 13], ['xl', 21]]) assert.match(tokens, new RegExp(`--v-radius-${name}:\\s*${px}px`))
  assert.doesNotMatch(tokens, /--v-dock-width/)
  assert.doesNotMatch(shell, /Sidebar/)
  assert.match(app, /\.vigil-content \{[^}]*scrollbar-gutter: stable/)
  assert.match(app, /\.vigil-page \{[^}]*max-width: var\(--v-page-max\)[^}]*margin: 0 auto/)
  assert.match(app, /@media \(max-width: 650px\) \{[\s\S]*\.vigil-nav \{[\s\S]*position: fixed;[\s\S]*bottom: 0;/)
  assert.match(tokens, /:root\[data-theme='light'\]/)
  assert.match(tokens, /prefers-reduced-motion:\s*reduce/)
  assert.match(navigation, /aria-current=/)
  assert.doesNotMatch(main, /<iframe\b/i)
})

test('renderer uses the exact bundled proportional JetBrains Sans family', () => {
  const sources = [
    'renderer/src/theme/plinth.css',
    'renderer/src/theme/vigil-tokens.css',
    'renderer/src/app.css',
    'renderer/src/system/system-pages.css',
    'renderer/src/summary-png.ts',
  ].map(read).join('\n')
  const manifest = JSON.parse(read('package.json'))
  assert.match(sources, /font-family:\s*'JetBrains Sans'/)
  assert.doesNotMatch(sources, /@fontsource|JetBrains Mono|\bInter(?: Variable)?\b/)
  assert.equal(manifest.dependencies?.['@fontsource-variable/jetbrains-mono'], undefined)
  const fonts = {
    'JetBrainsSans-Regular.woff2': '09cb3718992780e0bec7d3e0e1ed5c8ff2e47408af44de7bc033dcf86c87ab77',
    'JetBrainsSans-Medium.woff2': '1c4f5399bf06cb3c56ba6be298295a039c31da0582d8cdc10cbdf4c6716876ca',
    'JetBrainsSans-SemiBold.woff2': '21f301bf5c4a918ed6650b707b327a5b4f79b6f5c9e4b678b152c26689afcdc5',
    'JetBrainsSans-Bold.woff2': '4dbb0fc7958d56abb13e9ede48a0e91c7f5e3aaa525783b6ca12b2db3490de1b',
  }
  for (const [name, expected] of Object.entries(fonts)) {
    const bytes = fs.readFileSync(new URL(`../renderer/src/theme/fonts/${name}`, import.meta.url))
    assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), expected)
  }
})
