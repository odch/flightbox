'use strict';

// Test helper (specs and test/rules only, never required by deployed
// code): an in-memory stand-in for the Admin SDK's Realtime Database with
// what the session store (sessions/adapters/rtdbSessionStore.js), the
// sign-in tokens used (centralSignIn/adapters/usedSignInTokens.js), the
// profiles and the rate limiters need: the ref of apiKeys/testing/
// memoryDb.js (child, once, set, remove, transaction) plus update (paths
// relative to the ref, null removes) and the ordered queries
// orderByChild(child) with equalTo / startAt / endAt and limitToFirst, in
// the database's order (missing, booleans, numbers, strings; then by key).
//
// failOn(prefix, method, error) makes every call of `method` ('once',
// 'set', 'update', 'remove', 'transaction', 'query') on a path under
// `prefix` reject with `error`: a database that cannot be written.
// paths() lists the paths of every ref and query used, in order.

const { createMemoryDb } = require('../apiKeys/testing/memoryDb');

const copy = value => (value === undefined || value === null ? null : JSON.parse(JSON.stringify(value)));
const normalized = path => String(path || '').split('/').filter(Boolean).join('/');

function rankOf(value) {
  if (value === undefined || value === null) {
    return [0, 0];
  }
  if (typeof value === 'boolean') {
    return [1, value ? 1 : 0];
  }
  if (typeof value === 'number') {
    return [2, value];
  }
  return [3, String(value)];
}

function compareRanks([a1, a2], [b1, b2]) {
  if (a1 !== b1) {
    return a1 - b1;
  }
  if (a2 < b2) {
    return -1;
  }
  return a2 > b2 ? 1 : 0;
}

function createMemoryRtdb(data = {}) {
  const inner = createMemoryDb(data);
  const failures = [];
  const used = [];

  const failureFor = (path, method) => failures.find(failure => (
    failure.method === method && (path === failure.prefix || path.startsWith(`${failure.prefix}/`) || failure.prefix === '')
  ));

  const guarded = (path, method, run) => async (...args) => {
    const failure = failureFor(path, method);
    if (failure) {
      throw failure.error;
    }
    return run(...args);
  };

  function query(path, child, { lower = null, upper = null, limit = Infinity } = {}) {
    const narrowed = changes => query(path, child, { lower, upper, limit, ...changes });
    return {
      equalTo: value => narrowed({ lower: rankOf(value), upper: rankOf(value) }),
      startAt: value => narrowed({ lower: rankOf(value) }),
      endAt: value => narrowed({ upper: rankOf(value) }),
      limitToFirst: count => narrowed({ limit: count }),
      once: guarded(path, 'query', async (event) => {
        if (event !== 'value') {
          throw new Error(`memoryRtdb: unsupported event ${event}`);
        }
        const node = inner.read(path);
        const entries = node !== null && typeof node === 'object' ? Object.entries(node) : [];
        const ranked = entries
          .map(([key, value]) => ({ key, value, rank: rankOf(value !== null && typeof value === 'object' ? value[child] : null) }))
          .filter(({ rank }) => (lower === null || compareRanks(rank, lower) >= 0) && (upper === null || compareRanks(rank, upper) <= 0))
          .sort((a, b) => compareRanks(a.rank, b.rank) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
          .slice(0, limit);
        return {
          exists: () => ranked.length > 0,
          val: () => (ranked.length > 0 ? Object.fromEntries(ranked.map(({ key, value }) => [key, copy(value)])) : null),
          forEach(callback) {
            for (const { key, value } of ranked) {
              if (callback({ key, val: () => copy(value), exists: () => true })) {
                return true;
              }
            }
            return false;
          },
        };
      }),
    };
  }

  function ref(rawPath = '') {
    const path = normalized(rawPath);
    used.push(path);
    const base = inner.ref(path);
    return {
      key: path.split('/').pop() || null,
      child: key => ref(`${path}/${key}`),
      once: guarded(path, 'once', base.once),
      set: guarded(path, 'set', base.set),
      remove: guarded(path, 'remove', base.remove),
      transaction: guarded(path, 'transaction', base.transaction),
      update: guarded(path, 'update', async (values) => {
        for (const [key, value] of Object.entries(values)) {
          await inner.ref(`${path}/${key}`).set(value);
        }
      }),
      orderByChild: child => query(path, child),
    };
  }

  return {
    ref,
    read: path => copy(inner.read(normalized(path))),
    failOn(prefix, method, error) {
      failures.push({ prefix: normalized(prefix), method, error });
    },
    heal() {
      failures.length = 0;
    },
    paths: () => [...used],
  };
}

module.exports = { createMemoryRtdb };
