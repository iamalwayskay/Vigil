import http from 'node:http';
import path from 'node:path';
import { validateModelConfig, validateModelHardware, validateModelDetection, validateModelDownload,
  validateModelDownloadRequest, validateRules, validateCategories, validateJournalEntry, validateJournalRead,
  validateJournalListRequest, validateJournalList, validateJournalTemplate, validateJournalTemplates,
  validateJournalTemplateDelete, validateJournalDelete, validateJournalDeleteResult,
  validateCheckinsList, validateCheckinSave, validateCheckinDelete, validateCheckinDeleteResult,
  validateStorageInfo, validateStoragePolicy, validateStoragePurgeRequest, validateStoragePurgeResult } from '../shared/app-channels.mjs';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const SCREEN = /^\/screens\/[A-Za-z0-9._+-]+\.webp$/;
const MAX_RANGE_MS = 129_600_000;

const reject = code => { throw new Error(code); };
const safeTime = value => Number.isSafeInteger(value) && value >= 0;

export class TrackerClient {
  constructor({ baseUrl, socketPath, platform = process.platform, env = process.env, timeoutMs = 5000, maxJsonBytes = 64 * 1024 * 1024 } = {}) {
    if (baseUrl !== undefined && socketPath !== undefined) reject('INVALID_TRACKER_BASE');
    if (baseUrl === undefined && socketPath === undefined) {
      if (env.VIGIL_TRACKER_URL) {
        const match = /^http:\/\/127\.0\.0\.1:(\d+)\/$/.exec(env.VIGIL_TRACKER_URL);
        if (!match || Number(match[1]) < 1 || Number(match[1]) > 65535) reject('INVALID_TRACKER_BASE');
        baseUrl = env.VIGIL_TRACKER_URL;
      } else if (platform === 'win32' || (platform === 'darwin' && !env.XDG_RUNTIME_DIR) || typeof process.getuid !== 'function') {
        const port = env.VIGIL_TRACKER_PORT || '5600';
        if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) reject('INVALID_TRACKER_BASE');
        baseUrl = `http://127.0.0.1:${port}/`;
      } else {
        const runtime = path.isAbsolute(env.XDG_RUNTIME_DIR ?? '') ? env.XDG_RUNTIME_DIR : `/run/user/${process.getuid()}`;
        socketPath = path.join(runtime, 'vigil', 'tracker.sock');
      }
    }
    const selectedSocket = socketPath ?? null;
    if (selectedSocket !== null && (typeof selectedSocket !== 'string' || !path.isAbsolute(selectedSocket) ||
        path.resolve(selectedSocket) !== selectedSocket || !/^\/[A-Za-z0-9_./+-]+$/.test(selectedSocket))) {
      reject('INVALID_TRACKER_BASE');
    }
    const parsed = new URL(baseUrl ?? 'http://localhost/');
    if (baseUrl !== undefined && (parsed.protocol !== 'http:' || parsed.hostname !== '127.0.0.1' ||
        parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash)) {
      reject('INVALID_TRACKER_BASE');
    }
    this.base = parsed;
    this.socketPath = selectedSocket;
    this.timeoutMs = timeoutMs;
    this.maxJsonBytes = maxJsonBytes;
  }

  request(method, pathname, body, {
    maxBytes = this.maxJsonBytes,
    contentType = 'application/json',
    timeoutMs = this.timeoutMs,
  } = {}) {
    if (typeof pathname !== 'string' || !pathname.startsWith('/')) return Promise.reject(new Error('INVALID_REQUEST'));
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
    return new Promise((resolve, rejectRequest) => {
      const options = {
        method,
        headers: payload ? {'content-type': 'application/json', 'content-length': payload.length} : {},
      };
      const target = this.socketPath
        ? {...options, socketPath: this.socketPath, path: pathname}
        : new URL(pathname, this.base);
      const onResponse = response => {
        const chunks = [];
        let size = 0;
        response.on('data', chunk => {
          size += chunk.length;
          if (size > maxBytes) { request.destroy(new Error('RESPONSE_TOO_LARGE')); return; }
          chunks.push(chunk);
        });
        response.on('end', () => {
          const bytes = Buffer.concat(chunks);
          if (response.statusCode < 200 || response.statusCode >= 300) {
            rejectRequest(new Error(`TRACKER_${response.statusCode}`)); return;
          }
          if (contentType !== 'application/json') {
            if (!String(response.headers['content-type'] ?? '').startsWith(contentType)) {
              rejectRequest(new Error('INVALID_RESPONSE')); return;
            }
            resolve(bytes); return;
          }
          try { resolve(bytes.length ? JSON.parse(bytes) : null); }
          catch { rejectRequest(new Error('INVALID_RESPONSE')); }
        });
      };
      const request = this.socketPath
        ? http.request(target, onResponse)
        : http.request(target, options, onResponse);
      const deadline = setTimeout(() => request.destroy(new Error('TRACKER_TIMEOUT')), timeoutMs);
      request.once('close', () => clearTimeout(deadline));
      request.setTimeout(timeoutMs, () => request.destroy(new Error('TRACKER_TIMEOUT')));
      request.on('error', rejectRequest);
      if (payload) request.end(payload); else request.end();
    });
  }

  day({ start, end } = {}) {
    if (!safeTime(start) || !safeTime(end) || end <= start || end - start > MAX_RANGE_MS) {
      return Promise.reject(new Error('INVALID_REQUEST'));
    }
    return this.request(
      'GET',
      `/api/day?${new URLSearchParams({start: String(start), end: String(end)})}`,
      undefined,
      {timeoutMs: Math.max(this.timeoutMs, 15_000)},
    );
  }

  status() { return this.request('GET', '/api/status'); }

  period({ period, date } = {}) {
    if (!['week', 'month', 'year', 'all'].includes(period) || !DATE.test(date ?? '')) {
      return Promise.reject(new Error('INVALID_REQUEST'));
    }
    return this.request(
      'GET',
      `/api/period?${new URLSearchParams({ period, date })}`,
      undefined,
      {timeoutMs: Math.max(this.timeoutMs, 30_000)},
    );
  }

  async modelRequest(method, route, body, validate) {
    // A short response deadline even if a caller configured a longer data-read timeout.
    return validate(await this.request(method, route, body, {maxBytes: 1024 * 1024, timeoutMs: Math.min(this.timeoutMs, 10_000)}));
  }

  modelsHardware() { return this.modelRequest('GET', '/api/models/hardware', undefined, validateModelHardware); }
  modelsDetect() { return this.modelRequest('GET', '/api/models/detect', undefined, validateModelDetection); }
  modelsConfig() { return this.modelRequest('GET', '/api/models/config', undefined, validateModelConfig); }
  async modelsSaveConfig(value) {
    const {has_api_key, ...body} = validateModelConfig(value, true);
    return this.modelRequest('PUT', '/api/models/config', body, validateModelConfig);
  }
  async modelsDownload(value) {
    return this.modelRequest('POST', '/api/models/download', validateModelDownloadRequest(value), validateModelDownload);
  }
  modelsDownloadStatus() { return this.modelRequest('GET', '/api/models/download', undefined, validateModelDownload); }
  rules() { return this.modelRequest('GET', '/api/rules', undefined, validateRules); }
  async saveRules(value) { return this.modelRequest('PUT', '/api/rules', validateRules(value), validateRules); }
  categoriesList() { return this.modelRequest('GET', '/api/categories', undefined, validateCategories); }
  categoriesSave(value) { return this.modelRequest('PUT', '/api/categories', validateCategories(value), validateCategories); }
  checkinsList(value) {
    validateCheckinsList(value, true);
    return this.modelRequest('GET', `/api/checkins?${new URLSearchParams(value)}`, undefined, validateCheckinsList);
  }
  checkinSave(value) { return this.modelRequest('POST', '/api/checkins', validateCheckinSave(value), v => validateCheckinSave(v, true)); }
  checkinDelete(value) {
    validateCheckinDelete(value);
    return this.modelRequest('DELETE', `/api/checkins?${new URLSearchParams(value)}`, undefined, validateCheckinDeleteResult);
  }
  journalRead(value) {
    validateJournalRead(value);
    return this.request('GET', `/api/journal?${new URLSearchParams(value)}`, undefined,
      {maxBytes: 8 * 1024 * 1024, timeoutMs: Math.min(this.timeoutMs, 10_000)}).then(entry => validateJournalEntry(entry));
  }
  // An entry can carry up to 64 custom values, so its reply may pass the 1 MiB model limit.
  async journalSave(value) {
    return validateJournalEntry(await this.request('PUT', '/api/journal', validateJournalEntry(value, true),
      {maxBytes: 8 * 1024 * 1024, timeoutMs: Math.min(this.timeoutMs, 10_000)}));
  }
  journalList(value) {
    validateJournalListRequest(value);
    return this.request('GET', `/api/journal/list?${new URLSearchParams(value)}`, undefined,
      {maxBytes: 32 * 1024 * 1024}).then(validateJournalList);
  }
  journalTemplatesList() { return this.modelRequest('GET', '/api/journal/templates', undefined, validateJournalTemplates); }
  journalTemplateSave(value) {
    return this.modelRequest('PUT', '/api/journal/templates', validateJournalTemplate(value, true), validateJournalTemplates);
  }
  async journalTemplateDelete(value) {
    validateJournalTemplateDelete(value);
    return this.modelRequest('DELETE', `/api/journal/templates?${new URLSearchParams(value)}`, undefined, validateJournalTemplates);
  }
  async journalDelete(value) {
    validateJournalDelete(value);
    return this.modelRequest('DELETE', `/api/journal?${new URLSearchParams(value)}`, undefined, validateJournalDeleteResult);
  }
  // Walking a large screenshot folder can take a while on a cold cache.
  async storageInfo() {
    return validateStorageInfo(await this.request('GET', '/api/storage', undefined,
      {maxBytes: 64 * 1024, timeoutMs: Math.max(this.timeoutMs, 15_000)}));
  }

  async storageSavePolicy(value) {
    return validateStoragePolicy(await this.request('PUT', '/api/storage/policy', validateStoragePolicy(value)));
  }
  async storagePurgeScreenshots(value) {
    const request = validateStoragePurgeRequest(value);
    const result = validateStoragePurgeResult(await this.request('POST', '/api/storage/purge-screenshots', request, { timeoutMs: Math.max(this.timeoutMs, 120_000) }));
    if (result.before_day !== request.before_day) throw new Error('INVALID_STORAGE_PURGE');
    return result;
  }

  goals(day) {
    if (!DATE.test(day ?? '')) return Promise.reject(new Error('INVALID_REQUEST'));
    return this.request('GET', `/api/goals?${new URLSearchParams({day})}`);
  }

  saveGoals(value) {
    if (!value || !DATE.test(value.day ?? '') || !Number.isInteger(value.focusTargetMinutes) ||
        !Number.isInteger(value.distractionLimitMinutes) || !Array.isArray(value.focusCategoryKeys) ||
        !Array.isArray(value.distractionCategoryKeys)) return Promise.reject(new Error('INVALID_REQUEST'));
    return this.request('PUT', '/api/goals', value, {maxBytes: 4096});
  }

  correct(value) {
    if (!value || !DATE.test(value.date ?? '') || !/^\d+-\d+$/.test(value.cardId ?? '') ||
        typeof value.category !== 'string' || !/^[a-z0-9_-]{1,64}$/.test(value.category) || !Array.isArray(value.observationIds) || !value.observationIds.length ||
        value.observationIds.length > 128 || value.observationIds.some(id => !Number.isSafeInteger(id) || id < 1)) {
      return Promise.reject(new Error('INVALID_REQUEST'));
    }
    return this.request('PUT', '/api/corrections', value, {maxBytes: 4096});
  }

  screenshot(pathname) {
    if (!SCREEN.test(pathname ?? '')) return Promise.reject(new Error('INVALID_REQUEST'));
    return this.request('GET', pathname, undefined, {maxBytes: 16 * 1024 * 1024, contentType: 'image/webp'});
  }
}
