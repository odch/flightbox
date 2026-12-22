'use strict';

// Test helper (specs and test/rules only, never required by deployed
// code): the contract of the session store port, one set of cases for
// every adapter. adapters/memorySessionStore.spec.js runs them on the
// in-memory store, test/rules/sessionStore.rules.js on the Realtime
// Database adapter (adapters/rtdbSessionStore.js, Admin SDK) on the
// database emulator.
//
// The port (documented in ../../README.md, Ports):
//   create(key, record)          stores the record under the key
//   get(key)                     -> the record | null
//   touch(key, {lastUsedAt, expiresAt})
//                                sets these two fields of a stored record;
//                                creates nothing where none is stored
//   remove(key)                  removes it; nothing stored is no error
//   listKeysOfKind(kind, limit)  -> {keys, listed}: of the first `limit`
//                                entries of that kind (by key),
//   listExpiredKeys(nowMs, limit)
//                                or of the first `limit` entries whose
//                                stored expiresAt <= nowMs in the
//                                Realtime Database's order (missing,
//                                booleans, then numbers; by key within),
//                                the session keys; entries under another
//                                name are removed; listed counts both
//   removeAll(keys)              removes them all (at once)
//   currentGrant(kind)           -> the grant of the access token of a
//                                shared kind | null (not in these cases:
//                                it reads /settings; each adapter's spec
//                                covers it)
// A key is the SHA-256 of a token in hex (64 lower-case hex characters);
// every method refuses (rejects) any other key before it touches the
// store, and the listings never give one.
//
// Each case: {name, seed, run}. A runner makes a fresh store holding
// exactly `seed` ({key: record}; also keys that are no session key, as a
// database may hold them) and calls run({store, contents}), where
// contents() resolves to everything stored ({key: record}, {} for none).
// Assertions with Node's assert, so jest and a plain node script both run
// them.

const assert = require('assert');

const T0 = Date.parse('2027-01-10T08:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const keyOf = n => n.toString(16).padStart(64, '0');
const K1 = keyOf(1);
const K2 = keyOf(2);
const K3 = keyOf(3);
const K4 = keyOf(4);
const K5 = keyOf(5);
const UNKNOWN = keyOf(0xdead);
// A session key that comes after every key above and the strays below
const LAST = 'f'.repeat(64);
// Names that are no session key, before LAST in the order of keys
const STRAYS = Object.freeze(['JUNK-1', 'JUNK-2', 'JUNK-3']);

const record = (kind, expiresAt, extra = {}) => ({
  kind, createdAt: T0, lastUsedAt: T0, expiresAt, ...extra,
});
const personal = (expiresAt, extra = {}) => record('personal', expiresAt, {
  email: 'pilot@example.com', sub: 'central-sub', ...extra,
});

const MALFORMED_KEYS = Object.freeze([
  ['upper-case hex', K1.toUpperCase().replace(/^0/, 'A')],
  ['63 characters', K1.slice(1)],
  ['a path', `${K1.slice(0, 32)}/${K1.slice(33)}`],
  ['a parent path', `../${K1.slice(3)}`],
  ['the empty string', ''],
  ['a token', 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8'],
  ['null', null],
  ['undefined', undefined],
]);

const sorted = keys => [...keys].sort();
const keysOf = async listing => (await listing).keys;
const without = (value, field) => {
  const { [field]: dropped, ...rest } = value;
  return rest;
};

async function rejects(promiseFactory, label) {
  let threw = false;
  try {
    await promiseFactory();
  } catch (e) {
    threw = true;
  }
  assert.ok(threw, `${label}: did not reject`);
}

const SESSION_STORE_CASES = Object.freeze([
  {
    name: 'create stores the record under the key, get gives it back',
    seed: {},
    run: async ({ store, contents }) => {
      const stored = personal(T0 + 7 * DAY);
      await store.create(K1, stored);
      assert.deepStrictEqual(await store.get(K1), stored);
      assert.deepStrictEqual(await contents(), { [K1]: stored });
    },
  },
  {
    name: 'create stores a shared session without e-mail and sub',
    seed: {},
    run: async ({ store, contents }) => {
      await store.create(K1, record('guest', T0 + 7 * DAY));
      await store.create(K2, record('kiosk', T0 + 7 * DAY));
      assert.deepStrictEqual(await contents(), {
        [K1]: record('guest', T0 + 7 * DAY),
        [K2]: record('kiosk', T0 + 7 * DAY),
      });
    },
  },
  {
    name: 'get gives null for a key not stored',
    seed: { [K1]: personal(T0 + DAY) },
    run: async ({ store }) => {
      assert.strictEqual(await store.get(UNKNOWN), null);
    },
  },
  {
    name: 'touch sets lastUsedAt and expiresAt and keeps every other field',
    seed: { [K1]: personal(T0 + 7 * DAY), [K2]: record('guest', T0 + 7 * DAY) },
    run: async ({ store, contents }) => {
      await store.touch(K1, { lastUsedAt: T0 + 2 * HOUR, expiresAt: T0 + 2 * HOUR + 7 * DAY });
      assert.deepStrictEqual(await contents(), {
        [K1]: personal(T0 + 2 * HOUR + 7 * DAY, { lastUsedAt: T0 + 2 * HOUR }),
        [K2]: record('guest', T0 + 7 * DAY),
      });
    },
  },
  {
    name: 'touch creates nothing where no record is stored (a revoked session stays revoked)',
    seed: { [K1]: personal(T0 + DAY) },
    run: async ({ store, contents }) => {
      await store.touch(UNKNOWN, { lastUsedAt: T0 + 2 * HOUR, expiresAt: T0 + 8 * DAY });
      assert.strictEqual(await store.get(UNKNOWN), null);
      assert.deepStrictEqual(await contents(), { [K1]: personal(T0 + DAY) });
    },
  },
  {
    name: 'remove removes the record and nothing else',
    seed: { [K1]: personal(T0 + DAY), [K2]: record('guest', T0 + DAY) },
    run: async ({ store, contents }) => {
      await store.remove(K1);
      assert.strictEqual(await store.get(K1), null);
      assert.deepStrictEqual(await contents(), { [K2]: record('guest', T0 + DAY) });
    },
  },
  {
    name: 'remove of a key not stored resolves and changes nothing (idempotent)',
    seed: { [K1]: personal(T0 + DAY) },
    run: async ({ store, contents }) => {
      await store.remove(UNKNOWN);
      await store.remove(UNKNOWN);
      assert.deepStrictEqual(await contents(), { [K1]: personal(T0 + DAY) });
    },
  },
  {
    name: 'listKeysOfKind gives the keys of that kind only',
    seed: {
      [K1]: record('guest', T0 + DAY),
      [K2]: personal(T0 + DAY),
      [K3]: record('guest', T0 + 2 * DAY),
      [K4]: record('kiosk', T0 + DAY),
    },
    run: async ({ store }) => {
      assert.deepStrictEqual(await store.listKeysOfKind('guest', 10), { keys: [K1, K3], listed: 2 });
      assert.deepStrictEqual(sorted(await keysOf(store.listKeysOfKind('kiosk', 10))), [K4]);
      assert.deepStrictEqual(sorted(await keysOf(store.listKeysOfKind('personal', 10))), [K2]);
    },
  },
  {
    name: 'listKeysOfKind gives at most limit keys',
    seed: {
      [K1]: record('kiosk', T0 + DAY),
      [K2]: record('kiosk', T0 + DAY),
      [K3]: record('kiosk', T0 + DAY),
      [K4]: record('guest', T0 + DAY),
    },
    run: async ({ store }) => {
      const { keys, listed } = await store.listKeysOfKind('kiosk', 2);
      assert.strictEqual(keys.length, 2);
      assert.strictEqual(listed, 2);
      keys.forEach(key => assert.ok([K1, K2, K3].includes(key), key));
    },
  },
  {
    name: 'listKeysOfKind gives none where no session is of that kind',
    seed: { [K1]: personal(T0 + DAY) },
    run: async ({ store }) => {
      assert.deepStrictEqual(await store.listKeysOfKind('guest', 10), { keys: [], listed: 0 });
    },
  },
  {
    name: 'listExpiredKeys gives the keys whose expiresAt is now or earlier, earliest first',
    seed: {
      [K1]: record('guest', T0 + 3 * DAY),
      [K2]: personal(T0 + DAY),
      [K3]: record('kiosk', T0 + 2 * DAY),
      [K4]: personal(T0 + 2 * DAY + 1),
      [K5]: record('guest', T0 + 10 * DAY),
    },
    run: async ({ store }) => {
      assert.deepStrictEqual(await store.listExpiredKeys(T0 + 2 * DAY, 10), { keys: [K2, K3], listed: 2 });
      assert.deepStrictEqual(await keysOf(store.listExpiredKeys(T0 + 2 * DAY + 1, 10)), [K2, K3, K4]);
      assert.deepStrictEqual(await store.listExpiredKeys(T0 + DAY - 1, 10), { keys: [], listed: 0 });
    },
  },
  {
    name: 'listExpiredKeys gives at most limit keys, the earliest',
    seed: {
      [K1]: record('guest', T0 + 3 * DAY),
      [K2]: personal(T0 + DAY),
      [K3]: record('kiosk', T0 + 2 * DAY),
    },
    run: async ({ store }) => {
      assert.deepStrictEqual(await store.listExpiredKeys(T0 + 5 * DAY, 2), { keys: [K2, K3], listed: 2 });
    },
  },
  {
    name: 'removeAll removes exactly the given keys',
    seed: {
      [K1]: record('guest', T0 + DAY),
      [K2]: personal(T0 + DAY),
      [K3]: record('kiosk', T0 + DAY),
    },
    run: async ({ store, contents }) => {
      await store.removeAll([K1, K3, UNKNOWN]);
      assert.deepStrictEqual(await contents(), { [K2]: personal(T0 + DAY) });
    },
  },
  {
    name: 'removeAll of no keys resolves and changes nothing',
    seed: { [K1]: personal(T0 + DAY) },
    run: async ({ store, contents }) => {
      await store.removeAll([]);
      assert.deepStrictEqual(await contents(), { [K1]: personal(T0 + DAY) });
    },
  },
  {
    name: 'removeAll with one malformed key rejects and removes none',
    seed: { [K1]: record('guest', T0 + DAY), [K2]: record('guest', T0 + DAY) },
    run: async ({ store, contents }) => {
      await rejects(() => store.removeAll([K1, '../x', K2]), 'removeAll');
      await rejects(() => store.removeAll(K1), 'removeAll of a string');
      assert.deepStrictEqual(await contents(), {
        [K1]: record('guest', T0 + DAY), [K2]: record('guest', T0 + DAY),
      });
    },
  },
  {
    name: 'every method refuses a malformed key before it touches the store',
    seed: { [K1]: personal(T0 + DAY), [K2]: record('guest', T0 + DAY) },
    run: async ({ store, contents }) => {
      for (const [label, key] of MALFORMED_KEYS) {
        await rejects(() => store.create(key, record('guest', T0 + DAY)), `create with ${label}`);
        await rejects(() => store.get(key), `get with ${label}`);
        await rejects(() => store.touch(key, { lastUsedAt: T0 + HOUR, expiresAt: T0 + DAY }), `touch with ${label}`);
        await rejects(() => store.remove(key), `remove with ${label}`);
      }
      assert.deepStrictEqual(await contents(), { [K1]: personal(T0 + DAY), [K2]: record('guest', T0 + DAY) });
    },
  },
  {
    name: 'listExpiredKeys lists a record without a numeric expiresAt as the database orders it',
    seed: {
      [K1]: record('guest', T0 + DAY),
      [K2]: without(record('guest', 0), 'expiresAt'),
      [K3]: record('kiosk', true),
      [K4]: record('kiosk', false),
      [K5]: record('guest', String(T0)),
      [UNKNOWN]: record('guest', { at: T0 }),
    },
    run: async ({ store }) => {
      // missing first, then false, true, then the numbers; never a string
      // or an object, which come after every number
      assert.deepStrictEqual(await store.listExpiredKeys(T0 + 2 * DAY, 10), { keys: [K2, K4, K3, K1], listed: 4 });
      assert.deepStrictEqual(await store.listExpiredKeys(T0, 10), { keys: [K2, K4, K3], listed: 3 });
    },
  },
  {
    name: 'the listings give no name that is no session key, and remove those they meet',
    seed: {
      [K1]: record('guest', T0 + DAY),
      'not-a-session-key': record('guest', T0 + DAY),
      [K1.toUpperCase().replace(/^0/, 'A')]: record('guest', T0 + DAY),
      [K2]: record('kiosk', T0 + 5 * DAY),
    },
    run: async ({ store, contents }) => {
      assert.deepStrictEqual(await store.listKeysOfKind('guest', 10), { keys: [K1], listed: 3 });
      assert.deepStrictEqual(await contents(), {
        [K1]: record('guest', T0 + DAY), [K2]: record('kiosk', T0 + 5 * DAY),
      });
    },
  },
  {
    name: 'listKeysOfKind gets past a full page of strays: listed, removed, then the session after them',
    seed: {
      ...Object.fromEntries(STRAYS.map(name => [name, record('guest', T0 + DAY)])),
      [LAST]: record('guest', T0 + DAY),
    },
    run: async ({ store, contents }) => {
      assert.deepStrictEqual(await store.listKeysOfKind('guest', STRAYS.length), { keys: [], listed: STRAYS.length });
      assert.deepStrictEqual(await store.listKeysOfKind('guest', STRAYS.length), { keys: [LAST], listed: 1 });
      assert.deepStrictEqual(await contents(), { [LAST]: record('guest', T0 + DAY) });
    },
  },
  {
    name: 'listExpiredKeys gets past a full page of strays without expiresAt',
    seed: {
      ...Object.fromEntries(STRAYS.map(name => [name, { kind: 'guest' }])),
      [K1]: record('guest', T0),
    },
    run: async ({ store, contents }) => {
      assert.deepStrictEqual(await store.listExpiredKeys(T0, STRAYS.length), { keys: [], listed: STRAYS.length });
      assert.deepStrictEqual(await store.listExpiredKeys(T0, STRAYS.length), { keys: [K1], listed: 1 });
      assert.deepStrictEqual(await contents(), { [K1]: record('guest', T0) });
    },
  },
]);

module.exports = { SESSION_STORE_CASES, T0, keyOf, STRAYS };
