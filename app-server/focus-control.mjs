const normalize = value => String(value ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

export function createFrictionChallenge({ token, phrase, mode, holdSeconds, issuedAt }) {
  if (typeof token !== 'string' || token.length === 0 || typeof phrase !== 'string' ||
      !['phrase', 'hold', 'none'].includes(mode) || !Number.isSafeInteger(holdSeconds) ||
      holdSeconds < 0 || holdSeconds > 600 || !Number.isSafeInteger(issuedAt) || issuedAt < 0) {
    throw new TypeError('invalid friction challenge');
  }
  return Object.freeze({ token, phrase, mode, holdSeconds, issuedAt });
}

export function frictionSatisfied(challenge, { frictionToken, typedPhrase } = {}, now = Date.now()) {
  if (!challenge || frictionToken !== challenge.token || !Number.isSafeInteger(now) || now < challenge.issuedAt) {
    return false;
  }
  if (challenge.mode === 'none') return true;
  if (challenge.mode === 'hold') return now - challenge.issuedAt >= challenge.holdSeconds * 1_000;
  return normalize(typedPhrase) === normalize(challenge.phrase);
}

export async function startFocusRequest({ profileId, durationSec } = {}, {
  readConfig, serviceStatus, writeControl,
} = {}) {
  if (typeof readConfig !== 'function' || typeof serviceStatus !== 'function' || typeof writeControl !== 'function') {
    throw new TypeError('invalid focus dependencies');
  }
  if (typeof profileId !== 'string' || profileId.length === 0 || profileId.length > 128 ||
      !Number.isSafeInteger(durationSec) ||
      durationSec < 60 || durationSec > 7 * 86_400) {
    return { ok: false, errors: ['bad payload'] };
  }
  if (!(readConfig()?.profiles ?? []).some(profile => profile.id === profileId)) {
    return { ok: false, errors: [`unknown profile: ${profileId}`] };
  }
  if (await serviceStatus() !== 'active') {
    return {
      ok: false,
      errors: ['Focus guard is inactive. Open Health and restart the guard before starting a session.'],
    };
  }
  writeControl({ cmd: 'start', profileId, durationSec });
  return { ok: true };
}
