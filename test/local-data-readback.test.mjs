import test from 'node:test';
import assert from 'node:assert/strict';
import { createLocalDataReadback, normalizeDerivedPreview, normalizeExportStatus,
  normalizeJobStatus, LocalDataReadbackError } from '../app-server/local-data-readback.mjs';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const HASH = 'a'.repeat(64);

test('completed export may no longer have retrievable media', () => {
  assert.equal(normalizeExportStatus({ id: A, status: 'completed', available: false, sizeBytes: '42',
    error: null, createdAt: 1, startedAt: 1, completedAt: 2 }).available, false);
});

test('local-data readback accepts only opaque bounded status projections', () => {
  assert.deepEqual(normalizeExportStatus({ id: A, status: 'completed', available: true, sizeBytes: '9007199254740993',
    error: null, createdAt: 10, startedAt: 11, completedAt: 12 }).sizeBytes, '9007199254740993');
  assert.equal(normalizeJobStatus({ id: A, status: 'running', processed: 4, total: 10, error: null,
    createdAt: 10, startedAt: 11, completedAt: null }).processed, 4);
  assert.equal(normalizeDerivedPreview({ id: A, revision: 7, previewHash: HASH,
    counts: { reviewCorrections: 2, journalLinks: 3 }, createdAt: 10, expiresAt: 60_010 }).revision, 7);
  for (const bad of [
    { id: A, status: 'completed', available: true, sizeBytes: '1', error: null, createdAt: 1,
      startedAt: 1, completedAt: 2, path: '/secret' },
    { id: A, status: 'failed', available: true, sizeBytes: null, error: 'interrupted', createdAt: 1,
      startedAt: 1, completedAt: 2 },
  ]) assert.throws(() => normalizeExportStatus(bad), LocalDataReadbackError);
  for (const bad of [
    { id: A, status: 'running', processed: 1, total: 1001, error: null, createdAt: 1, startedAt: 1, completedAt: null },
    { id: A, status: 'completed', processed: 1, total: 1, error: null, createdAt: 5, startedAt: 4, completedAt: 6 },
    { id: A, status: 'completed', processed: 1, total: 1, error: null, createdAt: 1, startedAt: 3, completedAt: 2 },
  ]) assert.throws(() => normalizeJobStatus(bad), LocalDataReadbackError);
  assert.throws(() => normalizeDerivedPreview({ id: A, revision: 1, previewHash: HASH,
    counts: { reviewCorrections: 0, journalLinks: 0 }, createdAt: 10, expiresAt: 11 }), LocalDataReadbackError);
});

test('local-data mutations bind main-generated keys and authoritative global revision', async () => {
  const calls = [];
  let revision = 7;
  const readback = createLocalDataReadback({
    readClient: {
      dataStatus: async () => ({ evidence: 2, derived: 3, pendingActions: 0, dataControlRevision: revision }),
      exportStatus: async id => ({ id, status: 'completed', available: true, sizeBytes: '20', error: null,
        createdAt: 10, startedAt: 10, completedAt: 11 }),
      jobStatus: async id => ({ id, status: 'completed', processed: 2, total: 2, error: null,
        createdAt: 10, startedAt: 10, completedAt: 11 }),
    },
    mutationClient: {
      createExport: async body => { calls.push(['export', body]); return { id: A, status: 'completed', available: true,
        sizeBytes: '20', error: null, createdAt: 10, startedAt: 10, completedAt: 11 }; },
      previewDerivedDelete: async body => { calls.push(['preview', body]); return { id: B, revision,
        previewHash: HASH, counts: { reviewCorrections: 2, journalLinks: 3 }, createdAt: 10, expiresAt: 60_010 }; },
      commitDerivedDelete: async body => { calls.push(['commit', body]); revision += 1; return { previewId: B,
        revision, deleted: { reviewCorrections: 2, journalLinks: 3 }, committedAt: 20 }; },
      createReprocess: async body => { calls.push(['reprocess', body]); return { id: A, status: 'completed',
        processed: 2, total: 2, error: null, createdAt: 10, startedAt: 10, completedAt: 11 }; },
    },
    createId: () => A,
    now: () => 20,
  });
  const scope = { type: 'evidence_ids', ids: [A, B] };
  await assert.rejects(readback.createExport({ scope, includeMedia: false, path: '/tmp/out' }),
    error => error.code === 'INVALID_REQUEST');
  await assert.rejects(readback.createReprocess({ scope, processors: ['shell'] }),
    error => error.code === 'INVALID_REQUEST');
  await readback.createExport({ scope, includeMedia: true });
  const preview = await readback.previewDerived({ scope, classes: ['review_corrections', 'journal_links'] });
  await readback.commitDerived({ previewId: preview.id, previewHash: preview.previewHash });
  await readback.createReprocess({ scope });
  assert.deepEqual(calls, [
    ['export', { idempotencyKey: A, expectedRevision: 7, scope, includeMedia: true }],
    ['preview', { expectedRevision: 7, scope, classes: ['review_corrections', 'journal_links'] }],
    ['commit', { previewId: B, previewHash: HASH }],
    ['reprocess', { idempotencyKey: A, expectedRevision: 8, scope, processors: ['search_index'] }],
  ]);
});

test('derived commit rejects expired and stale previews before mutation', async () => {
  let revision = 2; let commits = 0;
  const readback = createLocalDataReadback({ readClient: { dataStatus: async () =>
    ({ evidence: 1, derived: 1, pendingActions: 0, dataControlRevision: revision }), exportStatus: async () => {}, jobStatus: async () => {} },
  mutationClient: { createExport: async () => {}, createReprocess: async () => {},
    previewDerivedDelete: async () => ({ id: B, revision: 2, previewHash: HASH,
      counts: { reviewCorrections: 1, journalLinks: 0 }, createdAt: 1, expiresAt: 1001 }),
    commitDerivedDelete: async () => { commits += 1; } }, createId: () => A, now: () => 50 });
  const preview = await readback.previewDerived({ scope: { type: 'range', from: 1, to: 2 }, classes: ['review_corrections'] });
  revision = 3;
  await assert.rejects(readback.commitDerived({ previewId: preview.id, previewHash: HASH }),
    error => error.code === 'REVISION_CONFLICT');
  assert.equal(commits, 0);
});

test('derived commit rejects counts or final revision not bound to the preview', async () => {
  let statusReads = 0;
  const readback = createLocalDataReadback({ readClient: { dataStatus: async () => ({ evidence: 1, derived: 1,
    pendingActions: 0, dataControlRevision: statusReads++ < 2 ? 2 : 1 }), exportStatus: async () => {}, jobStatus: async () => {} },
  mutationClient: { createExport: async () => {}, createReprocess: async () => {}, previewDerivedDelete: async () =>
    ({ id: B, revision: 2, previewHash: HASH, counts: { reviewCorrections: 1, journalLinks: 0 }, createdAt: 1, expiresAt: 60_001 }),
  commitDerivedDelete: async () => ({ previewId: B, revision: 3,
    deleted: { reviewCorrections: 9, journalLinks: 0 }, committedAt: 2 }) }, createId: () => A, now: () => 2 });
  const preview = await readback.previewDerived({ scope: { type: 'range', from: 1, to: 2 }, classes: ['review_corrections'] });
  await assert.rejects(readback.commitDerived({ previewId: preview.id, previewHash: HASH }),
    error => error.code === 'INVALID_RESPONSE');
  let reads = 0;
  const regressed = createLocalDataReadback({ readClient: { dataStatus: async () => ({ evidence: 1, derived: 1,
    pendingActions: 0, dataControlRevision: reads++ < 2 ? 2 : 1 }), exportStatus: async () => {}, jobStatus: async () => {} },
  mutationClient: { createExport: async () => {}, createReprocess: async () => {}, previewDerivedDelete: async () =>
    ({ id: B, revision: 2, previewHash: HASH, counts: { reviewCorrections: 1, journalLinks: 0 }, createdAt: 1, expiresAt: 60_001 }),
  commitDerivedDelete: async () => ({ previewId: B, revision: 3,
    deleted: { reviewCorrections: 1, journalLinks: 0 }, committedAt: 2 }) }, createId: () => A, now: () => 2 });
  const second = await regressed.previewDerived({ scope: { type: 'range', from: 1, to: 2 }, classes: ['review_corrections'] });
  await assert.rejects(regressed.commitDerived({ previewId: second.id, previewHash: HASH }),
    error => error.code === 'INVALID_RESPONSE');
});
