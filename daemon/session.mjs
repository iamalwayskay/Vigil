export function reduce(state, cmd, now) {
  switch (cmd.cmd) {
    case 'start':
      if (state.active) return state;
      return { active: true, profileId: cmd.profileId, startedAt: now,
               endsAt: now + cmd.durationSec * 1000, kills: [] };
    case 'stop': return { active: false };
    case 'tick': return state.active && now >= state.endsAt ? { active: false, expired: true } : state;
    default: return state;
  }
}
