/** @jest-environment node */
'use strict';

const { createMemoryRtdb } = require('./memoryRtdb');
const { createRtdbSessionStore, PATH } = require('../sessions/adapters/rtdbSessionStore');
const { SESSION_STORE_CASES } = require('../sessions/adapters/testing/sessionStoreContract');

// The stand-in database of the FA4 specs must answer the Realtime
// Database adapter of the session store as the emulator does
// (test/rules/sessionStore.rules.js): the same contract cases, here on
// the real adapter over the stand-in.

const copy = value => JSON.parse(JSON.stringify(value));

describe('functions', () => {
  describe('testing/memoryRtdb', () => {
    it.each(SESSION_STORE_CASES.map(testCase => [testCase.name, testCase]))('keeps the session store contract: %s', async (name, testCase) => {
      const db = createMemoryRtdb({ [PATH]: copy(testCase.seed) });
      const store = createRtdbSessionStore({ db: () => db });
      await testCase.run({ store, contents: async () => db.read(PATH) || {} });
    });

    it('fails the calls it is told to fail, under the prefix only', async () => {
      const db = createMemoryRtdb({ a: { b: 1 }, c: 2 });
      const error = new Error('offline');
      db.failOn('a', 'set', error);
      await expect(db.ref('a/b').set(3)).rejects.toBe(error);
      await expect(db.ref('c').set(3)).resolves.toBeUndefined();
      expect(db.read('c')).toBe(3);
      db.heal();
      await db.ref('a/b').set(3);
      expect(db.read('a/b')).toBe(3);
    });

    it('updates relative paths and removes with null', async () => {
      const db = createMemoryRtdb({ p: { x: 1, y: 2 } });
      await db.ref('p').update({ x: null, 'z/w': 3 });
      expect(db.read('p')).toEqual({ y: 2, z: { w: 3 } });
    });
  });
});
