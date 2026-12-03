import test from 'node:test';
import assert from 'node:assert/strict';
import { validateSummaryPng } from '../app-server/summary-save.mjs';

test('native summary save rejects arbitrary bytes, huge images and wrong dimensions before a dialog', () => {
  assert.throws(() => validateSummaryPng('file:///etc/passwd'), /INVALID_REQUEST/);
  assert.throws(() => validateSummaryPng('data:image/png;base64,' + 'a'.repeat(12000001)), /INVALID_REQUEST/);
  const bytes = Buffer.alloc(24); Buffer.from('89504e470d0a1a0a', 'hex').copy(bytes);
  bytes.write('IHDR', 12); bytes.writeUInt32BE(1200, 16); bytes.writeUInt32BE(2048, 20);
  assert.equal(validateSummaryPng('data:image/png;base64,' + bytes.toString('base64')).length, 24);
  bytes.writeUInt32BE(20000, 16);
  assert.throws(() => validateSummaryPng('data:image/png;base64,' + bytes.toString('base64')), /INVALID_REQUEST/);
});
