import fs from 'node:fs/promises';
import { PATHS } from './paths.mjs';
const TYPES = new Set(['block', 'pass', 'site-pass', 'session']);

export function parseHistoryLine(line) {
  if (!String(line).trim()) return { entry: null, error: null };
  let value;
  try { value = JSON.parse(line); }
  catch { return { entry: null, error: 'invalid-json' }; }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { entry: null, error: 'invalid-record' };
  }
  if (!value.type && Number.isFinite(value.startedAt) && Number.isFinite(value.endedAt)) {
    return { entry: { ...value, type: 'session', legacy: true }, error: null };
  }
  if (!TYPES.has(value.type)) return { entry: null, error: 'unknown-type' };
  return { entry: value, error: null };
}

export function parseHistoryText(text, limit = 100) {
  const entries = [];
  let invalid = 0;
  for (const line of String(text).split('\n')) {
    const result = parseHistoryLine(line);
    if (result.error) invalid += 1;
    else if (result.entry) entries.push(result.entry);
  }
  return { entries: entries.reverse().slice(0, limit), invalid };
}

export function historyEntryOverlapsRange(entry, fromMs, toMs) {
  if (!entry || !Number.isSafeInteger(fromMs) || !Number.isSafeInteger(toMs) || fromMs >= toMs) return false;
  if (entry.type === 'session') {
    return Number.isFinite(entry.startedAt) && Number.isFinite(entry.endedAt) &&
      entry.startedAt < toMs && entry.endedAt > fromMs;
  }
  return Number.isFinite(entry.at) && entry.at >= fromMs && entry.at < toMs;
}

const MAX_HISTORY_BYTES = 4_194_304;
const MAX_HISTORY_ROWS = 10_000;

function validRange(fromMs, toMs) {
  return Number.isSafeInteger(fromMs) && fromMs >= 0 && Number.isSafeInteger(toMs) &&
    toMs > fromMs;
}

function boundedInteger(value, maximum) {
  return Number.isSafeInteger(value) && value > 0 && value <= maximum;
}

export async function readHistoryRange(
  { fromMs, toMs, maxBytes = MAX_HISTORY_BYTES, maxRows = MAX_HISTORY_ROWS } = {},
  { historyPath = PATHS.history, open = fs.open } = {},
) {
  if (!validRange(fromMs, toMs) || !boundedInteger(maxBytes, MAX_HISTORY_BYTES) ||
      !boundedInteger(maxRows, MAX_HISTORY_ROWS) || typeof historyPath !== 'string') {
    throw new TypeError('invalid history range');
  }

  let handle;
  try {
    handle = await open(historyPath, 'r');
  } catch (error) {
    if (error?.code === 'ENOENT') {
      return { entries: [], invalid: 0, bytesRead: 0, truncated: { bytes: false, rows: false } };
    }
    throw error;
  }

  try {
    const { size } = await handle.stat();
    const bytesRead = Math.min(size, maxBytes);
    const offset = size - bytesRead;
    const buffer = Buffer.allocUnsafe(bytesRead);
    let filled = 0;
    while (filled < bytesRead) {
      const result = await handle.read(buffer, filled, bytesRead - filled, offset + filled);
      if (result.bytesRead === 0) break;
      filled += result.bytesRead;
    }

    let text = buffer.subarray(0, filled).toString('utf8');
    if (offset > 0) {
      const firstNewline = text.indexOf('\n');
      text = firstNewline < 0 ? '' : text.slice(firstNewline + 1);
    }
    const lines = text.split('\n');
    if (lines.at(-1) === '') lines.pop();

    const entries = [];
    let invalid = 0;
    let rowTruncated = false;
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      const result = parseHistoryLine(lines[index]);
      if (result.error) invalid += 1;
      else if (result.entry && historyEntryOverlapsRange(result.entry, fromMs, toMs)) {
        entries.push(result.entry);
        if (entries.length === maxRows && index > 0) {
          rowTruncated = true;
          break;
        }
      }
    }

    return {
      entries,
      invalid,
      bytesRead: filled,
      truncated: { bytes: offset > 0, rows: rowTruncated },
    };
  } finally {
    await handle.close();
  }
}
