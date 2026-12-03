// The one table of bridge methods the renderer may call, shared by the local
// app server (routes) and the renderer's HTTP bridge (requests). Each entry is
// [channel, how the method's arguments become the one JSON request body].
// Dependency-free ESM: imported by both Node and the browser bundle.

export const APP_PORT = 5610;
export const APP_HOSTS = Object.freeze([`127.0.0.1:${APP_PORT}`, `localhost:${APP_PORT}`, `vigil.localhost:${APP_PORT}`]);
export const APP_ADDRESS = `http://vigil.localhost:${APP_PORT}/`;

const one = value => value ?? null;
const none = () => null;

export const CHANNELS = Object.freeze({
  modelsHardware: ['tw:models:hardware', none],
  modelsDetect: ['tw:models:detect', none],
  modelsConfig: ['tw:models:config', none],
  modelsSaveConfig: ['tw:models:save-config', one],
  modelsDownload: ['tw:models:download', one],
  modelsDownloadStatus: ['tw:models:download-status', none],
  rulesList: ['tw:rules:list', none],
  rulesSave: ['tw:rules:save', one],
  categoriesList: ['tw:categories:list', none],
  categoriesSave: ['tw:categories:save', one],
  checkinsList: ['tw:checkins:list', one],
  checkinSave: ['tw:checkins:save', one],
  checkinDelete: ['tw:checkins:delete', one],
  journalRead: ['tw:journal:read', one],
  journalSave: ['tw:journal:save', one],
  journalList: ['tw:journal:list', one],
  journalTemplatesList: ['tw:journal:templates', none],
  journalTemplateSave: ['tw:journal:template-save', one],
  journalTemplateDelete: ['tw:journal:template-delete', one],
  journalDelete: ['tw:journal:delete', one],
  storageInfo: ['tw:storage:info', none],
  storageSavePolicy: ['tw:storage:save-policy', one],
  storagePurgeScreenshots: ['tw:storage:purge-screenshots', one],
  getState: ['tw:getState', none],
  start: ['tw:start', (profileId, durationSec) => ({ profileId, durationSec })],
  beginStop: ['tw:beginStop', none],
  stop: ['tw:stop', (frictionToken, typedPhrase, reason) => ({ frictionToken, typedPhrase, reason })],
  pass: ['tw:pass', one],
  saveConfig: ['tw:saveConfig', one],
  requestPs: ['tw:requestPs', none],
  testSite: ['tw:testSite', one],
  history: ['tw:history', one],
  allowSite: ['tw:allowSite', (domain, reason) => ({ domain, reason })],
  daemonStatus: ['tw:daemonStatus', none],
  restartDaemon: ['tw:restartDaemon', none],
  repairHosts: ['tw:repairHosts', none],
  captureStatus: ['tw:capture:status', none],
  activityClassification: ['tw:activity:classification', none],
  activityRetryClassification: ['tw:activity:classification-retry', none],
  saveSummaryPng: ['tw:activity:save-png', one],
  saveActivityMarkdown: ['tw:activity:save-markdown', one],
  readDay: ['tw:renderer:day', one],
  readPeriod: ['tw:renderer:period', one],
  navigateDay: ['tw:renderer:navigate-day', one],
  readEvidence: ['tw:renderer:evidence', one],
  readScreenshot: ['tw:renderer:screenshot', one],
  trackerStatus: ['tw:renderer:tracker-status', none],
  correctReview: ['tw:renderer:correct', one],
  saveTargets: ['tw:renderer:targets', one],
  setZoom: ['tw:renderer:zoom', one],
  exportPng: ['tw:activity:save-png', one],
  captureSetupSource: ['tw:capture:setup-source', one],
  captureRevokeSource: ['tw:capture:revoke-source', one],
  captureStart: ['tw:capture:start', none],
  captureStop: ['tw:capture:stop', none],
  capturePause: ['tw:capture:pause', none],
  captureResume: ['tw:capture:resume', none],
  popupDismiss: ['tw:popupDismiss', none],
  showIntervention: ['tw:showIntervention', none],
});

// The three events the server pushes over /api/events.
export const EVENTS = Object.freeze(['tw:state', 'tw:capture', 'tw:intervention']);

// URL path for a channel: tw:activity:save-png -> /api/activity/save-png
export const channelPath = channel => `/api/${channel.replace(/^tw:/, '').replaceAll(':', '/')}`;

// Shared, dependency-free validation for the model and rule boundary. Errors
// deliberately contain no payload values: configuration can contain secrets.
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const string = (value, max = 4096) => typeof value === 'string' && value.length <= max && !value.includes('\0');
const nullable = (value, max) => value === null || string(value, max);
const number = (value, max = Number.MAX_SAFE_INTEGER) => Number.isFinite(value) && value >= 0 && value <= max;
const integer = (value, max) => Number.isSafeInteger(value) && number(value, max);
const member = (value, values) => values.includes(value);
const check = condition => { if (!condition) throw new Error('INVALID_MODEL_SETTINGS'); };
const url = (value, local = false) => {
  if (value === null || value === '') return true;
  if (!string(value, 2048)) return false;
  try {
    const parsed = new URL(value);
    return ['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password && !parsed.hash &&
      (!local || ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname));
  } catch { return false; }
};
const commands = value => Array.isArray(value) && value.length <= 64 && value.every(arg => string(arg, 4096));

export function validateModelConfig(value, write = false) {
  check(object(value));
  const keys = ['mode', 'vision_url', 'vision_model', 'api_provider', 'api_url', 'api_model', 'api_key', 'has_api_key',
    'api_key_env', 'subscription_cli', 'prompt_template', 'schedule', 'quick_decider_enabled', 'decider_url',
    'ocr_engine', 'ocr_command', 'vision_command', 'timeout_seconds'];
  check(!write || Object.keys(value).every(key => keys.includes(key)));
  check(member(value.mode, ['rules_only', 'auto', 'local', 'api', 'subscription', 'vision_http', 'vision_command', 'decision_router']));
  check(url(value.vision_url, true) && nullable(value.vision_model, 512) && url(value.api_url) && nullable(value.api_model, 512));
  check(member(value.api_provider, [null, 'openai', 'anthropic', 'gemini', 'openai_compat']));
  check(member(value.subscription_cli, [null, 'claude', 'codex', 'gemini']));
  check(nullable(value.api_key_env, 128) && nullable(value.prompt_template, 32768));
  check(!write || value.api_key === undefined || string(value.api_key, 8192));
  check(write || typeof value.has_api_key === 'boolean');
  check(typeof value.quick_decider_enabled === 'boolean' && url(value.decider_url, true));
  check(member(value.ocr_engine, ['auto', 'none', 'tesseract', 'command']));
  check(commands(value.ocr_command) && commands(value.vision_command));
  check(integer(value.timeout_seconds, 3600) && value.timeout_seconds >= 1);
  const schedule = value.schedule;
  check(object(schedule) && integer(schedule.interval_minutes, 10080) && schedule.interval_minutes >= 1 && typeof schedule.idle_only === 'boolean');
  check(schedule.quiet_hours === null || (object(schedule.quiet_hours) && integer(schedule.quiet_hours.start_hour, 23) && integer(schedule.quiet_hours.end_hour, 23)));
  const { api_key, ...safe } = value;
  return write ? { ...safe, ...(api_key !== undefined ? { api_key } : {}) } : safe;
}

export function validateModelHardware(value) {
  check(object(value) && object(value.hardware) && nullable(value.recommended_id, 512));
  const h = value.hardware;
  check(integer(h.cpu_cores, 65536) && integer(h.ram_mb) && string(h.os, 128) && string(h.arch, 128));
  check(nullable(h.gpu_name, 512) && (h.vram_mb === null || integer(h.vram_mb)) && nullable(h.accelerator, 128));
  check(Array.isArray(value.catalogue) && value.catalogue.length <= 256 && value.catalogue.every(model =>
    object(model) && string(model.id, 512) && string(model.name, 512) && member(model.role, ['vision', 'ocr', 'decider']) &&
    member(model.provider, ['ollama', 'hf_gguf', 'native', 'command', 'decision_router']) && nullable(model.pull_id, 512) && integer(model.min_ram_mb) &&
    integer(model.min_vram_mb) && number(model.size_gb, 100000) && string(model.summary, 4096) &&
    member(model.fit, ['recommended', 'good', 'tight', 'limited', 'too_large', 'unsupported']) && typeof model.installed === 'boolean'));
  return value;
}

export function validateModelDetection(value) {
  check(object(value) && url(value.decision_router_url, true) && Array.isArray(value.models) && value.models.length <= 512);
  check(value.models.every(model => object(model) && string(model.name, 512) && url(model.endpoint, true) &&
    string(model.provider, 64) && typeof model.vision_capable === 'boolean' && typeof model.ocr_capable === 'boolean'));
  check(value.subscription_clis === undefined || (Array.isArray(value.subscription_clis) && value.subscription_clis.length <= 3 &&
    value.subscription_clis.every(cli => object(cli) && member(cli.id, ['claude', 'codex', 'gemini']) &&
      typeof cli.installed === 'boolean' && nullable(cli.binary, 4096))));
  return value;
}

export function validateModelDownload(value) {
  check(object(value) && member(value.status, ['idle', 'downloading', 'done', 'error']) && nullable(value.model, 512) &&
    (value.progress_pct === null || number(value.progress_pct, 100)) && nullable(value.detail, 4096));
  return value;
}

export function validateModelDownloadRequest(value) {
  check(object(value) && Object.keys(value).every(key => ['provider', 'model'].includes(key)) && value.provider === 'ollama' &&
    string(value.model, 512) && /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(value.model));
  return value;
}

export function validateRules(value) {
  if (!Array.isArray(value) || value.length > 1000 || !value.every(rule => object(rule) &&
    Object.keys(rule).every(key => ['id', 'priority', 'match_app', 'match_domain', 'match_title', 'category', 'source', 'created_at'].includes(key)) &&
    (rule.id === undefined || integer(rule.id) || string(rule.id, 128)) && Number.isSafeInteger(rule.priority) &&
    ['match_app', 'match_domain', 'match_title'].every(key => rule[key] === undefined || nullable(rule[key], 4096)) &&
    Array.isArray(rule.category) && rule.category.length > 0 && rule.category.length <= 16 && rule.category.every(part => string(part, 128) && part.trim()) &&
    (rule.source === undefined || member(rule.source, ['user', 'learned', 'builtin'])))) throw new Error('INVALID_RULES');
  return value;
}

const exactKeys = (value, keys) => object(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const categoryKeys = ['id', 'name', 'kind', 'color', 'description', 'daily_target_minutes'];
const journalWriteKeys = ['day', 'mood', 'wins', 'friction', 'tomorrow', 'notes'];
const characters = (value, max) => typeof value === 'string' && Array.from(value).length <= max && !value.includes('\0');
const validDay = value => {
  if (!string(value, 10) || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};
const checkinFields = ['day', 'started_at_ms', 'ended_at_ms', 'interval_minutes', 'kind', 'note', 'productivity'];
const checkinFail = () => { throw new Error('INVALID_CHECKIN'); };
const positiveId = n => integer(n) && n > 0;
export function validateCheckin(value, write = false) {
  const keys = write ? [...checkinFields, ...(value?.id === undefined ? [] : ['id'])] : [...checkinFields, 'id', 'created_at_ms', 'updated_at_ms'];
  if (!exactKeys(value, keys) || !validDay(value.day) || !integer(value.started_at_ms) || !integer(value.ended_at_ms) ||
      value.started_at_ms > value.ended_at_ms || !integer(value.interval_minutes, 1440) || value.interval_minutes < 1 ||
      !member(value.kind, ['pomodoro', 'interval', 'manual']) || !characters(value.note, 500) || !value.note.trim() ||
      /[\u0000-\u001f\u007f-\u009f]/u.test(value.note) || !integer(value.productivity, 5) || value.productivity < 1 ||
      (value.id !== undefined && !positiveId(value.id)) || (!write && (!integer(value.created_at_ms) || !integer(value.updated_at_ms)))) checkinFail();
  if (!write && value.note !== value.note.trim()) checkinFail();
  return value;
}
export function validateCheckinsList(value, request = false) {
  if (request) {
    if (!object(value) || !Object.keys(value).every(k => ['day', 'from', 'to', 'limit'].includes(k)) ||
      !(validDay(value.day) && value.from === undefined && value.to === undefined || value.day === undefined && validDay(value.from) && validDay(value.to) && value.from <= value.to) ||
      (value.limit !== undefined && (!integer(value.limit, 500) || value.limit < 1))) checkinFail();
  } else {
    if (!exactKeys(value, ['checkins']) || !Array.isArray(value.checkins) || value.checkins.length > 500) checkinFail();
    value.checkins.forEach(v => validateCheckin(v));
  }
  return value;
}
export function validateCheckinSave(value, response = false) {
  if (response) { if (!exactKeys(value, ['checkin'])) checkinFail(); validateCheckin(value.checkin); }
  else validateCheckin(value, true);
  return value;
}
export function validateCheckinDelete(value) {
  if (!exactKeys(value, ['id']) || !positiveId(value.id)) checkinFail();
  return value;
}
export function validateCheckinDeleteResult(value) {
  if (!exactKeys(value, ['id', 'deleted']) || !positiveId(value.id) || typeof value.deleted !== 'boolean') checkinFail();
  return value;
}
export function validateCategories(value) {
  const fail = () => { throw new Error('INVALID_CATEGORIES'); };
  if (!exactKeys(value, ['categories']) || !Array.isArray(value.categories) || value.categories.length < 1 || value.categories.length > 32) fail();
  const ids = new Set(), names = new Set();
  for (const category of value.categories) {
    if (!exactKeys(category, categoryKeys) || !string(category.id, 64) || !/^[a-z0-9_-]+$/.test(category.id) || category.id === 'unclassified' ||
        !characters(category.name, 64) || !category.name.trim() || category.name !== category.name.trim() || category.name.toLowerCase() === 'unclassified' ||
        !member(category.kind, ['focus', 'distraction', 'neutral']) || !member(category.color, ['blue', 'green', 'amber', 'violet', 'orange', 'teal', 'rose', 'slate']) ||
        !characters(category.description, 500) || !(category.daily_target_minutes === null || integer(category.daily_target_minutes, 1440)) ||
        ids.has(category.id) || names.has(category.name.toLowerCase())) fail();
    ids.add(category.id); names.add(category.name.toLowerCase());
  }
  return value;
}
// Journal entries and templates mirror trackerd/src/journal.rs: the same bounds, so
// a bad value is refused before it reaches the tracker and a bad reply never renders.
export const JOURNAL_CADENCES = Object.freeze(['daily', 'weekly', 'monthly', 'custom']);
export const JOURNAL_FIELD_TYPES = Object.freeze(['text', 'textarea', 'number', 'rating', 'slider', 'boolean', 'select', 'multiselect']);
export const JOURNAL_LEGACY_TEXT = Object.freeze(['wins', 'friction', 'tomorrow', 'notes']);
export const JOURNAL_LIMITS = Object.freeze({ templates: 50, fields: 32, values: 64, options: 24 });
const fail = () => { throw new Error('INVALID_JOURNAL'); };
export const validJournalId = value => string(value, 48) && /^[a-z0-9][a-z0-9_-]*$/.test(value);
const legacyId = id => id === 'mood' || JOURNAL_LEGACY_TEXT.includes(id);
const finite = value => typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 1e12;
const label = (value, max) => characters(value, max) && value.trim().length > 0;
const optionalKeys = (value, required, optional) => object(value) && required.every(key => Object.hasOwn(value, key)) &&
  Object.keys(value).every(key => required.includes(key) || optional.includes(key));
export function validateJournalValues(value) {
  if (!object(value) || Object.keys(value).length > JOURNAL_LIMITS.values) fail();
  for (const [key, item] of Object.entries(value)) {
    if (!validJournalId(key) || legacyId(key)) fail();
    if (!(item === null || typeof item === 'boolean' || finite(item) || characters(item, 16384) ||
      (Array.isArray(item) && item.length <= JOURNAL_LIMITS.options && item.every(choice => characters(choice, 48))))) fail();
  }
  return value;
}
const templateKeys = ['day', 'updated_at_ms', 'mood', 'wins', 'friction', 'tomorrow', 'notes', 'template_id', 'cadence', 'values'];
export function validateJournalEntry(value, write = false) {
  // A write needs the original six keys; template_id, cadence and values are optional (legacy callers).
  const ok = write ? optionalKeys(value, journalWriteKeys, ['template_id', 'cadence', 'values']) : exactKeys(value, templateKeys);
  if (!ok || !validDay(value.day) || !(value.mood === null || (integer(value.mood, 5) && value.mood >= 1)) ||
      !['wins', 'friction', 'tomorrow', 'notes'].every(key => characters(value[key], 16384)) ||
      (!write && !integer(value.updated_at_ms)) ||
      (value.template_id !== undefined && !validJournalId(value.template_id)) ||
      (value.cadence !== undefined && !member(value.cadence, JOURNAL_CADENCES))) fail();
  if (value.values !== undefined) validateJournalValues(value.values);
  return value;
}
export function validateJournalRead(value) {
  if (!optionalKeys(value, ['day'], ['template_id']) || !validDay(value.day) ||
      (value.template_id !== undefined && !validJournalId(value.template_id))) fail();
  return value;
}
export function validateJournalListRequest(value) {
  if (!object(value) || !Object.keys(value).every(key => ['limit', 'q', 'cadence', 'template_id'].includes(key)) ||
      (value.limit !== undefined && (!integer(value.limit, 400) || value.limit < 1)) ||
      (value.q !== undefined && !characters(value.q, 16384)) ||
      (value.cadence !== undefined && !member(value.cadence, JOURNAL_CADENCES)) ||
      (value.template_id !== undefined && !validJournalId(value.template_id))) fail();
  return value;
}
export function validateJournalList(value) {
  if (!exactKeys(value, ['entries']) || !Array.isArray(value.entries) || value.entries.length > 400) fail();
  value.entries.forEach(entry => validateJournalEntry(entry));
  return value;
}
const fieldKeys = ['id', 'label', 'type', 'placeholder', 'min', 'max', 'step', 'unit', 'options'];
export function validateJournalField(field) {
  if (!optionalKeys(field, ['id', 'label', 'type'], fieldKeys.slice(3)) || !validJournalId(field.id) ||
      !label(field.label, 80) || !member(field.type, JOURNAL_FIELD_TYPES)) fail();
  const maybe = (key, test) => field[key] === undefined || field[key] === null || test(field[key]);
  if (!maybe('placeholder', v => characters(v, 200)) || !maybe('unit', v => characters(v, 16)) ||
      !['min', 'max', 'step'].every(key => maybe(key, finite))) fail();
  const options = field.options ?? null;
  if (options !== null && (!Array.isArray(options) || options.length > JOURNAL_LIMITS.options ||
      !options.every(option => label(option, 48)) ||
      new Set(options.map(option => option.trim().toLowerCase())).size !== options.length)) fail();
  const { min = null, max = null, step = null } = field;
  if (field.type === 'rating' && !(Number.isInteger(min ?? 1) && Number.isInteger(max ?? 5) && (min ?? 1) >= 0 && (min ?? 1) < (max ?? 5) && (max ?? 5) <= 10)) fail();
  if (field.type === 'slider' && !((min ?? 0) < (max ?? 100) && (step ?? 1) > 0)) fail();
  if (field.type === 'number' && ((min !== null && max !== null && min > max) || (step !== null && step <= 0))) fail();
  if ((field.type === 'select' || field.type === 'multiselect') && !options?.length) fail();
  if (field.id === 'mood' && !(field.type === 'rating' && (min ?? 1) >= 1 && (max ?? 5) <= 5)) fail();
  if (JOURNAL_LEGACY_TEXT.includes(field.id) && !member(field.type, ['text', 'textarea'])) fail();
  return field;
}
const templateFields = ['id', 'name', 'cadence', 'description', 'fields', 'is_default', 'updated_at_ms'];
export function validateJournalTemplate(value, write = false) {
  const ok = write ? optionalKeys(value, ['id', 'name', 'cadence', 'fields'], ['description', 'is_default', 'updated_at_ms']) : exactKeys(value, templateFields);
  if (!ok || !validJournalId(value.id) || !label(value.name, 64) || !member(value.cadence, JOURNAL_CADENCES) ||
      !(value.description === undefined || characters(value.description, 500)) ||
      !(value.is_default === undefined || typeof value.is_default === 'boolean') ||
      !(value.updated_at_ms === undefined || integer(value.updated_at_ms)) ||
      !Array.isArray(value.fields) || value.fields.length < 1 || value.fields.length > JOURNAL_LIMITS.fields) fail();
  value.fields.forEach(validateJournalField);
  if (new Set(value.fields.map(field => field.id)).size !== value.fields.length) fail();
  return value;
}
export function validateJournalTemplates(value) {
  if (!exactKeys(value, ['templates']) || !Array.isArray(value.templates) || value.templates.length < 1 ||
      value.templates.length > JOURNAL_LIMITS.templates) fail();
  value.templates.forEach(template => validateJournalTemplate(template));
  return value;
}
export function validateJournalTemplateDelete(value) {
  if (!exactKeys(value, ['id']) || !validJournalId(value.id)) fail();
  return value;
}
// Deleting one entry takes the read shape: a day and an optional template id.
export const validateJournalDelete = value => validateJournalRead(value);
export function validateJournalDeleteResult(value) {
  if (!exactKeys(value, ['deleted', 'day', 'template_id']) || typeof value.deleted !== 'boolean' ||
      !validDay(value.day) || !validJournalId(value.template_id)) fail();
  return value;
}
// GET /api/storage in trackerd/src/web.rs: live disk use and row counts.
const storageKeys = ['data_dir', 'database_path', 'screenshots_dir', 'database_bytes', 'screenshots_bytes', 'screenshots_count',
  'screenshots_truncated', 'retention_days', 'max_screenshot_bytes', 'observations_count', 'journal_entries_count'];
export function validateStorageInfo(value) {
  if (!exactKeys(value, storageKeys) || !string(value.data_dir) || !string(value.database_path) || !string(value.screenshots_dir) ||
      typeof value.screenshots_truncated !== 'boolean' ||
      !['database_bytes', 'screenshots_bytes', 'screenshots_count', 'retention_days', 'max_screenshot_bytes',
        'observations_count', 'journal_entries_count'].every(key => integer(value[key]))) throw new Error('INVALID_STORAGE');
  return value;
}

export function validateStoragePolicy(value) {
  if (!exactKeys(value, ['retention_days', 'max_screenshot_bytes']) || !integer(value.retention_days, 36500) ||
      !integer(value.max_screenshot_bytes, 1024 ** 4)) throw new Error('INVALID_STORAGE_POLICY');
  return value;
}
export function validateStoragePurgeRequest(value) {
  if (!exactKeys(value, ['before_day']) || !(value.before_day === null || validDay(value.before_day))) throw new Error('INVALID_STORAGE_PURGE');
  return value;
}
export function validateStoragePurgeResult(value) {
  if (!exactKeys(value, ['deleted_files', 'freed_bytes', 'updated_observations', 'before_day']) ||
      !['deleted_files', 'freed_bytes', 'updated_observations'].every(k => integer(value[k])) ||
      !(value.before_day === null || validDay(value.before_day))) throw new Error('INVALID_STORAGE_PURGE');
  return value;
}
