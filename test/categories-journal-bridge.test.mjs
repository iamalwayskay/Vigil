import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { CHANNELS, validateCategories, validateJournalEntry, validateJournalListRequest, validateJournalRead, validateJournalTemplate,
  validateJournalTemplates, validateJournalTemplateDelete, validateJournalValues, validateJournalDelete, validateJournalDeleteResult,
  validateStorageInfo } from '../shared/app-channels.mjs';
import { TrackerClient } from '../app-server/tracker-client.mjs';

const category = { id: 'study', name: 'Study', kind: 'focus', color: 'blue', description: 'Study time', daily_target_minutes: 60 };
const write = { day: '2026-12-02', mood: 4, wins: 'Finished work', friction: '', tomorrow: '', notes: '' };
const entry = { ...write, updated_at_ms: 123, template_id: 'daily-default', cadence: 'daily', values: { focus: 70, deep_work: true, tags: ['Gym'] } };
const field = (id, type, extra = {}) => ({ id, label: id, type, placeholder: null, min: null, max: null, step: null, unit: null, options: null, ...extra });
const template = { id: 'gym-log', name: 'Gym log', cadence: 'custom', description: '', is_default: true, updated_at_ms: 1,
  fields: [field('lift', 'text'), field('rpe', 'rating', { min: 1, max: 10 }), field('pump', 'slider', { min: 0, max: 100, step: 5, unit: '%' }),
    field('split', 'select', { options: ['Push', 'Pull'] }), field('pr', 'boolean'), field('tags', 'multiselect', { options: ['Heavy'] }),
    field('weight', 'number', { unit: 'kg' }), field('notes', 'textarea')] };

test('categories and journal validators enforce the contract', () => {
  assert.deepEqual(validateCategories({ categories: [category] }), { categories: [category] });
  for (const categories of [[], [category, category], [{ ...category, id: '../study' }], [{ ...category, name: 'Unclassified' }], [{ ...category, color: 'red' }]]) {
    assert.throws(() => validateCategories({ categories }), /INVALID_CATEGORIES/);
  }
  assert.deepEqual(validateJournalEntry(write, true), write);
  assert.deepEqual(validateJournalEntry(entry), entry);
  for (const value of [{ ...write, day: '2026-02-30' }, { ...write, mood: 0 }, { ...write, notes: 'x'.repeat(16385) }, { ...write, extra: true }]) {
    assert.throws(() => validateJournalEntry(value, true), /INVALID_JOURNAL/);
  }
  assert.throws(() => validateJournalListRequest({ limit: 0 }), /INVALID_JOURNAL/);
  // Legacy writes still pass; template keys are optional on write and required on read.
  const custom = { ...write, template_id: 'weekly-default', cadence: 'weekly', values: { score: 8, theme: 'Ship' } };
  assert.deepEqual(validateJournalEntry(custom, true), custom);
  assert.throws(() => validateJournalEntry({ ...write, updated_at_ms: 1 }), /INVALID_JOURNAL/);
  for (const value of [{ ...write, template_id: 'Bad Id' }, { ...write, cadence: 'yearly' }, { ...write, values: { wins: 'x' } },
    { ...write, values: { nested: { a: 1 } } }, { ...write, values: { list: [1] } }, { ...write, values: [] }]) {
    assert.throws(() => validateJournalEntry(value, true), /INVALID_JOURNAL/);
  }
  assert.throws(() => validateJournalValues(Object.fromEntries(Array.from({ length: 65 }, (_, n) => [`k${n}`, 1]))), /INVALID_JOURNAL/);
  assert.deepEqual(validateJournalRead({ day: '2026-12-02', template_id: 'weekly-default' }), { day: '2026-12-02', template_id: 'weekly-default' });
  assert.deepEqual(validateJournalListRequest({ cadence: 'weekly', template_id: 'gym-log', q: 'x' }), { cadence: 'weekly', template_id: 'gym-log', q: 'x' });
  assert.throws(() => validateJournalListRequest({ cadence: 'yearly' }), /INVALID_JOURNAL/);
});

test('journal template validators mirror the tracker bounds', () => {
  assert.deepEqual(validateJournalTemplate(template), template);
  assert.deepEqual(validateJournalTemplates({ templates: [template] }), { templates: [template] });
  const { updated_at_ms, ...write } = template;
  assert.deepEqual(validateJournalTemplate({ id: 'a', name: 'A', cadence: 'daily', fields: [{ id: 'x', label: 'X', type: 'text' }] }, true).id, 'a');
  assert.throws(() => validateJournalTemplate(write), /INVALID_JOURNAL/); // a reply always has every key
  const withField = extra => ({ ...write, fields: [{ id: 'x', label: 'X', type: 'text', ...extra }] });
  for (const bad of [withField({ type: 'colour' }), withField({ id: 'X' }), withField({ label: ' ' }), withField({ type: 'select' }),
    withField({ type: 'select', options: ['a', 'A'] }), withField({ type: 'rating', min: 0, max: 11 }), withField({ type: 'slider', min: 5, max: 5 }),
    withField({ type: 'number', min: 3, max: 1 }), withField({ id: 'mood', type: 'slider' }), withField({ id: 'notes', type: 'number' }),
    withField({ extra: 1 }), { ...write, fields: [] }, { ...write, cadence: 'yearly' }, { ...write, name: '' },
    { ...write, fields: Array.from({ length: 33 }, (_, n) => ({ id: `f${n}`, label: 'F', type: 'text' })) },
    { ...write, fields: [{ id: 'a', label: 'A', type: 'text' }, { id: 'a', label: 'B', type: 'text' }] }]) {
    assert.throws(() => validateJournalTemplate(bad, true), /INVALID_JOURNAL/);
  }
  assert.throws(() => validateJournalTemplates({ templates: [] }), /INVALID_JOURNAL/);
  assert.throws(() => validateJournalTemplates({ templates: Array(51).fill(template) }), /INVALID_JOURNAL/);
  assert.deepEqual(validateJournalTemplateDelete({ id: 'gym-log' }), { id: 'gym-log' });
  assert.throws(() => validateJournalTemplateDelete({ id: '../x' }), /INVALID_JOURNAL/);
  assert.equal(CHANNELS.journalTemplateSave[0], 'tw:journal:template-save');
  assert.equal(CHANNELS.journalRead[0], 'tw:journal:read');
});

const storage = {
  data_dir: '/d', database_path: '/d/context.sqlite3', screenshots_dir: '/d/screens', database_bytes: 4096,
  screenshots_bytes: 150, screenshots_count: 2, screenshots_truncated: false, retention_days: 3650,
  max_screenshot_bytes: 5 * 1024 ** 3, observations_count: 2, journal_entries_count: 1,
};

test('journal delete and storage validators mirror the tracker replies', () => {
  assert.equal(CHANNELS.journalDelete[0], 'tw:journal:delete');
  assert.equal(CHANNELS.storageInfo[0], 'tw:storage:info');
  assert.equal(CHANNELS.storageInfo[1](), null);
  assert.deepEqual(validateJournalDelete({ day: '2026-12-02' }), { day: '2026-12-02' });
  assert.deepEqual(validateJournalDelete({ day: '2026-12-02', template_id: 'gym-log' }), { day: '2026-12-02', template_id: 'gym-log' });
  for (const bad of [null, {}, { day: '2026-13-01' }, { day: '2026-12-02', template_id: '../x' }, { day: '2026-12-02', extra: 1 }])
    assert.throws(() => validateJournalDelete(bad), /INVALID_JOURNAL/);
  const result = { deleted: true, day: '2026-12-02', template_id: 'daily-default' };
  assert.deepEqual(validateJournalDeleteResult(result), result);
  for (const bad of [{ ...result, deleted: 1 }, { ...result, day: 'x' }, { deleted: false, day: '2026-12-02' }])
    assert.throws(() => validateJournalDeleteResult(bad), /INVALID_JOURNAL/);
  assert.deepEqual(validateStorageInfo(storage), storage);
  for (const bad of [{ ...storage, database_bytes: -1 }, { ...storage, observations_count: 1.5 }, { ...storage, data_dir: 7 },
    { ...storage, screenshots_truncated: 'no' }, { ...storage, extra: 1 }, (({ retention_days, ...rest }) => rest)(storage)])
    assert.throws(() => validateStorageInfo(bad), /INVALID_STORAGE/);
});

test('tracker client deletes journal entries and reads storage on their routes', async t => {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push([req.method, req.url]);
    res.setHeader('content-type', 'application/json');
    const query = new URL(req.url, 'http://x').searchParams;
    res.end(JSON.stringify(req.url === '/api/storage' ? storage
      : { deleted: true, day: query.get('day'), template_id: query.get('template_id') ?? 'daily-default' }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const client = new TrackerClient({ baseUrl: `http://127.0.0.1:${server.address().port}` });
  assert.deepEqual(await client.journalDelete({ day: '2026-12-02' }), { deleted: true, day: '2026-12-02', template_id: 'daily-default' });
  assert.equal((await client.journalDelete({ day: '2026-12-02', template_id: 'weekly-default' })).template_id, 'weekly-default');
  await assert.rejects(client.journalDelete({ day: 'nope' }), /INVALID_JOURNAL/);
  assert.deepEqual(await client.storageInfo(), storage);
  assert.deepEqual(seen, [
    ['DELETE', '/api/journal?day=2026-12-02'], ['DELETE', '/api/journal?day=2026-12-02&template_id=weekly-default'], ['GET', '/api/storage'],
  ]);
});

test('tracker client maps every journal and category operation to their frozen routes', async t => {
  const seen = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      seen.push([req.method, req.url, Buffer.concat(chunks).toString()]);
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(req.url.startsWith('/api/categories') ? { categories: [category] } : req.url.startsWith('/api/journal/list') ? { entries: [entry] }
        : req.url.startsWith('/api/journal/templates') ? { templates: [template] } : entry));
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const client = new TrackerClient({ baseUrl: `http://127.0.0.1:${server.address().port}` });
  await client.categoriesList(); await client.categoriesSave({ categories: [category] });
  await client.journalRead({ day: write.day }); await client.journalSave(write); await client.journalList({ limit: 5, q: 'deep work' });
  await client.journalRead({ day: write.day, template_id: 'weekly-default' });
  await client.journalList({ cadence: 'weekly', template_id: 'weekly-default' });
  assert.deepEqual(await client.journalTemplatesList(), { templates: [template] });
  await client.journalTemplateSave(template); await client.journalTemplateDelete({ id: 'gym-log' });
  await assert.rejects(client.journalTemplateDelete({ id: '../x' }), /INVALID_JOURNAL/);
  assert.deepEqual(seen.map(([method, url]) => [method, url]), [
    ['GET', '/api/categories'], ['PUT', '/api/categories'], ['GET', '/api/journal?day=2026-12-02'],
    ['PUT', '/api/journal'], ['GET', '/api/journal/list?limit=5&q=deep+work'],
    ['GET', '/api/journal?day=2026-12-02&template_id=weekly-default'], ['GET', '/api/journal/list?cadence=weekly&template_id=weekly-default'],
    ['GET', '/api/journal/templates'], ['PUT', '/api/journal/templates'], ['DELETE', '/api/journal/templates?id=gym-log'],
  ]);
  assert.deepEqual(JSON.parse(seen[8][2]), template);
  assert.deepEqual(JSON.parse(seen[3][2]), write);
});
