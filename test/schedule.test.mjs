// test/schedule.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { dueSchedule } from '../daemon/schedule.mjs';

// Build a local-time timestamp for a given weekday/time this week.
function at(day, h, m) {
  const d = new Date();
  d.setDate(d.getDate() + ((day - d.getDay() + 7) % 7));
  d.setHours(h, m, 0, 0);
  return d.getTime();
}

const sched = (over = {}) => ({ id: 's1', profileId: 'deep-work', days: [1], start: '09:00', end: '13:00', enabled: true, ...over });

test('fires inside the window on a listed day', () => {
  const now = at(1, 10, 30); // Monday 10:30
  const due = dueSchedule(now, [sched()]);
  assert.equal(due?.scheduleId, 's1');
  assert.equal(due.endMs > now, true);
});

test('does not fire outside window, off-day, disabled, or already-fired instance', () => {
  assert.equal(dueSchedule(at(1, 14, 0), [sched()]), null);              // after end
  assert.equal(dueSchedule(at(2, 10, 0), [sched()]), null);              // Tuesday
  assert.equal(dueSchedule(at(1, 10, 0), [sched({ enabled: false })]), null);
  const now = at(1, 10, 0);
  const first = dueSchedule(now, [sched()]);
  assert.equal(dueSchedule(now, [sched()], { s1: first.startMs }), null); // same instance fired
});

test('midnight-crossing window matches on both sides of midnight', () => {
  const s = sched({ start: '22:00', end: '01:00', days: [5] }); // Friday night
  const friNight = at(5, 23, 0);
  const satMorning = at(6, 0, 30);
  assert.equal(dueSchedule(friNight, [s])?.scheduleId, 's1');
  const due = dueSchedule(satMorning, [s]);
  assert.equal(due?.scheduleId, 's1'); // still the Friday window (start day = Friday)
  assert.equal(dueSchedule(at(6, 2, 0), [s]), null); // past end
});
