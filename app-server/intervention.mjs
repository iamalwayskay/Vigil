// The "Back to work" intervention for the newest kill of the running session,
// read from the guard state file when the tray opens the page for it.
const INTERVENTION_FRESH_MS = 60_000;

export function interventionFromState(state, config, now) {
  if (!state?.active || !Array.isArray(state.kills)) return null;
  const kill = state.kills.filter(k => typeof k?.proc === 'string' && Number.isFinite(k.at))
    .reduce((newest, k) => (newest === null || k.at > newest.at ? k : newest), null);
  if (!kill || now - kill.at > INTERVENTION_FRESH_MS) return null;
  const profile = (config?.profiles ?? []).find(p => p.id === state.profileId);
  return {
    proc: kill.proc,
    profile: profile?.name ?? state.profileId ?? '',
    until: state.endsAt ?? null,
    mode: config?.friction?.mode ?? 'phrase',
    holdSeconds: config?.friction?.holdSeconds ?? 60,
  };
}
