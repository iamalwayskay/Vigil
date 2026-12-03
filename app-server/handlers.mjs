// Every channel the Vigil renderer may call, as plain async functions under
// Node (no Electron). The local app server routes POST /api/<channel> here.
// Ported from the former Electron main process; behaviour is unchanged except
// that exports return a download instead of opening a save dialog, and window
// controls are gone.
import crypto from 'node:crypto';
import dns from 'node:dns';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { PATHS, ensureDirs, writeAtomic, readJson } from '../shared/paths.mjs';
import { DEFAULT_CONFIG, validateConfig, activeProfileChangeErrors, sanitizeDomain } from '../shared/config.mjs';
import { createRendererReadback, navigateCivilDay } from './renderer-readback.mjs';
import { TrackerClient } from './tracker-client.mjs';
import { createPeriodReadback } from './period-readback.mjs';
import { createTrackerControl } from './tracker-control.mjs';
import { webpSize } from './webp-image.mjs';
import { exportTrackerMarkdown } from './activity-export.mjs';
import { createLiveContextStatus, unavailableCaptureStatus } from './live-context-status.mjs';
import { validateSummaryPng } from './summary-save.mjs';
import { createFrictionChallenge, frictionSatisfied as challengeSatisfied,
  startFocusRequest } from './focus-control.mjs';
import { readMarkdownDay } from './export-day.mjs';
import { interventionFromState } from './intervention.mjs';

import { readHistoryRange } from '../shared/history.mjs';

export const LIFECYCLE = Symbol('vigil-app-lifecycle');

const WORDS = ('time work focus deep rest calm slow fast open close start stop end early late night morning day week ' +
  'hour minute second clock watch task plan goal list note idea mind body hand eye ear voice word page book read write ' +
  'draw line dot ring wheel door wall room house home road path walk run jump climb fall rise light dark warm cold ' +
  'fire water earth wind stone sand tree leaf root seed grass field hill lake river sea rain snow cloud sky star moon ' +
  'sun bird fish cat dog horse mouse bear wolf fox deer bell song music sound quiet loud small large short long wide ' +
  'thin thick soft hard smooth rough clean clear plain simple whole part half full empty near far high low left right ' +
  'front back over under inside outside north south east west spring summer autumn winter red blue green amber grey ' +
  'black white silver gold iron glass wood paper cloth thread rope chain key lock box table chair bed lamp cup plate ' +
  'bread fruit apple grain salt honey milk tea coffee bridge tower gate garden street market school letter number ' +
  'answer question story truth dream sleep wake breath heart bone skin blood brain thought memory reason choice change ' +
  'chance order rule habit break pause wait hold keep give take find lose make build grow learn teach help share trust').split(/\s+/);


const norm = (s) => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
const download = (name, type, bytes) => ({ download: { name, type, base64: Buffer.from(bytes).toString('base64') } });

export function createHandlers({ emit = () => {} } = {}) {
  let intervention = null;
  let captureReadback = unavailableCaptureStatus();
  const publishCaptureReadback = status => { captureReadback = status; emit('tw:capture', status); return status; };
  const readState = () => readJson(PATHS.state, { active: false });
  const readConfig = () => readJson(PATHS.config, DEFAULT_CONFIG);
  const readPs = () => readJson(PATHS.psSnapshot, null);
  const trackerClient = new TrackerClient();
  const rendererReadback = createRendererReadback({
    readDay: input => trackerClient.day(input), readGoals: day => trackerClient.goals(day),
    writeGoals: input => trackerClient.saveGoals(input), writeCorrection: input => trackerClient.correct(input),
  });
  const periodReadback = createPeriodReadback({ trackerClient });
  // Coalesce equal requests and reject excess distinct work; no unbounded queues.
  const activityPending = new Map();
  const activityCall = async (key, work) => {
    if (activityPending.has(key)) return activityPending.get(key);
    if (activityPending.size >= 4) throw new Error('LIMIT_EXCEEDED');
    const pending = Promise.resolve().then(work).finally(() => activityPending.delete(key));
    activityPending.set(key, pending); return pending;
  };
  let modelWritePending = false;
  const modelWrite = async work => {
    if (modelWritePending) throw new Error('MODEL_SETTINGS_BUSY');
    modelWritePending = true;
    try { return await work(); } finally { modelWritePending = false; }
  };
  function writeControl(cmd) {
    ensureDirs();
    writeAtomic(path.join(PATHS.controlDir, `${Date.now()}-${crypto.randomInt(1e6)}.json`), cmd);
  }
  let friction = null;
  function issueFriction() {
    const phrase = Array.from({ length: 12 }, () => WORDS[crypto.randomInt(WORDS.length)]).join(' ');
    const configured = readConfig()?.friction ?? {};
    friction = createFrictionChallenge({
      token: crypto.randomBytes(16).toString('hex'), phrase,
      mode: ['phrase', 'hold', 'none'].includes(configured.mode) ? configured.mode : 'phrase',
      holdSeconds: Number.isSafeInteger(configured.holdSeconds) ? configured.holdSeconds : 60,
      issuedAt: Date.now(),
    });
    return friction;
  }
  const frictionSatisfied = ({ frictionToken, typedPhrase }) => challengeSatisfied(friction, { frictionToken, typedPhrase });
  const run = (cmd, args) => new Promise((resolve) => {
    execFile(cmd, args, { timeout: 5000 }, (err, stdout, stderr) =>
      resolve({ ok: !err, out: String(stdout).trim(), err: err ? String(stderr || err.message).trim() : null, code: err?.code }));
  });
  const liveContextStatus = createLiveContextStatus({
    trackerClient,
    serviceStatus: async service => (await run('systemctl', ['--user', 'is-active', service])).out || 'unknown',
  });
  const trackerControl = createTrackerControl({ client: trackerClient, liveStatus: () => liveContextStatus.capture() });
  async function refreshCaptureStatus() {
    try { return publishCaptureReadback(await trackerControl.status()); }
    catch { return publishCaptureReadback(unavailableCaptureStatus()); }
  }
  async function captureMutation(action) {
    const result = await action();
    publishCaptureReadback(result.status);
    return result;
  }
  const readClassificationStatus = () => liveContextStatus.classification();
  async function retryClassification() {
    await liveContextStatus.retryClassification();
    const started = await run('systemctl', ['--user', 'start', '--no-block', 'vigil-classifier.service']);
    if (!started.ok && started.code !== 'ENOENT') throw new Error('CLASSIFIER_RETRY_FAILED');
    return readClassificationStatus();
  }
  function dismissIntervention() {
    if (!intervention) return;
    intervention = null;
    emit('tw:intervention', null);
  }
  const requestFocusStart = request => startFocusRequest(request, {
    readConfig,
    serviceStatus: async () => (await run('systemctl', ['--user', 'is-active', PATHS.guardService])).out,
    writeControl,
  });

  // -- intervention watch (only while a page holds the event stream) ----------
  let lastKillSeen = Date.now();
  const lastPopupPerProc = new Map();
  function showStateIntervention() {
    const value = interventionFromState(readState(), readConfig(), Date.now());
    if (!value) return intervention;
    intervention = value;
    lastPopupPerProc.set(value.proc, Date.now());
    emit('tw:intervention', intervention);
    return intervention;
  }
  function maybeShowPopup(state) {
    if (!state.active || !Array.isArray(state.kills) || !state.kills.length) { lastKillSeen = Date.now(); return; }
    const fresh = state.kills.filter((k) => k.at > lastKillSeen);
    if (!fresh.length) return;
    lastKillSeen = Math.max(...fresh.map((k) => k.at));
    const ev = fresh.find((k) => Date.now() - (lastPopupPerProc.get(k.proc) ?? 0) > 60_000);
    if (!ev) return;
    lastPopupPerProc.set(ev.proc, Date.now());
    const cfg = readConfig();
    const profile = (cfg?.profiles ?? []).find((p) => p.id === state.profileId);
    intervention = {
      proc: ev.proc, profile: profile?.name ?? state.profileId ?? '', until: state.endsAt ?? null,
      mode: cfg?.friction?.mode ?? 'phrase', holdSeconds: cfg?.friction?.holdSeconds ?? 60,
    };
    emit('tw:intervention', intervention);
  }
  let pushTimer = null;
  function pushState() {
    clearTimeout(pushTimer);
    pushTimer = setTimeout(() => {
      const state = readState();
      emit('tw:state', { state, ps: readPs() });
      maybeShowPopup(state);
      if (!state.active) dismissIntervention();
    }, 100);
  }
  const watchers = [];
  function watch() {
    if (watchers.length) return;
    ensureDirs();
    lastKillSeen = Date.now();
    for (const file of [PATHS.state, PATHS.psSnapshot]) {
      try { fs.watchFile(file, { interval: 1000 }, pushState); watchers.push(() => fs.unwatchFile(file, pushState)); } catch { /* ignore */ }
      try {
        const w = fs.watch(path.dirname(file), (_, name) => { if (name === path.basename(file)) pushState(); });
        watchers.push(() => w.close());
      } catch { /* dir may not exist yet; watchFile covers it */ }
    }
  }
  function unwatch() { clearTimeout(pushTimer); while (watchers.length) watchers.pop()(); }

  const handlers = {
    'tw:getState': () => ({ state: readState(), config: readConfig(), ps: readPs() }),
    'tw:requestPs': () => { writeControl({ cmd: 'ps-snapshot' }); return readPs(); },
    'tw:start': (request = {}) => requestFocusStart(request ?? {}),
    'tw:beginStop': () => issueFriction(),
    'tw:stop': ({ frictionToken, typedPhrase, reason } = {}) => {
      if (norm(reason).length < 4) return { ok: false, errors: ['a reason is required'] };
      if (!frictionSatisfied({ frictionToken, typedPhrase })) return { ok: false, errors: ['friction challenge not satisfied'] };
      friction = null;
      writeControl({ cmd: 'stop', reason: String(reason).slice(0, 300) });
      return { ok: true };
    },
    // Temporary pass: "I need this app for N minutes". Same friction + reason bar as stop.
    'tw:pass': ({ proc, durationSec, reason, frictionToken, typedPhrase } = {}) => {
      if (typeof proc !== 'string' || !/^[A-Za-z0-9._+-]{1,64}$/.test(proc)) return { ok: false, errors: ['bad app'] };
      if (durationSec !== 300) return { ok: false, errors: ['bad duration'] };
      if (norm(reason).length < 4) return { ok: false, errors: ['a reason is required'] };
      if (!frictionSatisfied({ frictionToken, typedPhrase })) return { ok: false, errors: ['friction challenge not satisfied'] };
      friction = null;
      writeControl({ cmd: 'pass', proc, durationSec: 300, reason: String(reason).slice(0, 300) });
      dismissIntervention();
      return { ok: true };
    },
    'tw:saveConfig': (cfg) => {
      const { errors } = validateConfig(cfg);
      if (errors.length) return { ok: false, errors };
      const activeErrors = activeProfileChangeErrors(readConfig(), cfg, readState());
      if (activeErrors.length) return { ok: false, errors: activeErrors };
      ensureDirs();
      writeAtomic(PATHS.config, cfg); // vigil-tray re-reads the file for its menu
      return { ok: true };
    },
    'tw:testSite': (domain) => {
      const d = sanitizeDomain(domain);
      if (!d) return { ok: false, blocked: false, error: 'not a valid domain' };
      return new Promise((resolve) => {
        dns.lookup(d, { all: true }, (err, addrs) => {
          if (err) return resolve({ ok: true, domain: d, blocked: false, note: 'did not resolve' });
          resolve({ ok: true, domain: d, blocked: addrs.every((a) => a.address === '0.0.0.0' || a.address === '::') });
        });
      });
    },
    // Mid-session site grant: reason required, no phrase.
    'tw:allowSite': ({ domain, reason } = {}) => {
      const d = sanitizeDomain(domain);
      if (!d) return { ok: false, errors: ['not a valid domain'] };
      if (norm(reason).length < 4) return { ok: false, errors: ['a reason is required'] };
      writeControl({ cmd: 'allow-site', domain: d, reason: String(reason).slice(0, 300) });
      return { ok: true, domain: d };
    },
    'tw:history': async ({ limit = 100 } = {}) => {
      const maxRows = Math.max(1, Math.min(Number.isSafeInteger(limit) ? limit : 100, 500));
      try { return await readHistoryRange({ fromMs: 0, toMs: Number.MAX_SAFE_INTEGER, maxBytes: 4_194_304, maxRows }); }
      catch { return { entries: [], invalid: 0 }; }
    },
    'tw:daemonStatus': async () => ({ status: (await run('systemctl', ['--user', 'is-active', PATHS.guardService])).out || 'unknown' }),
    'tw:restartDaemon': () => run('systemctl', ['--user', 'restart', PATHS.guardService]),
    'tw:repairHosts': () => run('sudo', ['-n', '/usr/local/sbin/tw-hosts', 'unblock']),
    'tw:models:hardware': () => activityCall('models-hardware', () => trackerClient.modelsHardware()),
    'tw:models:detect': () => activityCall('models-detect', () => trackerClient.modelsDetect()),
    'tw:models:config': () => activityCall('models-config', () => trackerClient.modelsConfig()),
    'tw:models:save-config': value => modelWrite(() => trackerClient.modelsSaveConfig(value)),
    'tw:models:download': value => modelWrite(() => trackerClient.modelsDownload(value)),
    'tw:models:download-status': () => activityCall('models-download-status', () => trackerClient.modelsDownloadStatus()),
    'tw:rules:list': () => activityCall('rules-list', () => trackerClient.rules()),
    'tw:rules:save': value => modelWrite(() => trackerClient.saveRules(value)),
    'tw:categories:list': () => trackerClient.categoriesList(),
    'tw:categories:save': value => trackerClient.categoriesSave(value),
    'tw:checkins:list': value => trackerClient.checkinsList(value),
    'tw:checkins:save': value => trackerClient.checkinSave(value),
    'tw:checkins:delete': value => trackerClient.checkinDelete(value),
    'tw:journal:read': value => trackerClient.journalRead(value),
    'tw:journal:save': value => trackerClient.journalSave(value),
    'tw:journal:list': value => trackerClient.journalList(value),
    'tw:journal:templates': () => trackerClient.journalTemplatesList(),
    'tw:journal:template-save': value => trackerClient.journalTemplateSave(value),
    'tw:journal:template-delete': value => trackerClient.journalTemplateDelete(value),
    'tw:journal:delete': value => trackerClient.journalDelete(value),
    'tw:storage:info': () => activityCall('storage-info', () => trackerClient.storageInfo()),
    'tw:storage:save-policy': value => trackerClient.storageSavePolicy(value),
    'tw:storage:purge-screenshots': value => trackerClient.storagePurgeScreenshots(value),
    'tw:capture:status': () => activityCall('capture-status', refreshCaptureStatus),
    'tw:capture:setup-source': (kind) => captureMutation(() => trackerControl.setup(kind)),
    'tw:capture:revoke-source': (kind) => captureMutation(() => trackerControl.revoke(kind)),
    'tw:capture:start': () => captureMutation(() => trackerControl.start()),
    'tw:capture:stop': () => captureMutation(() => trackerControl.stop()),
    'tw:capture:pause': () => captureMutation(() => trackerControl.pause()),
    'tw:capture:resume': () => captureMutation(() => trackerControl.resume()),
    'tw:activity:classification': () => activityCall('classification', () => readClassificationStatus()),
    'tw:activity:classification-retry': () => activityCall('classification-retry', () => retryClassification()),
    // validateSummaryPng checks the PNG signature and the 1200x2048 IHDR size.
    'tw:activity:save-png': (value) => activityCall('save-png', async () =>
      download('vigil-day.png', 'image/png', validateSummaryPng(value?.dataUrl ?? value))),
    'tw:activity:save-markdown': (range) => activityCall('save-markdown', async () => {
      const result = await readMarkdownDay(range, { rendererReadback });
      const markdown = exportTrackerMarkdown(result.day);
      return download('vigil-day.md', 'text/markdown', Buffer.from(markdown));
    }),
    'tw:renderer:day': (input) => activityCall(`renderer-day:${input?.date}`, () => rendererReadback.day(input)),
    'tw:renderer:navigate-day': (input) => navigateCivilDay(input),
    'tw:renderer:evidence': (input) => activityCall(`renderer-evidence:${input?.date}:${input?.cardId}`, () => rendererReadback.evidence(input)),
    'tw:renderer:screenshot': (input) => activityCall(`renderer-screenshot:${input?.evidenceId}`, async () => {
      const bytes = await trackerClient.screenshot(input?.evidenceId);
      const { width, height } = webpSize(bytes);
      return { dataUrl: `data:image/webp;base64,${bytes.toString('base64')}`, width, height };
    }),
    'tw:renderer:tracker-status': () => activityCall('renderer-tracker-status', async () => {
      const now = new Date();
      const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
      await trackerClient.goals(day);
      return { connected: true };
    }),
    'tw:renderer:correct': (input) => activityCall(`renderer-correct:${JSON.stringify(input)}`, async () => {
      const result = await rendererReadback.correct(input); periodReadback.invalidate(input?.date); return result;
    }),
    'tw:renderer:period': (input) => activityCall(`renderer-period:${input?.period}:${input?.date}`, () => periodReadback.period(input)),
    'tw:renderer:targets': (input) => activityCall(`renderer-targets:${JSON.stringify(input)}`, async () => {
      const result = await rendererReadback.saveTargets(input); periodReadback.invalidate(input?.date); return result;
    }),
    'tw:renderer:zoom': (input) => {
      if (![1, 2, 4, 24].includes(input?.zoom)) throw new Error('INVALID_REQUEST');
      return { zoom: input.zoom };
    },
    'tw:popupDismiss': () => dismissIntervention(),
    // The tray opened the page for a kill it saw: show that intervention.
    'tw:showIntervention': () => showStateIntervention(),
  };
  Object.defineProperty(handlers, LIFECYCLE, { value: { watch, unwatch, captureReadback: () => captureReadback } });
  return handlers;
}
