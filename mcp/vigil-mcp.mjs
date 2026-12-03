#!/usr/bin/env node
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHANNELS, channelPath } from '../shared/app-channels.mjs';

const dateSchema = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' };
const tool = (name, description, properties = {}, required = []) => ({ name, description,
  inputSchema: { type: 'object', properties, required, additionalProperties: false } });
export const TOOLS = [
  tool('vigil_status', 'Tracker, capture and storage status, and AI provider mode.'),
  tool('vigil_day_summary', 'Observed activity for a civil day; titles are optional.', { day: dateSchema, include_titles: { type: 'boolean' } }),
  tool('vigil_period_summary', 'Observed activity for a period.', { period: { type: 'string', enum: ['week', 'month', 'year', 'all'] }, anchor: dateSchema }, ['period']),
  tool('vigil_categories_and_rules', 'Configured categories and classification rules.'),
  tool('vigil_checkins', 'Self-logged productivity check-ins.', { day: dateSchema, from: dateSchema, to: dateSchema, limit: { type: 'integer' } }),
  tool('vigil_journal_and_habits', 'Journal templates and recent metrics, with free text redacted by default.', { day: dateSchema, days: { type: 'integer' } }),
];
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
function validDate(s) { if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false; const d = new Date(`${s}T00:00:00Z`); return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === s; }
function date(s) { if (!validDate(s)) throw new Error('Invalid date'); return s; }
const clamp = (n, max, fallback) => { if (n === undefined) return fallback; if (!Number.isSafeInteger(n)) throw new Error('Invalid limit'); return Math.max(1, Math.min(max, n)); };
function validateArgs(spec, args) {
  if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).some(k => !Object.hasOwn(spec.inputSchema.properties, k))) throw new Error('Invalid arguments');
  for (const k of spec.inputSchema.required) if (!Object.hasOwn(args, k)) throw new Error('Missing required argument');
  for (const [k, v] of Object.entries(args)) {
    const s = spec.inputSchema.properties[k];
    if (s.type === 'boolean' && typeof v !== 'boolean' || s.type === 'integer' && !Number.isSafeInteger(v) || s.type === 'string' && (typeof v !== 'string' || s.enum && !s.enum.includes(v))) throw new Error('Invalid arguments');
    if (s.pattern) date(v);
  }
}
function safeUrl(value) {
  const url = new URL(value);
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', 'vigil.localhost'].includes(url.hostname) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error('Invalid dashboard URL');
  return url;
}
export function createDashboardClient({ env = process.env } = {}) {
  const base = safeUrl(env.VIGIL_APP_URL ?? 'http://127.0.0.1:5610');
  const port = base.port || '80';
  const tokenPath = env.VIGIL_TOKEN_PATH || path.join(path.isAbsolute(env.XDG_CONFIG_HOME ?? '') ? env.XDG_CONFIG_HOME : path.join(os.homedir(), '.config'), 'vigil', 'app-token');
  return async (name, arg = null) => {
    const channel = CHANNELS[name];
    if (!channel) throw new Error('Unknown channel');
    let token; try { token = (await fs.readFile(tokenPath, 'utf8')).trim(); } catch { throw new Error('Cannot read Vigil token'); }
    if (!token || /[\r\n]/.test(token)) throw new Error('Invalid Vigil token');
    const body = JSON.stringify(arg);
    return new Promise((resolve, reject) => {
      const req = http.request({ hostname: '127.0.0.1', port, method: 'POST', path: channelPath(channel[0]),
        headers: { host: `vigil.localhost:${port}`, origin: `http://vigil.localhost:${port}`, 'x-vigil-token': token, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } }, res => {
        let size = 0; const chunks = [];
        res.on('data', chunk => { size += chunk.length; if (size > 8 * 1024 * 1024) req.destroy(); else chunks.push(chunk); });
        res.on('error', () => reject(new Error('Dashboard request failed')));
        res.on('end', () => { try { const payload = JSON.parse(Buffer.concat(chunks).toString()); if (res.statusCode !== 200 || payload.ok !== true) throw new Error(); resolve({ value: payload.value, token }); } catch { reject(new Error('Dashboard request failed')); } });
      });
      req.setTimeout(35000, () => req.destroy()); req.on('error', () => reject(new Error('Dashboard request failed'))); req.end(body);
    });
  };
}
function scrub(value, token) {
  if (typeof value === 'string') return token ? value.split(token).join('[redacted]') : value;
  if (Array.isArray(value)) return value.slice(0, 1000).map(v => scrub(v, token));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).filter(([k]) => !/(token|secret|password|api.?key)/i.test(k)).map(([k, v]) => [token ? k.split(token).join('[redacted]') : k, scrub(v, token)]));
  return value;
}
export function createMcpHandler({ env = process.env, call = createDashboardClient({ env }) } = {}) {
  async function run(name, args) {
    const spec = TOOLS.find(t => t.name === name); if (!spec) throw new Error('Unknown tool'); validateArgs(spec, args);
    const get = async (method, input) => { const {value, token} = await call(method, input); return scrub(value, token); };
    switch (name) {
      case 'vigil_status': { const [tracker, capture, storage, config] = await Promise.all(['trackerStatus', 'captureStatus', 'storageInfo', 'modelsConfig'].map(k => get(k))); return { tracker, capture, storage, ai: { mode: config?.mode, provider: config?.api_provider } }; }
      case 'vigil_day_summary': {
        const day = args.day ?? today(); const [y,m,d] = date(day).split('-').map(Number); const start = new Date(0); start.setFullYear(y,m-1,d); start.setHours(0,0,0,0); const end = new Date(start); end.setDate(end.getDate()+1); const fromMs = start.getTime(); const toMs = end.getTime();
        const data = await get('readDay', { date: day, fromMs, toMs }); const apps = new Map(), domains = new Map();
        for (const c of data.cards ?? []) for (const w of c.windows ?? []) { const ms = Number(c.activeMs) || 0; if (w.app) apps.set(w.app, (apps.get(w.app) ?? 0) + ms); if (w.domain) domains.set(w.domain, (domains.get(w.domain) ?? 0) + ms); }
        const top = map => [...map].sort((a,b) => b[1]-a[1]).slice(0,20).map(([name, activeMs]) => ({name, activeMs}));
        return { day, totals: data.totals, coverage: data.coverage, categories: data.categories, targets: data.targets, topApps: top(apps), topDomains: top(domains), cards: (data.cards ?? []).slice(0,40).map(c => ({ startedAt: c.startedAt, endedAt: c.endedAt, activeMs: c.activeMs, app: c.applicationId, category: c.category, domains: (c.windows ?? []).map(w => w.domain).filter(Boolean).slice(0,10), ...(args.include_titles ? { titles: (c.windows ?? []).map(w => String(w.title ?? '').slice(0,512)).slice(0,10) } : {}) })), cardsTruncated: (data.cards ?? []).length > 40 };
      }
      case 'vigil_period_summary': return get('readPeriod', { period: args.period, date: args.anchor ?? today() });
      case 'vigil_categories_and_rules': { const [categories, rules] = await Promise.all([get('categoriesList'), get('rulesList')]); return { categories, rules }; }
      case 'vigil_checkins': { const limit = clamp(args.limit,100,100); if (args.day && (args.from || args.to) || Boolean(args.from) !== Boolean(args.to) || args.from && args.from > args.to) throw new Error('Invalid date range'); return get('checkinsList', args.from ? {from: args.from, to: args.to, limit} : {day: args.day ?? today(), limit}); }
      case 'vigil_journal_and_habits': {
        const end = date(args.day ?? today()); const days = clamp(args.days,90,1); const d = new Date(`${end}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - days + 1); const start = d.toISOString().slice(0,10);
        const [templates, result] = await Promise.all([get('journalTemplatesList'), get('journalList', { limit: 400 })]);
        const allow = env.VIGIL_MCP_ALLOW_JOURNAL_TEXT === '1'; const types = new Map((templates.templates ?? []).map(t => [t.id, new Map((t.fields ?? []).map(f => [f.id, f.type]))]));
        const entries = (result.entries ?? []).filter(e => e.day >= start && e.day <= end).map(e => { if (allow) return e; const values = Object.fromEntries(Object.entries(e.values ?? {}).filter(([k]) => ['number','rating','slider','boolean','select','multiselect'].includes(types.get(e.template_id)?.get(k)))); const {wins, friction, tomorrow, notes, ...rest} = e; return {...rest, values}; });
        return { from: start, to: end, templates: templates.templates, entries, textRedacted: !allow, listLimitReached: (result.entries ?? []).length === 400 };
      }
    }
  }
  return async request => {
    if (!request || request.jsonrpc !== '2.0' || typeof request.method !== 'string' || Array.isArray(request)) return { jsonrpc: '2.0', id: request?.id ?? null, error: { code: -32600, message: 'Invalid Request' } };
    if (!Object.hasOwn(request, 'id')) return null;
    const response = result => ({jsonrpc:'2.0', id: request.id, result});
    if (request.method === 'initialize') return response({protocolVersion: ['2025-06-18','2025-03-26','2024-11-05'].includes(request.params?.protocolVersion) ? request.params.protocolVersion : '2024-11-05', capabilities:{tools:{}}, serverInfo:{name:'vigil',version:'1.0.0'}});
    if (request.method === 'ping') return response({});
    if (request.method === 'tools/list') return response({tools: TOOLS});
    if (request.method === 'tools/call') { try { const value = await run(request.params?.name, request.params?.arguments ?? {}); return response({content:[{type:'text',text:JSON.stringify(value)}]}); } catch { return response({content:[{type:'text',text:'Unable to complete request; check arguments and dashboard availability.'}],isError:true}); } }
    return {jsonrpc:'2.0', id:request.id, error:{code:-32601,message:'Method not found'}};
  };
}
export async function serveStdio() {
  const handle = createMcpHandler(); let pending = ''; let discard = false;
  const parseError = () => ({jsonrpc:'2.0',id:null,error:{code:-32700,message:'Parse error'}});
  process.stdout.on('error', err => { if (err?.code === 'EPIPE') process.exit(0); });
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) {
    const lines = chunk.split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (!discard) {
        pending += lines[i];
        if (Buffer.byteLength(pending) > 1024*1024) { pending = ''; discard = true; }
      }
      if (i === lines.length - 1) continue;
      let result;
      if (discard) result = parseError();
      else { try { result = await handle(JSON.parse(pending)); } catch { result = parseError(); } }
      pending = ''; discard = false;
      if (result) process.stdout.write(`${JSON.stringify(result)}\n`);
    }
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) void serveStdio();
