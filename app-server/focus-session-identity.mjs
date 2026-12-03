const identities = new WeakMap();

export function rememberFocusSessionIdentity(session, identity) {
  identities.set(session, identity);
  return session;
}

export function readFocusSessionIdentity(session) {
  return identities.get(session) ?? null;
}
