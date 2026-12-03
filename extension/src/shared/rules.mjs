export const ALWAYS_ALLOWED_DOMAINS = ['localhost', '127.0.0.1', '0.0.0.0', 'vigil.localhost', '[::1]'];
export const matchesDomain = (host, domain) => host === domain || host.endsWith(`.${domain}`);
export function normalizeDomains(values) {
  if (!Array.isArray(values)) return [];
  return [...new Set(values.filter((s) => typeof s === 'string').map((s) => s.trim().toLowerCase().replace(/\.$/, ''))
    .filter((s) => s.length <= 253 && /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(s)))].slice(0, 1000);
}
export function normalizePolicy(policy) {
  if (typeof policy?.active !== 'boolean') throw new Error('Invalid policy');
  if (!policy.active) return { active: false };
  if (!Array.isArray(policy.sites) || !['block', 'allow'].includes(policy.mode)) throw new Error('Invalid policy');
  return { active: true, mode: policy.mode, sites: normalizeDomains(policy.sites),
    profileName: typeof policy.profileName === 'string' ? policy.profileName.slice(0, 200) : '',
    endsAt: Number.isFinite(policy.endsAt) ? policy.endsAt : null };
}
const COMMON = ['main_frame', 'sub_frame', 'stylesheet', 'script', 'image', 'font', 'object', 'xmlhttprequest', 'ping', 'media', 'websocket', 'other'];
export function resourceTypes(engine = 'chromium') {
  // Safari 16.4 lacks csp_report; Firefox's additional types are intentionally omitted.
  return engine === 'safari' ? [...COMMON] : [...COMMON, 'csp_report'];
}
export function buildRules(policy, engine = 'chromium') {
  if (!policy?.active || !Array.isArray(policy.sites)) return [];
  const sites = normalizeDomains(policy.sites);
  const types = resourceTypes(engine);
  const condition = { resourceTypes: types, excludedRequestDomains: ALWAYS_ALLOWED_DOMAINS };
  if (policy.mode === 'allow') return [
    { id: 1, priority: 1, action: { type: 'block' }, condition },
    { id: 2, priority: 2, action: { type: 'allow' }, condition: { requestDomains: [...new Set([...sites, ...ALWAYS_ALLOWED_DOMAINS])], resourceTypes: types } },
  ];
  if (!sites.length) return [];
  return [{ id: 1, priority: 1, action: { type: 'block' }, condition: { ...condition, requestDomains: sites } }];
}
export function violates(policy, url) {
  if (!policy?.active || !Array.isArray(policy.sites)) return false;
  let u;
  try { u = new URL(url); } catch { return false; }
  if (!['http:', 'https:'].includes(u.protocol)) return false;
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  if (ALWAYS_ALLOWED_DOMAINS.some((d) => matchesDomain(host, d))) return false;
  const hit = normalizeDomains(policy.sites).some((d) => matchesDomain(host, d));
  return policy.mode === 'allow' ? !hit : hit;
}
