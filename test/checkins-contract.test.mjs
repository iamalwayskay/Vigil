import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHANNELS, validateCheckin, validateCheckinSave, validateCheckinsList, validateCheckinDelete, validateCheckinDeleteResult } from '../shared/app-channels.mjs';
const entry = { day: '2026-12-03', started_at_ms: 1, ended_at_ms: 2, interval_minutes: 15, kind: 'interval', note: 'Worked', productivity: 4 };
test('check-in channels and validation', () => {
  assert.equal(CHANNELS.checkinsList[0], 'tw:checkins:list');
  assert.equal(CHANNELS.checkinSave[0], 'tw:checkins:save');
  assert.equal(CHANNELS.checkinDelete[0], 'tw:checkins:delete');
  validateCheckinSave(entry); validateCheckinsList({ day: entry.day }, true);
  const saved = { ...entry, id: 1, created_at_ms: 1, updated_at_ms: 1 };
  validateCheckin(saved); validateCheckinsList({ checkins: [saved] }); validateCheckinSave({ checkin: saved }, true);
  validateCheckinDelete({ id: 1 }); validateCheckinDeleteResult({ id: 1, deleted: true });
  for (const patch of [{ day: '2026-02-30' }, { productivity: 0 }, { note: 'two\nlines' }, { interval_minutes: 1441 }, { kind: 'other' }])
    assert.throws(() => validateCheckinSave({ ...entry, ...patch }));
  assert.throws(() => validateCheckinsList({ from: '2026-12-05', to: '2026-12-01' }, true));
  assert.throws(() => validateCheckinDelete({ id: 0 }));
});
