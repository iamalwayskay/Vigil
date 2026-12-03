import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

export const ACTION_CLASSES = Object.freeze([
  'focus_start', 'focus_extend', 'focus_stop', 'profile_activate',
  'schedule_apply', 'schedule_reschedule', 'domain_block',
  'app_close', 'app_freeze', 'app_thaw',
]);

const ACTION_SET = new Set(ACTION_CLASSES);
const MAX_RECEIPTS = 4_096;
const DEFAULT_RATE_LIMIT_MS = Object.freeze(Object.fromEntries(ACTION_CLASSES.map(name => [name, 5_000])));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SERVER_CODES = new Set(['CAPTURE_PAUSED', 'SOURCE_UNAVAILABLE', 'INVALID_RANGE',
  'PRIVACY_REJECTED', 'STORE_READ_ONLY', 'NOT_FOUND', 'INVALID_REQUEST',
  'REQUEST_TOO_LARGE', 'SERVICE_UNAVAILABLE', 'LIMIT_EXCEEDED', 'REVISION_CONFLICT']);
const IDENT = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
const APP_KEY = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,255}$/;
const ACTION_ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{7,127}$/;
const DAY_SET = new Set([0, 1, 2, 3, 4, 5, 6]);
const PAYLOAD_KEYS = Object.freeze({
  focus_start: ['profileId', 'durationSec'],
  focus_extend: ['durationSec'],
  focus_stop: ['reason'],
  profile_activate: ['profileId', 'durationSec'],
  schedule_apply: ['scheduleId', 'profileId', 'enabled'],
  schedule_reschedule: ['scheduleId', 'profileId', 'days', 'start', 'durationMin'],
  domain_block: ['profileId', 'domain'],
  app_close: ['appKey'],
  app_freeze: ['appKey'],
  app_thaw: ['appKey'],
});

function exactKeys(value, keys, what) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${what} must be an object`);
  const got = Object.keys(value).sort();
  const want = [...keys].sort();
  if (got.length !== want.length || got.some((key, i) => key !== want[i])) throw new Error(`${what} has an unexpected field`);
}

function identifier(value, what) {
  if (typeof value !== 'string' || !IDENT.test(value)) throw new Error(`${what} identity is invalid`);
  return value;
}

function integer(value, min, max, what) {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error(`${what} is invalid`);
  return value;
}

function domain(value) {
  if (typeof value !== 'string') throw new Error('domain is invalid');
  let result = value.toLowerCase();
  if (result.endsWith('.')) result = result.slice(0, -1);
  if (result.length < 1 || result.length > 253 || result.includes('/') || result.includes(':')) throw new Error('domain is invalid');
  const labels = result.split('.');
  if (labels.some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) throw new Error('domain is invalid');
  return result;
}

function normalizePayload(actionClass, raw) {
  exactKeys(raw, PAYLOAD_KEYS[actionClass], `${actionClass} payload`);
  switch (actionClass) {
    case 'focus_start':
    case 'profile_activate':
      return { profileId: identifier(raw.profileId, 'profile'), durationSec: integer(raw.durationSec, 60, 86_400, 'durationSec') };
    case 'focus_extend': return { durationSec: integer(raw.durationSec, 60, 86_400, 'durationSec') };
    case 'focus_stop': {
      if (typeof raw.reason !== 'string' || raw.reason.length > 256) throw new Error('reason is invalid');
      return { reason: raw.reason };
    }
    case 'schedule_apply':
      if (typeof raw.enabled !== 'boolean') throw new Error('enabled is invalid');
      return { scheduleId: identifier(raw.scheduleId, 'schedule'), profileId: identifier(raw.profileId, 'profile'), enabled: raw.enabled };
    case 'schedule_reschedule': {
      if (!Array.isArray(raw.days) || raw.days.length < 1 || raw.days.length > 7 ||
          new Set(raw.days).size !== raw.days.length || raw.days.some(day => !DAY_SET.has(day))) throw new Error('days are invalid');
      if (typeof raw.start !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(raw.start)) throw new Error('start is invalid');
      return { scheduleId: identifier(raw.scheduleId, 'schedule'), profileId: identifier(raw.profileId, 'profile'),
        days: [...raw.days], start: raw.start, durationMin: integer(raw.durationMin, 1, 1_440, 'durationMin') };
    }
    case 'domain_block': return { profileId: identifier(raw.profileId, 'profile'), domain: domain(raw.domain) };
    case 'app_close':
    case 'app_freeze':
    case 'app_thaw':
      if (typeof raw.appKey !== 'string' || !APP_KEY.test(raw.appKey)) throw new Error('app identity is invalid');
      return { appKey: raw.appKey };
  }
  throw new Error('action class is invalid');
}

export function normalizeAction(raw, now = Date.now()) {
  exactKeys(raw, ['version', 'id', 'class', 'expiresAt', 'authority', 'payload'], 'action');
  if (raw.version !== 1) throw new Error('action version is invalid');
  if (typeof raw.id !== 'string' || !ACTION_ID.test(raw.id)) throw new Error('action id is invalid');
  if (!ACTION_SET.has(raw.class)) throw new Error('action class is invalid');
  if (raw.authority !== 'enforce') throw new Error('action authority is invalid');
  if (!Number.isSafeInteger(raw.expiresAt) || raw.expiresAt <= now || raw.expiresAt > now + 86_400_000) throw new Error('action expiry is invalid');
  return { version: 1, id: raw.id, class: raw.class, expiresAt: raw.expiresAt, authority: 'enforce',
    payload: normalizePayload(raw.class, raw.payload) };
}

function validateSecretStat(stat) {
  if (stat.uid !== process.getuid()) throw new Error('secret is not owned by this user');
  if (!stat.isFile()) throw new Error('secret is not a regular file');
  const mode = stat.mode & 0o777;
  if (mode !== 0o600) throw new Error('secret must have mode 0600');
  if (stat.size !== 32) throw new Error('secret must contain exactly 32 bytes');
  return { uid: stat.uid, mode };
}

function readOwnerSecret(target) {
  const noFollow = fs.constants.O_NOFOLLOW ?? 0;
  let fd;
  try { fd = fs.openSync(target, fs.constants.O_RDONLY | noFollow); }
  catch (error) { throw new Error(`secret could not be opened safely: ${error.code ?? 'invalid'}`); }
  try {
    validateSecretStat(fs.fstatSync(fd));
    const secret = Buffer.alloc(32);
    let offset = 0;
    while (offset < secret.length) {
      const count = fs.readSync(fd, secret, offset, secret.length - offset, offset);
      if (count === 0) throw new Error('secret ended early');
      offset += count;
    }
    return secret;
  } finally { fs.closeSync(fd); }
}

export function validateOwnerOnlyFile(target) {
  const secret = readOwnerSecret(target);
  secret.fill(0);
  return { uid: process.getuid(), mode: 0o600 };
}

export function validateOwnerOnlySocket(target) {
  const stat = fs.lstatSync(target);
  if (stat.uid !== process.getuid()) throw new Error('capture socket is not owned by this user');
  if (!stat.isSocket()) throw new Error('capture path is not a socket');
  const mode = stat.mode & 0o777;
  if ((mode & 0o077) !== 0) throw new Error('capture socket must be owner-only');
  return { uid: stat.uid, mode, dev: stat.dev, ino: stat.ino };
}

function atomicWrite(file, data, mode = 0o600) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = path.join(path.dirname(file), `.tmp-${process.pid}-${path.basename(file)}-${crypto.randomBytes(4).toString('hex')}`);
  const fd = fs.openSync(tmp, 'wx', mode);
  try { fs.writeFileSync(fd, data); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
  const dir = fs.openSync(path.dirname(file), 'r');
  try { fs.fsyncSync(dir); } finally { fs.closeSync(dir); }
}

function readReceipts(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (parsed?.version !== 1 || !parsed.receipts || typeof parsed.receipts !== 'object' || Array.isArray(parsed.receipts)) throw new Error();
    return parsed;
  } catch (error) {
    if (error?.code === 'ENOENT') return { version: 1, receipts: {} };
    throw new Error('action receipt store is invalid');
  }
}

function writeReceipts(file, store) { atomicWrite(file, JSON.stringify(store), 0o600); }

function nextNonce(file) {
  let current = 0n;
  try {
    const raw = fs.readFileSync(file, 'utf8');
    if (!/^(?:0|[1-9]\d*)$/.test(raw)) throw new Error();
    current = BigInt(raw);
  } catch (error) {
    if (error?.code !== 'ENOENT') throw new Error('action nonce state is invalid');
  }
  const next = current + 1n;
  atomicWrite(file, String(next), 0o600);
  return String(next);
}

function exactResponse(value, keys, what) { exactKeys(value, keys, what); return value; }

export function createVigilActionDispatcher(options) {
  const { socketPath, secretPath, noncePath, receiptsPath } = options;
  const dispatcherId = options.dispatcherId ?? 'vigil-guard';
  identifier(dispatcherId, 'dispatcher');
  const executors = options.executors ?? {};
  const enabled = new Set(options.enabledClasses ?? Object.keys(executors));
  const rateLimitMs = { ...DEFAULT_RATE_LIMIT_MS, ...(options.rateLimitMs ?? {}) };
  for (const key of enabled) if (!ACTION_SET.has(key)) throw new Error('enabled action class is invalid');
  let stopped = false;

  async function request(route, fields) {
    const secret = readOwnerSecret(secretPath);
    const socketIdentity = validateOwnerOnlySocket(socketPath);
    const unsigned = { version: 1, dispatcherId, nonce: nextNonce(noncePath), ...fields };
    const proof = crypto.createHmac('sha256', secret).update(JSON.stringify(unsigned)).digest('hex');
    secret.fill(0);
    const rawBody = JSON.stringify({ ...unsigned, proof });
    const requestId = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = callback => value => {
        if (settled) return;
        settled = true;
        clearTimeout(deadline);
        callback(value);
      };
      const succeed = finish(resolve);
      const fail = finish(reject);
      const req = http.request({ socketPath, path: route, method: 'POST', timeout: options.requestTimeoutMs ?? 2_000,
        headers: { accept: 'application/json', 'x-request-id': requestId,
          'content-type': 'application/json', 'content-length': Buffer.byteLength(rawBody) } }, res => {
        const chunks = [];
        let bytes = 0;
        res.on('data', chunk => {
          bytes += chunk.length;
          if (bytes > 65_536) req.destroy(new Error('guard response too large'));
          else chunks.push(chunk);
        });
        res.on('end', () => {
          let value;
          try { value = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
          catch { fail(new Error('guard response is malformed')); return; }
          const successfulStatus = res.statusCode >= 200 && res.statusCode < 300;
          const exactEnvelope = value && typeof value === 'object' && !Array.isArray(value) &&
            Object.keys(value).sort().join(',') === 'data,error,ok,requestId';
          const exactError = value?.error && typeof value.error === 'object' && !Array.isArray(value.error) &&
            Object.keys(value.error).join(',') === 'code' && SERVER_CODES.has(value.error.code);
          if (!exactEnvelope || typeof value.ok !== 'boolean' || !UUID.test(value.requestId ?? '') ||
              value.requestId !== requestId || successfulStatus !== value.ok ||
              (value.ok ? value.error !== null || value.data === null : value.data !== null || !exactError)) {
            fail(new Error('guard response envelope is invalid'));
            return;
          }
          if (!value.ok) {
            fail(Object.assign(new Error(`guard request rejected (${value.error.code})`), { guardCode: value.error.code }));
            return;
          }
          succeed(value.data);
        });
      });
      req.on('timeout', () => req.destroy(new Error('guard request timed out')));
      req.on('error', fail);
      const deadline = setTimeout(() => req.destroy(new Error('guard request deadline exceeded')), options.requestTimeoutMs ?? 2_000);
      req.on('socket', socket => {
        const send = () => {
          try {
            const current = validateOwnerOnlySocket(socketPath);
            if (current.dev !== socketIdentity.dev || current.ino !== socketIdentity.ino) throw new Error('capture socket identity changed');
            req.end(rawBody);
          } catch (error) { req.destroy(error); }
        };
        if (socket.connecting) socket.once('connect', send);
        else send();
      });
    });
  }

  async function sendOutcome(actionId, outcome) {
    const response = exactResponse(await request('/v1/guard/outcome', { actionId, outcome }), ['version', 'ok'], 'outcome response');
    if (response.version !== 1 || response.ok !== true) throw new Error('outcome was not accepted');
  }

  async function pollOnce() {
    const store = readReceipts(receiptsPath);
    let pruned = false;
    for (const [id, receipt] of Object.entries(store.receipts)) {
      if (receipt.state === 'complete' && receipt.reported === true && Number.isSafeInteger(receipt.expiresAt) && receipt.expiresAt < Date.now()) {
        delete store.receipts[id];
        pruned = true;
      }
    }
    if (pruned) writeReceipts(receiptsPath, store);
    const claim = exactResponse(await request('/v1/guard/claim', {}), ['version', 'action'], 'claim response');
    if (claim.version !== 1) throw new Error('claim response version is invalid');
    if (claim.action === null) return { status: 'idle' };
    const rawAction = claim.action;
    const actionId = rawAction && typeof rawAction === 'object' && !Array.isArray(rawAction) &&
      typeof rawAction.id === 'string' && ACTION_ID.test(rawAction.id) ? rawAction.id : null;
    if (!actionId) return { status: 'rejected' };
    const fingerprint = crypto.createHash('sha256').update(JSON.stringify(rawAction)).digest('hex');
    const prior = store.receipts[actionId];
    if (!prior && Object.keys(store.receipts).length >= MAX_RECEIPTS) return { status: 'receipt_store_full' };
    if (!prior) {
      store.receipts[actionId] = { state: 'pre_ack', class: typeof rawAction.class === 'string' ? rawAction.class : null,
        recordedAt: Date.now(), expiresAt: Number.isSafeInteger(rawAction.expiresAt) ? rawAction.expiresAt : null, fingerprint };
      writeReceipts(receiptsPath, store);
    } else if (prior.fingerprint && prior.fingerprint !== fingerprint) {
      return { status: 'rejected', actionId };
    }

    if (prior) {
      if (prior.state === 'complete') {
        await sendOutcome(actionId, prior.outcome);
        store.receipts[actionId].reported = true;
        writeReceipts(receiptsPath, store);
        return { status: 'duplicate', actionId };
      }
      if (prior.state === 'executing') {
        const outcome = { status: 'outcome_unknown' };
        store.receipts[actionId] = { ...prior, state: 'complete', outcome, completedAt: Date.now() };
        writeReceipts(receiptsPath, store);
        await sendOutcome(actionId, outcome);
        store.receipts[actionId].reported = true;
        writeReceipts(receiptsPath, store);
        return { status: 'outcome_unknown', actionId };
      }
      if (prior.state !== 'pre_ack') throw new Error('action receipt state is invalid');
    }

    let action = null;
    let refusal = null;
    try {
      const ack = exactResponse(await request('/v1/guard/ack', { actionId }), ['version', 'ok'], 'ack response');
      if (ack.version !== 1 || ack.ok !== true) return { status: 'ack_failed', actionId };
    } catch (error) {
      // A durable pre_ack can survive a committed ACK and a crash. A definite
      // authorization refusal must finish that claim, never strand or execute it.
      // Transport/service failures remain retryable because their result is unknown.
      if (!['REVISION_CONFLICT', 'CAPTURE_PAUSED'].includes(error.guardCode)) throw error;
      refusal = { status: 'failed', code: Number.isSafeInteger(rawAction.expiresAt) && rawAction.expiresAt <= Date.now()
        ? 'expired' : 'executor_refused' };
    }
    if (!refusal) {
      try { action = normalizeAction(rawAction); }
      catch {
        refusal = { status: 'failed', code: Number.isSafeInteger(rawAction.expiresAt) && rawAction.expiresAt <= Date.now()
          ? 'expired' : 'executor_refused' };
      }
    }
    if (!refusal && (!enabled.has(action.class) || typeof executors[action.class] !== 'function')) {
      refusal = { status: 'failed', code: 'class_disabled' };
    }
    if (!refusal && Date.now() >= action.expiresAt) refusal = { status: 'failed', code: 'expired' };
    const latestSameClass = Math.max(0, ...Object.values(store.receipts)
      .filter(receipt => action && receipt.class === action.class && receipt.state === 'complete')
      .map(receipt => receipt.completedAt ?? 0));
    if (!refusal && Date.now() - latestSameClass < (rateLimitMs[action.class] ?? 0)) {
      refusal = { status: 'failed', code: 'rate_limited' };
    }
    if (refusal) {
      store.receipts[actionId] = { ...store.receipts[actionId], state: 'complete',
        class: action?.class ?? store.receipts[actionId].class, completedAt: Date.now(), outcome: refusal };
      writeReceipts(receiptsPath, store);
      await sendOutcome(actionId, refusal);
      store.receipts[actionId].reported = true;
      writeReceipts(receiptsPath, store);
      return { status: 'rejected', actionId };
    }

    store.receipts[actionId] = { ...store.receipts[actionId], state: 'executing', class: action.class, expiresAt: action.expiresAt };
    writeReceipts(receiptsPath, store);
    let outcome;
    try {
      await executors[action.class](action.payload);
      outcome = { status: 'succeeded' };
    } catch {
      outcome = { status: 'failed', code: 'executor_refused' };
    }
    store.receipts[actionId] = { ...store.receipts[actionId], state: 'complete', outcome, completedAt: Date.now() };
    writeReceipts(receiptsPath, store);
    await sendOutcome(actionId, outcome);
    store.receipts[actionId].reported = true;
    writeReceipts(receiptsPath, store);
    return { status: outcome.status === 'succeeded' ? 'executed' : 'failed', actionId };
  }

  async function run() {
    let delay = options.pollIntervalMs ?? 2_000;
    const maxDelay = options.maxBackoffMs ?? 30_000;
    while (!stopped) {
      try { await pollOnce(); delay = options.pollIntervalMs ?? 2_000; }
      catch { delay = Math.min(maxDelay, Math.max(250, delay * 2)); }
      if (!stopped) await new Promise(resolve => setTimeout(resolve, delay));
    }
  }

  return { pollOnce, run, stop() { stopped = true; } };
}
