export const browser = globalThis.browser ?? globalThis.chrome;

// Explicitly wrap only asynchronous methods; events and native ports remain native.
// Never retry an API call: a Promise/callback dual implementation must execute once.
export function createApi(raw = browser, promises = Boolean(globalThis.browser)) {
  return {
    raw,
    call(namespace, method, ...args) {
      const owner = namespace.split('.').reduce((obj, key) => obj?.[key], raw);
      if (!owner?.[method]) return Promise.reject(new Error(`Unavailable API: ${namespace}.${method}`));
      if (promises || (namespace === 'alarms' && method === 'create')) {
        try { return Promise.resolve(owner[method](...args)); } catch (error) { return Promise.reject(error); }
      }
      return new Promise((resolve, reject) => {
        try {
          const result = owner[method](...args, (value) => {
            const error = raw.runtime?.lastError;
            if (error) reject(new Error(error.message)); else resolve(value);
          });
          if (result?.then) result.then(resolve, reject);
        } catch (error) { reject(error); }
      });
    },
  };
}
