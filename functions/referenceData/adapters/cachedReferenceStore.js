'use strict';

// The registers change once a week and are a few hundred KB each: an
// instance of the API keeps what it read for a few minutes instead of
// reading it again for every page that opens a dropdown.
const DEFAULT_TTL_MS = 5 * 60 * 1000;

/**
 * Wraps a store (load(register)) so a register is read at most once per
 * `ttlMs`; calls while it is being read share that read. A failed read is
 * not kept.
 */
function createCachedReferenceStore(store, { ttlMs = DEFAULT_TTL_MS, now = Date.now } = {}) {
  const entries = new Map();
  return {
    load(register) {
      const cached = entries.get(register);
      if (cached && cached.expiresAt > now()) {
        return cached.value;
      }
      const value = store.load(register);
      entries.set(register, { value, expiresAt: now() + ttlMs });
      value.catch(() => {
        if (entries.get(register)?.value === value) {
          entries.delete(register);
        }
      });
      return value;
    },
  };
}

module.exports = { createCachedReferenceStore, DEFAULT_TTL_MS };
