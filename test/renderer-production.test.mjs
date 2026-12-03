import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const read = path => readFile(new URL(`../renderer/${path}`, import.meta.url), 'utf8')

test('production entry connects only the real preload and never imports fixtures', async () => {
  const main = await read('src/main.tsx')
  assert.match(main, /const tw = window\.tw \?\? browserBridge\(\)/)
  assert.match(main, /connectRendererBridge\(tw\)/)
  assert.doesNotMatch(main, /from\s+['"][^'"]*(?:mock|fixture)/i)
  assert.doesNotMatch(main, /createFixtureBridge|main\.dev/)
  assert.doesNotMatch(main, /fixtureSummary/i)
})

test('development fixtures are isolated to the dev entry and mock module', async () => {
  const dev = await read('src/main.dev.tsx')
  const mock = await read('src/dev/mockBridge.ts')
  const index = await read('index.html')
  const indexDev = await read('index.dev.html')
  assert.match(dev, /createFixtureBridge/)
  assert.match(dev, /\.\/dev\/mockBridge\.ts/)
  assert.match(mock, /Development-only bridge/)
  assert.match(index, /src\/main\.tsx/)
  assert.doesNotMatch(index, /main\.dev|mockBridge/)
  assert.match(indexDev, /src\/main\.dev\.tsx/)
})

test('a missing preload throws instead of returning sample data', async () => {
  const { connectRendererBridge } = await import('../renderer/src/bridge.ts')
  assert.throws(() => connectRendererBridge(undefined), { code: 'BRIDGE_UNAVAILABLE' })
  assert.throws(() => connectRendererBridge({}), { code: 'BRIDGE_UNAVAILABLE' })
  assert.throws(() => connectRendererBridge(Object.fromEntries([
    'readDay', 'navigateDay', 'readEvidence', 'readScreenshot',
    'correctReview', 'saveTargets', 'setZoom',
  ].map(key => [key, () => {}]))), { code: 'BRIDGE_UNAVAILABLE' })
})

test('readDay failures surface to the board; there is no catch-to-fixture path', async () => {
  const { connectRendererBridge } = await import('../renderer/src/bridge.ts')
  const methods = {
    readDay: async () => { throw new Error('native read failed') },
    readPeriod: async () => null,
    navigateDay: async () => ({ date: '2026-10-22' }),
    readEvidence: async () => ({}),
    readScreenshot: async () => ({ dataUrl: 'data:image/webp;base64,AAAA', width: 1, height: 1 }),
    correctReview: async () => ({}),
    saveTargets: async value => value,
    setZoom: async ({ zoom }) => ({ zoom }),
    exportPng: async () => ({ saved: true }),
  }
  const api = connectRendererBridge(methods)
  await assert.rejects(api.getDay('2026-10-22'), /native read failed/)
})

test('the bridge source has no fixture module and no fallback dataset', async () => {
  const bridge = await read('src/bridge.ts')
  assert.doesNotMatch(bridge, /import[\s\S]*from\s+['"][^'"]*(?:fixture|mock)/i)
  assert.doesNotMatch(bridge, /sample:\s*true|fixtureSummary|fixtureWeek|fixtureStandup/)
})
