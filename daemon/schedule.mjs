// Pure schedule-window resolver. Local-time math via Date (DST-safe: we build
// concrete Date objects for today/yesterday rather than adding fixed hours).

function hm(str) { const [h, m] = str.split(':').map(Number); return { h, m }; }

// A window instance for schedule s that contains `now`, or null.
// Handles midnight-crossing windows (start > end, e.g. 22:00-01:00).
function windowContaining(s, now) {
  const d = new Date(now);
  const { h: sh, m: sm } = hm(s.start);
  const { h: eh, m: em } = hm(s.end);
  const crossesMidnight = sh * 60 + sm >= eh * 60 + em;
  // candidate start days: today and (for midnight-crossers) yesterday
  for (const dayOffset of crossesMidnight ? [0, -1] : [0]) {
    const start = new Date(d);
    start.setDate(start.getDate() + dayOffset);
    start.setHours(sh, sm, 0, 0);
    const end = new Date(start);
    if (crossesMidnight) end.setDate(end.getDate() + 1);
    end.setHours(eh, em, 0, 0);
    if (now >= start.getTime() && now < end.getTime() && s.days.includes(start.getDay())) {
      return { startMs: start.getTime(), endMs: end.getTime() };
    }
  }
  return null;
}

// Returns {scheduleId, profileId, startMs, endMs} for the first enabled schedule
// whose window contains now and hasn't fired for this window instance, else null.
// firedMap: {scheduleId: windowStartMs of the last fired instance}.
export function dueSchedule(now, schedules, firedMap = {}) {
  for (const s of schedules ?? []) {
    if (!s.enabled) continue;
    const w = windowContaining(s, now);
    if (!w) continue;
    if (firedMap[s.id] === w.startMs) continue; // already fired this instance
    return { scheduleId: s.id, profileId: s.profileId, startMs: w.startMs, endMs: w.endMs };
  }
  return null;
}
