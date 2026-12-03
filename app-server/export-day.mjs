function localDate(milliseconds) {
  const value = new Date(milliseconds);
  return [value.getFullYear(), String(value.getMonth() + 1).padStart(2, '0'),
    String(value.getDate()).padStart(2, '0')].join('-');
}

export async function readMarkdownDay({ from, to } = {}, { rendererReadback } = {}) {
  if (!Number.isSafeInteger(from) || from < 0 || !Number.isSafeInteger(to) || to <= from ||
      !rendererReadback || typeof rendererReadback.day !== 'function') {
    throw new TypeError('invalid Markdown export request');
  }
  return { source: 'tracker',
    day: await rendererReadback.day({ date: localDate(from), fromMs: from, toMs: to }) };
}
