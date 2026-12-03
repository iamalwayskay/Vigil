import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { TrackingControls } from '../renderer/src/system/TrackingControls.tsx';
import { AttributionSettings, watchModelDownload } from '../renderer/src/system/AttributionSettings.tsx';
import { createFixtureSystem } from '../renderer/src/dev/mockBridge.ts';
import { connectSystemBridge } from '../renderer/src/bridge.ts';
import { CHANNELS, validateModelConfig, validateModelHardware, validateModelDetection, validateRules } from '../shared/app-channels.mjs';

const fixture = createFixtureSystem();
test('attribution has an explicit initial loading state', () => {
  const html = renderToStaticMarkup(React.createElement(AttributionSettings, { bridge: fixture }));
  assert.match(html, /role="status"/);
  assert.match(html, /Loading attribution settings/);
});

test('capture source rows use truthful status and expose only the writable policy', async () => {
  const value = await fixture.getCapture();
  const render = (status, props = {}) => renderToStaticMarkup(React.createElement(TrackingControls, { value: status, bridge: fixture, refresh: async () => {}, ...props }));
  const html = render(value);
  for (const label of ['Active windows', 'Browser URLs &amp; domains', 'Screenshots', 'Input activity totals', 'Chrome, Firefox, Zen or Safari', 'Keyboard &amp; mouse counts only, never typed text']) assert.ok(html.includes(label), label);
  assert.equal((html.match(/role="switch"/g) ?? []).length, 2);
  assert.match(html, /Managed by the tracker/);
  assert.match(html, />Connected</);
  assert.match(html, />Recording</);
  assert.match(html, /aria-label="Pause screenshots &amp; input"[^>]*>Pause</);
  assert.match(html, /aria-label="Stop screenshots &amp; input"[^>]*>Stop</);
  const unavailable = render({ ...value, available: false });
  assert.doesNotMatch(unavailable, />Connected</);
  assert.match(unavailable, />Unavailable</);
  assert.doesNotMatch(unavailable, /role="switch"/);
  // Every capture button is present and disabled when the service is unavailable.
  for (const name of ['Start', 'Stop']) assert.match(unavailable, new RegExp(`disabled=""[^>]*aria-label="${name} screenshots &amp; input"|aria-label="${name} screenshots &amp; input"[^>]*disabled=""`));
  const paused = render({ ...value, state: 'paused', paused: true });
  assert.match(paused, />Resume</);
  assert.match(paused, />Paused</);
  assert.match(render(value, { checking: true }), />Checking</);
  // A pause on its way says Pausing…, never a Start button, and every control waits.
  const pausing = render({ ...value, state: 'pausing', pending: true });
  assert.match(pausing, /aria-label="Pausing screenshots &amp; input"[^>]*>.*Pausing…</);
  assert.doesNotMatch(pausing, /aria-label="Start /);
  assert.match(pausing, /Change saved · waiting for capture to confirm/);
});

test('a pending capture change is read back every second, one request at a time, until it confirms', async () => {
  const source = (await import('node:fs')).readFileSync(new URL('../renderer/src/system/TrackingControls.tsx', import.meta.url), 'utf8');
  assert.match(source, /if \(!pending\) return/);
  assert.match(source, /refresh\(\)\.finally\(\(\) => \{ if \(alive\) timer = window\.setTimeout\(tick, 1_000\) \}\)/);
  assert.match(source, /return \(\) => \{ alive = false; window\.clearTimeout\(timer\) \}/);
});

test('fixtures honor config, rule and discovery contracts and do not retain secrets', async () => {
  const fixture = createFixtureSystem();
  validateModelConfig(await fixture.modelsConfig());
  validateModelHardware(await fixture.modelsHardware());
  validateModelDetection(await fixture.modelsDetect());
  validateRules(await fixture.rulesList());
  const config = await fixture.modelsConfig();
  const saved = await fixture.modelsSaveConfig({ ...config, api_key: 'test-secret' });
  assert.equal(saved.has_api_key, true);
  assert.equal(JSON.stringify(saved).includes('test-secret'), false);
  assert.equal((await fixture.modelsConfig()).api_key, undefined);
});

test('system bridge validates responses and writes across the new channels', async () => {
  const preload = Object.fromEntries(Object.keys(CHANNELS).map(key => [key, async () => ({})]));
  preload.onIntervention = () => () => {};
  const config = await fixture.modelsConfig();
  Object.assign(preload, {
    modelsHardware: () => fixture.modelsHardware(), modelsDetect: () => fixture.modelsDetect(),
    modelsConfig: async () => ({ ...config, api_key: 'must-be-stripped' }),
    modelsSaveConfig: async value => ({ ...value, has_api_key: true }),
    rulesList: () => fixture.rulesList(), rulesSave: async value => value,
  });
  const bridge = connectSystemBridge(preload);
  assert.equal((await bridge.modelsConfig()).api_key, undefined);
  assert.equal((await bridge.modelsSaveConfig({ ...config, api_key: 'test' })).api_key, undefined);
  assert.ok((await bridge.modelsHardware()).catalogue.length > 0);
  assert.ok((await bridge.modelsDetect()).models.length > 0);
  assert.deepEqual(await bridge.rulesSave([]), []);
  preload.modelsConfig = async () => ({ mode: 'bad' });
  await assert.rejects(bridge.modelsConfig(), /INVALID_MODEL_SETTINGS/);
});

function fakePage() {
  const page = new EventTarget(); page.hidden = false;
  page.visible = value => { page.hidden = !value; page.dispatchEvent(new Event('visibilitychange')); };
  return page;
}
const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

test('download polling is serial, suspends hidden, resumes visible and stops on completion', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const page = fakePage();
  let calls = 0; let resolve;
  const statuses = [];
  const stop = watchModelDownload({ modelsDownloadStatus: () => { calls++; return new Promise(done => { resolve = done; }); } }, status => statuses.push(status.status), () => assert.fail('unexpected failure'), page);
  t.after(stop);
  t.mock.timers.tick(1500); await flush(); assert.equal(calls, 1);
  page.visible(false); page.visible(true); t.mock.timers.tick(9000); assert.equal(calls, 1);
  resolve({ status: 'downloading', model: 'qwen', progress_pct: 50, detail: null }); await flush();
  page.visible(false); t.mock.timers.tick(9000); assert.equal(calls, 1);
  page.visible(true); await flush(); assert.equal(calls, 2);
  resolve({ status: 'done', model: 'qwen', progress_pct: 100, detail: null }); await flush();
  t.mock.timers.tick(9000); page.visible(false); page.visible(true); assert.equal(calls, 2);
  assert.deepEqual(statuses, ['downloading', 'done']);
});

test('download errors stop retries and unmount ignores an outstanding response', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const page = fakePage(); let errors = 0; let calls = 0;
  const stop = watchModelDownload({ modelsDownloadStatus: async () => { calls++; throw Error('offline'); } }, () => assert.fail(), () => errors++, page);
  t.mock.timers.tick(1500); await flush(); t.mock.timers.tick(9000);
  assert.equal(calls, 1); assert.equal(errors, 1); stop();
  let resolve;
  const unmount = watchModelDownload({ modelsDownloadStatus: () => new Promise(done => { resolve = done; }) }, () => assert.fail('updated after unmount'), () => assert.fail(), page);
  t.mock.timers.tick(1500); unmount(); resolve({ status: 'done' }); await flush();
});
