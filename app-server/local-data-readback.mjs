const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HASH = /^[0-9a-f]{64}$/;
const U64 = /^(?:0|[1-9]\d{0,19})$/;
const MAX_U64 = 18446744073709551615n;
const EXPORT_ERRORS = new Set(['interrupted', 'SERVICE_UNAVAILABLE', 'MEDIA_UNAVAILABLE', 'LIMIT_EXCEEDED']);

export class LocalDataReadbackError extends Error {
  constructor(code = 'INVALID_RESPONSE') { super(code); this.name = 'LocalDataReadbackError'; this.code = code; }
}
const reject = (code = 'INVALID_RESPONSE') => { throw new LocalDataReadbackError(code); };
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const exact = (value, keys) => object(value) && Object.keys(value).sort().join('\0') === [...keys].sort().join('\0');
const integer = value => Number.isSafeInteger(value) && value >= 0;
const uuid = value => typeof value === 'string' && value === value.toLowerCase() && UUID.test(value) &&
  value !== '00000000-0000-0000-0000-000000000000';
const nullable = (value, validator) => value === null || validator(value);

export function normalizeLocalDataStatus(value) {
  if (!exact(value, ['evidence', 'derived', 'pendingActions', 'dataControlRevision']) ||
      !integer(value.evidence) || !integer(value.derived) || !integer(value.pendingActions) ||
      !integer(value.dataControlRevision)) reject();
  return value;
}
function lifecycle(value) {
  if (!['queued', 'running', 'completed', 'failed'].includes(value.status) || !integer(value.createdAt) ||
      !nullable(value.startedAt, integer) || !nullable(value.completedAt, integer)) return false;
  if (value.status === 'queued') return value.startedAt === null && value.completedAt === null;
  if (value.startedAt === null || value.startedAt < value.createdAt) return false;
  if (value.status === 'running') return value.completedAt === null;
  return value.completedAt !== null && value.completedAt >= value.startedAt;
}
export function normalizeExportStatus(value) {
  if (!exact(value, ['id', 'status', 'available', 'sizeBytes', 'error', 'createdAt', 'startedAt', 'completedAt']) ||
      !uuid(value.id) || typeof value.available !== 'boolean' || !nullable(value.sizeBytes,
        size => typeof size === 'string' && U64.test(size) && BigInt(size) <= MAX_U64) ||
      !nullable(value.error, error => EXPORT_ERRORS.has(error)) || !lifecycle(value) ||
      (value.available && value.status !== 'completed') ||
      (value.status === 'completed' ? value.sizeBytes === null || value.error !== null
        : value.sizeBytes !== null || value.status === 'failed' !== (value.error !== null))) reject();
  return value;
}
export function normalizeJobStatus(value) {
  if (!exact(value, ['id', 'status', 'processed', 'total', 'error', 'createdAt', 'startedAt', 'completedAt']) ||
      !uuid(value.id) || !integer(value.processed) || !integer(value.total) || value.total > 1000 || value.processed > value.total ||
      !nullable(value.error, error => error === 'reprocess_failed') || !lifecycle(value) ||
      (value.status === 'failed') !== (value.error !== null) ||
      (value.status === 'completed' && value.processed !== value.total)) reject();
  return value;
}
const counts = value => exact(value, ['reviewCorrections', 'journalLinks']) &&
  integer(value.reviewCorrections) && integer(value.journalLinks);
export function normalizeDerivedPreview(value) {
  if (!exact(value, ['id', 'revision', 'previewHash', 'counts', 'createdAt', 'expiresAt']) ||
      !uuid(value.id) || !integer(value.revision) || typeof value.previewHash !== 'string' ||
      !HASH.test(value.previewHash) || !counts(value.counts) || !integer(value.createdAt) ||
      !integer(value.expiresAt) || value.expiresAt - value.createdAt < 1_000 || value.expiresAt - value.createdAt > 300_000) reject();
  return value;
}
export function normalizeDerivedReport(value) {
  if (!exact(value, ['previewId', 'revision', 'deleted', 'committedAt']) || !uuid(value.previewId) ||
      !integer(value.revision) || !counts(value.deleted) || !integer(value.committedAt)) reject();
  return value;
}
function validScope(scope, cap = 1000) {
  if (!object(scope) || typeof scope.type !== 'string') return false;
  if (scope.type === 'evidence_ids') return exact(scope, ['type', 'ids']) && Array.isArray(scope.ids) &&
    scope.ids.length > 0 && scope.ids.length <= cap && scope.ids.every(uuid) && new Set(scope.ids).size === scope.ids.length;
  return scope.type === 'range' && exact(scope, ['type', 'from', 'to']) && integer(scope.from) &&
    integer(scope.to) && scope.to > scope.from;
}

export function createLocalDataReadback({ readClient, mutationClient, createId, now = Date.now } = {}) {
  if (!readClient || !mutationClient || typeof createId !== 'function' || typeof now !== 'function' ||
      !['dataStatus', 'exportStatus', 'jobStatus'].every(method => typeof readClient[method] === 'function') ||
      !['createExport', 'previewDerivedDelete', 'commitDerivedDelete', 'createReprocess']
        .every(method => typeof mutationClient[method] === 'function')) reject();
  const previews = new Map();
  const current = async () => normalizeLocalDataStatus(await readClient.dataStatus());
  const key = () => { const id = createId(); if (!uuid(id)) reject('INVALID_REQUEST'); return id; };
  return {
    status: current,
    async createExport(input) {
      if (!exact(input, ['scope', 'includeMedia']) || !validScope(input.scope) || typeof input.includeMedia !== 'boolean') reject('INVALID_REQUEST');
      const status = await current();
      return normalizeExportStatus(await mutationClient.createExport({ idempotencyKey: key(),
        expectedRevision: status.dataControlRevision, scope: input.scope, includeMedia: input.includeMedia }));
    },
    async exportStatus(id) { if (!uuid(id)) reject('INVALID_REQUEST'); return normalizeExportStatus(await readClient.exportStatus(id)); },
    async previewDerived(input) {
      if (!exact(input, ['scope', 'classes']) || !validScope(input.scope, 10_000) || !Array.isArray(input.classes) ||
          input.classes.length < 1 || input.classes.length > 2 || new Set(input.classes).size !== input.classes.length ||
          input.classes.some(value => !['review_corrections', 'journal_links'].includes(value))) reject('INVALID_REQUEST');
      const status = await current();
      const preview = normalizeDerivedPreview(await mutationClient.previewDerivedDelete({
        expectedRevision: status.dataControlRevision, scope: input.scope, classes: input.classes }));
      if (preview.revision !== status.dataControlRevision) reject();
      previews.set(preview.id, preview);
      return preview;
    },
    async commitDerived(input) {
      if (!exact(input, ['previewId', 'previewHash']) || !uuid(input.previewId) ||
          typeof input.previewHash !== 'string' || !HASH.test(input.previewHash)) reject('INVALID_REQUEST');
      const preview = previews.get(input.previewId);
      if (!preview || preview.previewHash !== input.previewHash || now() >= preview.expiresAt) reject('REVISION_CONFLICT');
      const status = await current();
      if (status.dataControlRevision !== preview.revision) reject('REVISION_CONFLICT');
      const report = normalizeDerivedReport(await mutationClient.commitDerivedDelete(input));
      if (report.previewId !== preview.id || report.revision !== preview.revision + 1 ||
          report.deleted.reviewCorrections !== preview.counts.reviewCorrections ||
          report.deleted.journalLinks !== preview.counts.journalLinks) reject();
      previews.delete(preview.id);
      const finalStatus = await current();
      if (finalStatus.dataControlRevision < report.revision) reject();
      return { report, status: finalStatus };
    },
    async createReprocess(input) {
      if (!exact(input, ['scope']) || !validScope(input.scope)) reject('INVALID_REQUEST');
      const status = await current();
      return normalizeJobStatus(await mutationClient.createReprocess({ idempotencyKey: key(),
        expectedRevision: status.dataControlRevision, scope: input.scope, processors: ['search_index'] }));
    },
    async jobStatus(id) { if (!uuid(id)) reject('INVALID_REQUEST'); return normalizeJobStatus(await readClient.jobStatus(id)); },
  };
}
