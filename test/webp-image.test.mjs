import assert from 'node:assert/strict';
import test from 'node:test';

import {webpSize} from '../app-server/webp-image.mjs';

const vp8 = (width, height) => {
  const payload = Buffer.alloc(10);
  payload.set([0, 0, 0, 0x9d, 0x01, 0x2a]);
  payload.writeUInt16LE(width, 6);
  payload.writeUInt16LE(height, 8);
  const chunk = Buffer.concat([Buffer.from('VP8 '), Buffer.from([10, 0, 0, 0]), payload]);
  const bytes = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), chunk]);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  return bytes;
};

test('validates a real lossy WebP header and returns its dimensions', () => {
  assert.deepEqual(webpSize(vp8(1280, 360)), {width: 1280, height: 360});
});

test('rejects malformed and oversized WebP dimensions', () => {
  assert.throws(() => webpSize(Buffer.from('not a WebP')), /INVALID_IMAGE/);
  assert.throws(() => webpSize(vp8(16_383, 16_383)), /INVALID_IMAGE/);
});
