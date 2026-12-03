import { open, rename, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';

export function validateSummaryPng(value) {
  const bad = () => {throw new Error('INVALID_REQUEST');};
  if (typeof value !== 'string' || value.length > 12000000 || !/^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(value)) bad();
  const bytes = Buffer.from(value.slice(22), 'base64');
  if (bytes.length < 24 || !bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) ||
      bytes.toString('ascii', 12, 16) !== 'IHDR' || bytes.readUInt32BE(16) !== 1200 || bytes.readUInt32BE(20) !== 2048) bad();
  return bytes;
}

// Only the native save dialog chooses a destination. Atomically replace after its overwrite confirmation.
export async function saveSummaryBytes(bytes, selection) {
  if (selection.canceled) return {saved: false};
  const temporary = join(dirname(selection.filePath), `.vigil-summary-${randomUUID()}`);
  const file = await open(temporary, 'wx', 0o600);
  try {
    await file.writeFile(bytes); await file.sync(); await file.close();
    await rename(temporary, selection.filePath);
    const directory = await open(dirname(selection.filePath), 'r');
    try {await directory.sync();} finally {await directory.close();}
    return {saved: true};
  } finally {await file.close(); await unlink(temporary).catch(error => {if (error.code !== 'ENOENT') throw error;});}
}
