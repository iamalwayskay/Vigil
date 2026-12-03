import crypto from 'node:crypto';
import fs from 'node:fs';

const HASH_RE = /^[0-9a-f]{64}$/;

export function validateHandoffCommand(command) {
  if (command?.cmd !== 'prepare-handoff' || !HASH_RE.test(command.manifestHash ?? '')) {
    throw new Error('invalid prepare-handoff command');
  }
  return command.manifestHash;
}

function inspectFile(file) {
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) {
      throw new Error(`unsafe handoff file: ${file}`);
    }
    const bytes = fs.readFileSync(file);
    const fd = fs.openSync(file, 'r');
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    return {
      path: file,
      bytes: bytes.length,
      sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
    };
  } catch (error) {
    if (error.code === 'ENOENT') return { path: file, missing: true };
    throw error;
  }
}

export async function prepareGuardHandoff({
  command,
  state,
  durableFiles,
  stopDispatcher,
  stopTimers,
  releaseEnforcement,
  persist,
  writeReceipt,
}) {
  const manifestHash = validateHandoffCommand(command);
  stopDispatcher();
  stopTimers();
  await releaseEnforcement();

  const nextState = state?.frozen?.length ? { ...state, frozen: [] } : state;
  persist(nextState);
  const files = durableFiles.map(inspectFile);
  const receipt = {
    schemaVersion: 1,
    manifestHash,
    activeSession: nextState?.active ? {
      profileId: nextState.profileId,
      startedAt: nextState.startedAt,
      endsAt: nextState.endsAt,
    } : null,
    files,
  };
  writeReceipt(receipt);
  return { receipt, state: nextState };
}
