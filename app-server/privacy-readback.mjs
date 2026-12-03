import { isIP } from 'node:net';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NIL_UUID = '00000000-0000-0000-0000-000000000000';
const STORAGE_CLASSES = ['screen', 'audio_mic', 'audio_system', 'export', 'synthetic', 'metadata',
  'ocr', 'transcript', 'activity', 'correction', 'journal', 'review'];
const SOURCE_KINDS = new Set(['synthetic', 'screen', 'window', 'browser', 'input', 'session']);
const SESSION_STATES = new Set(['active', 'locked', 'suspended']);
const HEALTH = new Set(['starting', 'healthy', 'degraded', 'unavailable', 'paused', 'failed', 'stopped']);
const CLASSIC_MANAGED = new Set(['app', 'window_title']);
const NETWORK_MANAGED = new Set(['application_id', 'remote_ip', 'remote_cidr', 'hostname_suffix']);

export class PrivacyReadbackError extends Error {
  constructor(code = 'INVALID_RESPONSE') { super(code); this.name = 'PrivacyReadbackError'; this.code = code; }
}
const reject = (code = 'INVALID_RESPONSE') => { throw new PrivacyReadbackError(code); };
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const exact = (value, keys) => object(value) && Object.keys(value).sort().join('\0') === [...keys].sort().join('\0');
const integer = value => Number.isSafeInteger(value) && value >= 0;
const signed = value => Number.isSafeInteger(value) && value >= -2147483648 && value <= 2147483647;
const uuid = value => typeof value === 'string' && value === value.toLowerCase() && UUID.test(value) && value !== NIL_UUID;
const text = (value, max) => typeof value === 'string' && value.length > 0 && Buffer.byteLength(value) <= max &&
  !/[\u0000-\u001f\u007f]/.test(value);
const pattern = value => text(value, 4096) && value.trim().length > 0;
const hostname = value => typeof value === 'string' && value.length <= 253 && value === value.toLowerCase() &&
  value.split('.').every(label => label.length > 0 && label.length <= 63 && !label.startsWith('-') &&
    !label.endsWith('-') && /^[a-z0-9-]+$/.test(label));

function validClassicMatcher(value, canonical = true) {
  if (!object(value) || typeof value.type !== 'string') return false;
  if (value.type === 'source_kind') return exact(value, ['type', 'kind']) && SOURCE_KINDS.has(value.kind);
  if (['app', 'process', 'window_title', 'url_prefix'].includes(value.type)) {
    return exact(value, ['type', 'pattern']) && pattern(value.pattern) &&
      (!canonical || value.type === 'url_prefix' || value.pattern === value.pattern.toLowerCase());
  }
  if (value.type === 'domain') return exact(value, ['type', 'pattern']) && hostname(value.pattern);
  if (value.type === 'schedule') return exact(value, ['type', 'start_minute', 'end_minute']) &&
    integer(value.start_minute) && integer(value.end_minute) && value.start_minute < 1440 &&
    value.end_minute < 1440 && value.start_minute !== value.end_minute;
  return ['locked', 'global_pause'].includes(value.type) && exact(value, ['type', 'value']) && typeof value.value === 'boolean';
}
function validClassicRule(rule, editable = false) {
  const keys = editable ? ['id', 'priority', 'enabled', 'matcher'] :
    ['id', 'priority', 'enabled', 'matcher', 'action', 'schemaVersion'];
  return exact(rule, keys) && (rule.id === null && editable || uuid(rule.id)) && signed(rule.priority) &&
    typeof rule.enabled === 'boolean' && validClassicMatcher(rule.matcher, !editable) &&
    (editable || ['accepted', 'excluded'].includes(rule.action) && rule.schemaVersion === 1);
}

function parseIp(value) {
  if (typeof value !== 'string' || !isIP(value)) return null;
  if (isIP(value) === 4) return { bits: 32, value: value.split('.').reduce((n, part) => n << 8n | BigInt(part), 0n) };
  const halves = value.toLowerCase().split('::');
  if (halves.length > 2) return null;
  const parse = side => side ? side.split(':').flatMap(part => part.includes('.')
    ? [Number(part.split('.')[0]) * 256 + Number(part.split('.')[1]), Number(part.split('.')[2]) * 256 + Number(part.split('.')[3])]
    : [parseInt(part, 16)]) : [];
  const left = parse(halves[0]); const right = parse(halves[1]);
  const words = halves.length === 2 ? [...left, ...Array(8 - left.length - right.length).fill(0), ...right] : left;
  if (words.length !== 8 || words.some(word => !Number.isInteger(word) || word < 0 || word > 65535)) return null;
  return { bits: 128, value: words.reduce((n, word) => n << 16n | BigInt(word), 0n) };
}
function canonicalCidr(network, prefix) {
  const parsed = parseIp(network);
  if (!parsed || !integer(prefix) || prefix > parsed.bits) return false;
  const hostBits = BigInt(parsed.bits - prefix);
  return hostBits === 0n || (parsed.value & ((1n << hostBits) - 1n)) === 0n;
}
function validNetworkMatcher(value, canonical = true) {
  if (!object(value) || typeof value.type !== 'string') return false;
  if (value.type === 'application_id') return exact(value, ['type', 'application_id']) && pattern(value.application_id) &&
    (!canonical || value.application_id === value.application_id.toLowerCase());
  if (value.type === 'session_state') return exact(value, ['type', 'state']) && SESSION_STATES.has(value.state);
  if (value.type === 'remote_ip') return exact(value, ['type', 'address']) && isIP(value.address) !== 0;
  if (value.type === 'remote_cidr') return exact(value, ['type', 'network', 'prefix']) && canonicalCidr(value.network, value.prefix);
  return value.type === 'hostname_suffix' && exact(value, ['type', 'suffix']) && hostname(value.suffix);
}
function validNetworkRule(rule, editable = false) {
  return exact(rule, ['id', 'priority', 'enabled', 'matcher']) &&
    (rule.id === null && editable || uuid(rule.id)) && signed(rule.priority) &&
    typeof rule.enabled === 'boolean' && validNetworkMatcher(rule.matcher, !editable);
}

export function normalizeClassicPrivacy(value) {
  if (!exact(value, ['generation', 'rules']) || !integer(value.generation) ||
      !Array.isArray(value.rules) || value.rules.length > 1024 || !value.rules.every(rule => validClassicRule(rule)) ||
      new Set(value.rules.map(rule => rule.id)).size !== value.rules.length || !ordered(value.rules)) reject();
  return value;
}
export function normalizeNetworkPrivacy(value) {
  if (!exact(value, ['revision', 'provenance', 'rules']) || !integer(value.revision) ||
      !Array.isArray(value.provenance) || value.provenance.length > 64 ||
      value.provenance.some(id => !uuid(id)) || new Set(value.provenance).size !== value.provenance.length ||
      !Array.isArray(value.rules) || value.rules.length > 256 || !value.rules.every(rule => validNetworkRule(rule)) ||
      (value.revision === 0 ? value.provenance.length !== 0 || value.rules.length !== 0 : value.provenance.length === 0) ||
      new Set(value.rules.map(rule => rule.id)).size !== value.rules.length || !ordered(value.rules)) reject();
  return value;
}
export function normalizeStorage(value) {
  if (!exact(value, ['basis', 'classes']) || value.basis !== 'logical_payload_bytes' ||
      !Array.isArray(value.classes) || value.classes.length !== STORAGE_CLASSES.length ||
      value.classes.some((row, index) => !exact(row, ['class', 'count', 'bytes']) ||
        row.class !== STORAGE_CLASSES[index] || !integer(row.count) || !integer(row.bytes))) reject();
  return value;
}
export function normalizeManagementHealth(value) {
  if (!exact(value, ['queued', 'claimed', 'oldestQueuedAt', 'queuedLagMs']) ||
      !integer(value.queued) || !integer(value.claimed) || value.queued === 0 &&
      (value.oldestQueuedAt !== null || value.queuedLagMs !== null) || value.queued > 0 &&
      (!integer(value.oldestQueuedAt) || !integer(value.queuedLagMs))) reject();
  return value;
}
function validHealthPayload(value, sourceId, wallTimeMs) {
  if (!exact(value, ['sourceId', 'status', 'reason', 'timestamp', 'schemaVersion']) ||
      !text(value.sourceId, 128) || value.sourceId !== sourceId || !HEALTH.has(value.status) ||
      !(value.reason === null || text(value.reason, 500)) || value.schemaVersion !== 1 ||
      !exact(value.timestamp, ['wallTimeMs', 'monotonicNs']) || value.timestamp.wallTimeMs !== wallTimeMs ||
      !integer(value.timestamp.monotonicNs)) return false;
  return ['starting', 'healthy'].includes(value.status) || value.reason !== null;
}
export function normalizeSourceHealth(value) {
  if (!exact(value, ['items', 'nextCursor']) || !Array.isArray(value.items) || value.items.length > 100 ||
      !value.items.every(row => exact(row, ['id', 'sourceId', 'wallTimeMs', 'health']) && uuid(row.id) &&
        text(row.sourceId, 128) && integer(row.wallTimeMs) && validHealthPayload(row.health, row.sourceId, row.wallTimeMs)) ||
      !(value.nextCursor === null || validHealthCursor(value.nextCursor))) reject();
  return value;
}

function ordered(rules) {
  return rules.every((rule, index) => index === 0 || rules[index - 1].priority < rule.priority ||
    rules[index - 1].priority === rule.priority && rules[index - 1].id < rule.id);
}
function validHealthCursor(value) {
  if (typeof value !== 'string' || value.length > 128) return false;
  const split = value.indexOf(':');
  if (split < 1 || !uuid(value.slice(split + 1)) || !/^(?:0|[1-9]\d*)$/.test(value.slice(0, split))) return false;
  const wall = Number(value.slice(0, split));
  return integer(wall);
}

function managedInput(input, expectedKey, validator, max) {
  if (!exact(input, [expectedKey, 'rules']) || !integer(input[expectedKey]) || !Array.isArray(input.rules) ||
      input.rules.length > max || !input.rules.every(rule => validator(rule, true))) reject('INVALID_REQUEST');
  const existing = input.rules.filter(rule => rule.id !== null).map(rule => rule.id);
  if (new Set(existing).size !== existing.length) reject('INVALID_REQUEST');
}

export function createPrivacyReadback({ readClient, mutationClient, createId } = {}) {
  if (!readClient || !mutationClient || typeof createId !== 'function' ||
      !['classicPrivacy', 'networkPrivacy', 'dataStorage', 'sourceHealth', 'managementHealth']
        .every(method => typeof readClient[method] === 'function') ||
      !['setClassicPrivacy', 'setNetworkPrivacy'].every(method => typeof mutationClient[method] === 'function')) reject();
  const freshId = occupied => {
    const id = createId();
    if (!uuid(id) || occupied.has(id)) reject('INVALID_REQUEST');
    occupied.add(id); return id;
  };
  return {
    async classic() { return normalizeClassicPrivacy(await readClient.classicPrivacy()); },
    async network() { return normalizeNetworkPrivacy(await readClient.networkPrivacy()); },
    async storage() { return normalizeStorage(await readClient.dataStorage()); },
    async sourceHealth(options) { return normalizeSourceHealth(await readClient.sourceHealth(options)); },
    async managementHealth() { return normalizeManagementHealth(await readClient.managementHealth()); },
    async updateClassic(input) {
      managedInput(input, 'expectedGeneration', validClassicRule, 1024);
      if (input.rules.some(rule => !CLASSIC_MANAGED.has(rule.matcher.type))) reject('INVALID_REQUEST');
      const [current, network] = await Promise.all([this.classic(), this.network()]);
      if (current.generation !== input.expectedGeneration) reject('REVISION_CONFLICT');
      const currentManaged = new Set(current.rules.filter(rule => rule.action === 'excluded' &&
        CLASSIC_MANAGED.has(rule.matcher.type)).map(rule => rule.id));
      if (input.rules.some(rule => rule.id !== null && !currentManaged.has(rule.id))) reject('INVALID_REQUEST');
      const occupied = new Set([...current.rules, ...network.rules].map(rule => rule.id));
      const rules = current.rules.filter(rule => rule.action !== 'excluded' ||
        !CLASSIC_MANAGED.has(rule.matcher.type)).concat(input.rules.map(rule => ({
        ...rule, id: rule.id ?? freshId(occupied), action: 'excluded', schemaVersion: 1,
      })));
      return normalizeClassicPrivacy(await mutationClient.setClassicPrivacy({ expectedGeneration: current.generation, rules }));
    },
    async updateNetwork(input) {
      managedInput(input, 'expectedRevision', validNetworkRule, 256);
      if (input.rules.some(rule => !NETWORK_MANAGED.has(rule.matcher.type))) reject('INVALID_REQUEST');
      const [classic, current] = await Promise.all([this.classic(), this.network()]);
      if (current.revision !== input.expectedRevision) reject('REVISION_CONFLICT');
      const currentManaged = new Set(current.rules.filter(rule => NETWORK_MANAGED.has(rule.matcher.type)).map(rule => rule.id));
      if (input.rules.some(rule => rule.id !== null && !currentManaged.has(rule.id))) reject('INVALID_REQUEST');
      const occupied = new Set([...classic.rules, ...current.rules].map(rule => rule.id));
      const rules = current.rules.filter(rule => !NETWORK_MANAGED.has(rule.matcher.type)).concat(input.rules.map(rule => ({
        ...rule, id: rule.id ?? freshId(occupied),
      })));
      return normalizeNetworkPrivacy(await mutationClient.setNetworkPrivacy({ expectedRevision: current.revision, rules }));
    },
  };
}
