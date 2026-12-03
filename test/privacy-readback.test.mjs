import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PrivacyReadbackError,
  createPrivacyReadback,
  normalizeClassicPrivacy,
  normalizeManagementHealth,
  normalizeNetworkPrivacy,
  normalizeSourceHealth,
  normalizeStorage,
} from '../app-server/privacy-readback.mjs';

const IDS = {
  app: '11111111-1111-4111-8111-111111111111', unmanaged: '22222222-2222-4222-8222-222222222222',
  network: '33333333-3333-4333-8333-333333333333', provenance: '44444444-4444-4444-8444-444444444444',
  fresh: '55555555-5555-4555-8555-555555555555', event: '66666666-6666-4666-8666-666666666666',
  accepted: '77777777-7777-4777-8777-777777777777',
};
const classic = () => ({ generation: 4, rules: [
  { id: IDS.accepted, priority: 0, enabled: true, matcher: { type: 'app', pattern: 'trusted-app' },
    action: 'accepted', schemaVersion: 1 },
  { id: IDS.unmanaged, priority: 1, enabled: true, matcher: { type: 'locked', value: true },
    action: 'excluded', schemaVersion: 1 },
  { id: IDS.app, priority: 2, enabled: true, matcher: { type: 'app', pattern: 'firefox-dev' },
    action: 'excluded', schemaVersion: 1 },
] });
const network = () => ({ revision: 3, provenance: [IDS.provenance], rules: [
  { id: IDS.network, priority: 1, enabled: true,
    matcher: { type: 'remote_cidr', network: '10.0.0.0', prefix: 8 } },
] });

test('privacy normalizers accept only exact bounded backend projections', () => {
  assert.equal(normalizeClassicPrivacy(classic()).generation, 4);
  assert.equal(normalizeNetworkPrivacy(network()).revision, 3);
  const classes = ['screen', 'audio_mic', 'audio_system', 'export', 'synthetic', 'metadata',
    'ocr', 'transcript', 'activity', 'correction', 'journal', 'review'];
  const storage = { basis: 'logical_payload_bytes', classes: classes.map((className, index) =>
    ({ class: className, count: index, bytes: index * 10 })) };
  assert.equal(normalizeStorage(storage), storage);
  assert.deepEqual(normalizeManagementHealth({ queued: 2, claimed: 1, oldestQueuedAt: 100, queuedLagMs: 20 }),
    { queued: 2, claimed: 1, oldestQueuedAt: 100, queuedLagMs: 20 });
  const health = { items: [{ id: IDS.event, sourceId: IDS.network, wallTimeMs: 100,
    health: { sourceId: IDS.network, status: 'stopped', reason: 'user stopped capture',
      timestamp: { wallTimeMs: 100, monotonicNs: 20 }, schemaVersion: 1 } }], nextCursor: null };
  assert.equal(normalizeSourceHealth(health), health);

  for (const hostile of [
    { ...classic(), extra: true },
    { ...network(), provenance: [] },
    { ...storage, basis: 'physical_disk_bytes' },
    { queued: 0, claimed: 0, oldestQueuedAt: 1, queuedLagMs: 1 },
    { items: [{ ...health.items[0], health: { status: 'stopped' } }], nextCursor: null },
  ]) assert.throws(() => {
    if ('generation' in hostile) normalizeClassicPrivacy(hostile);
    else if ('revision' in hostile) normalizeNetworkPrivacy(hostile);
    else if ('basis' in hostile) normalizeStorage(hostile);
    else if ('queued' in hostile) normalizeManagementHealth(hostile);
    else normalizeSourceHealth(hostile);
  }, PrivacyReadbackError);

  const noncanonicalClassic = classic(); noncanonicalClassic.rules[2].matcher.pattern = 'Firefox-Dev';
  assert.throws(() => normalizeClassicPrivacy(noncanonicalClassic), PrivacyReadbackError);
  const unsorted = classic(); unsorted.rules.reverse();
  assert.throws(() => normalizeClassicPrivacy(unsorted), PrivacyReadbackError);
  const unsafeCursor = structuredClone(health); unsafeCursor.nextCursor =
    `9007199254740992:${IDS.event}`;
  assert.throws(() => normalizeSourceHealth(unsafeCursor), PrivacyReadbackError);
});

test('classic update generates IDs in main, fixes action/schema and preserves unmanaged rules', async () => {
  const calls = [];
  const readClient = { classicPrivacy: async () => classic(), networkPrivacy: async () => network(),
    dataStorage: async () => {}, sourceHealth: async () => {}, managementHealth: async () => {} };
  const mutationClient = { setClassicPrivacy: async input => {
    calls.push(structuredClone(input));
    return { generation: 5, rules: input.rules };
  }, setNetworkPrivacy: async () => network() };
  const privacy = createPrivacyReadback({ readClient, mutationClient, createId: () => IDS.fresh });
  const result = await privacy.updateClassic({ expectedGeneration: 4, rules: [
    { id: IDS.app, priority: 3, enabled: false, matcher: { type: 'app', pattern: 'code' } },
    { id: null, priority: 4, enabled: true, matcher: { type: 'window_title', pattern: 'private' } },
  ] });
  assert.equal(result.generation, 5);
  assert.deepEqual(calls[0], { expectedGeneration: 4, rules: [
    classic().rules[0],
    classic().rules[1],
    { id: IDS.app, priority: 3, enabled: false, matcher: { type: 'app', pattern: 'code' },
      action: 'excluded', schemaVersion: 1 },
    { id: IDS.fresh, priority: 4, enabled: true, matcher: { type: 'window_title', pattern: 'private' },
      action: 'excluded', schemaVersion: 1 },
  ] });
});

test('network update rejects noncanonical CIDR and cannot reuse or invent existing IDs', async () => {
  const calls = [];
  const privacy = createPrivacyReadback({
    readClient: { classicPrivacy: async () => classic(), networkPrivacy: async () => network(),
      dataStorage: async () => {}, sourceHealth: async () => {}, managementHealth: async () => {} },
    mutationClient: { setClassicPrivacy: async () => classic(),
      setNetworkPrivacy: async input => { calls.push(input); return network(); } },
    createId: () => IDS.fresh,
  });
  await assert.rejects(privacy.updateNetwork({ expectedRevision: 3, rules: [{ id: null, priority: 1,
    enabled: true, matcher: { type: 'remote_cidr', network: '10.1.0.0', prefix: 8 } }] }),
  error => error instanceof PrivacyReadbackError && error.code === 'INVALID_REQUEST');
  await assert.rejects(privacy.updateNetwork({ expectedRevision: 3, rules: [{ id: IDS.app, priority: 1,
    enabled: true, matcher: { type: 'remote_ip', address: '127.0.0.1' } }] }), PrivacyReadbackError);
  assert.equal(calls.length, 0);
});
