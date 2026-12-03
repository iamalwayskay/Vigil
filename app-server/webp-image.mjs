const reject = () => { throw new Error('INVALID_IMAGE'); };

const dimensions = (width, height) => {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
      width > 16_384 || height > 16_384 || width * height > 100_000_000) reject();
  return {width, height};
};

export function webpSize(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 20 || bytes.subarray(0, 4).toString() !== 'RIFF' ||
      bytes.subarray(8, 12).toString() !== 'WEBP' || bytes.readUInt32LE(4) !== bytes.length - 8) reject();

  for (let offset = 12; offset + 8 <= bytes.length;) {
    const kind = bytes.subarray(offset, offset + 4).toString();
    const length = bytes.readUInt32LE(offset + 4);
    const start = offset + 8;
    const end = start + length;
    if (end > bytes.length) reject();
    const data = bytes.subarray(start, end);
    if (kind === 'VP8 ' && data.length >= 10 && data[3] === 0x9d && data[4] === 0x01 && data[5] === 0x2a) {
      return dimensions(data.readUInt16LE(6) & 0x3fff, data.readUInt16LE(8) & 0x3fff);
    }
    if (kind === 'VP8L' && data.length >= 5 && data[0] === 0x2f) {
      return dimensions(1 + data[1] + ((data[2] & 0x3f) << 8),
        1 + (data[2] >> 6) + (data[3] << 2) + ((data[4] & 0x0f) << 10));
    }
    if (kind === 'VP8X' && data.length >= 10) {
      return dimensions(1 + data.readUIntLE(4, 3), 1 + data.readUIntLE(7, 3));
    }
    offset = end + (length & 1);
  }
  reject();
}
