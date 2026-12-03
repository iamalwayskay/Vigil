// Pure policy builder — the one shape the browser extension enforces.
// Consumed by the native-messaging bridge (extension/host/tw-bridge.mjs) and
// unit-tested directly. Site rules only; app enforcement stays in the daemon.
//
// Site semantics per profile.mode:
//   'block' (default): sites list = blocklist. hosts file enforces system-wide;
//                      the extension double-enforces + sweeps open tabs.
//   'allow':           sites list = allowlist. hosts CANNOT express "everything
//                      except X", so the extension is the ONLY site enforcer.
//
// sitePasses (state) are session-scoped grants: in block mode they punch a hole
// through the blocklist; in allow mode they extend the allowlist.

export function buildPolicy(state, config, now = Date.now()) {
  if (!state?.active) return { active: false };
  const profile = (config?.profiles ?? []).find((p) => p.id === state.profileId);
  if (!profile) return { active: false };
  const mode = profile.mode === 'allow' ? 'allow' : 'block';
  // session snapshot ∪ live profile (same union rule as app enforcement)
  const sites = [...new Set([...(state.sessionSites ?? []), ...(profile.sites ?? [])])];
  const passes = Object.entries(state.sitePasses ?? {})
    .filter(([, v]) => now < v.until)
    .map(([domain]) => domain);
  return {
    active: true,
    mode,
    sites: mode === 'block' ? sites.filter((s) => !passes.includes(s)) : [...new Set([...sites, ...passes])],
    profileName: profile.name ?? state.profileId,
    endsAt: state.endsAt,
  };
}
