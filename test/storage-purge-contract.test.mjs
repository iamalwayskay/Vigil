import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHANNELS, validateStoragePolicy, validateStoragePurgeRequest, validateStoragePurgeResult } from '../shared/app-channels.mjs';

test('storage policy and purge contracts validate limits and dates', () => {
  assert.equal(CHANNELS.storageSavePolicy[0], 'tw:storage:save-policy');
  assert.equal(CHANNELS.storagePurgeScreenshots[0], 'tw:storage:purge-screenshots');
  assert.deepEqual(validateStoragePolicy({ retention_days: 0, max_screenshot_bytes: 0 }), { retention_days: 0, max_screenshot_bytes: 0 });
  for (const value of [{ retention_days: -1, max_screenshot_bytes: 0 }, { retention_days: 36501, max_screenshot_bytes: 0 }, { retention_days: 0, max_screenshot_bytes: 1024 ** 4 + 1 }]) assert.throws(() => validateStoragePolicy(value));
  for (const before_day of [null, '2024-02-29']) assert.equal(validateStoragePurgeRequest({ before_day }).before_day, before_day);
  for (const before_day of ['2023-02-29', '', 0]) assert.throws(() => validateStoragePurgeRequest({ before_day }));
  assert.equal(validateStoragePurgeResult({ deleted_files: 1, freed_bytes: 4, updated_observations: 2, before_day: null }).freed_bytes, 4);
  assert.throws(() => validateStoragePurgeResult({ deleted_files: -1, freed_bytes: 0, updated_observations: 0, before_day: null }));
});
