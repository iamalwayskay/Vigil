import { matchesDomain, normalizeDomains } from './rules.mjs';
export function sanitizeTab(tab, settings = {}) {
  if (!tab || tab.incognito === true) return null;
  let url;
  try { url = new URL(tab.url); } catch { return null; }
  if (!['http:', 'https:'].includes(url.protocol)) return null;
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (normalizeDomains(settings.ignoredDomains).some((d) => matchesDomain(host, d))) return null;
  url.username = ''; url.password = ''; url.search = ''; url.hash = '';
  return { url: settings.privacyMode === 'domain_only' ? url.origin + '/' : url.href,
    // Domain-only also omits page titles, which can reveal search terms or documents.
    title: settings.privacyMode === 'domain_only' ? host : String(tab.title ?? '').slice(0, 1024),
    audible: tab.audible === true, incognito: false };
}
