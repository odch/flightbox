'use strict';

const { createMemorySessionStore } = require('./memorySessionStore');
const { SESSION_STORE_CASES, T0, keyOf } = require('./testing/sessionStoreContract');

// The in-memory session store (for the use case specs and the composition
// of tests) keeps the contract of the store port, the same cases the
// Realtime Database adapter keeps on the emulator
// (test/rules/sessionStore.rules.js).

const copy = value => JSON.parse(JSON.stringify(value));

describe('functions', () => {
  describe('sessions/adapters/memorySessionStore', () => {
    describe('the store contract', () => {
      it.each(SESSION_STORE_CASES.map(testCase => [testCase.name, testCase]))('%s', async (name, testCase) => {
        const store = createMemorySessionStore({ records: copy(testCase.seed) });
        await testCase.run({ store, contents: async () => store.contents() });
      });
    });

    it('starts empty', async () => {
      expect(createMemorySessionStore().contents()).toEqual({});
    });

    it('gives copies: changing what get or contents gave changes nothing stored', async () => {
      const key = keyOf(7);
      const record = { kind: 'guest', createdAt: T0, lastUsedAt: T0, expiresAt: T0 + 1 };
      const store = createMemorySessionStore();
      await store.create(key, record);
      record.kind = 'personal';
      (await store.get(key)).kind = 'kiosk';
      store.contents()[key].kind = 'kiosk';

      expect(await store.get(key)).toEqual({ kind: 'guest', createdAt: T0, lastUsedAt: T0, expiresAt: T0 + 1 });
    });
  });
});
