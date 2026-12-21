/** @jest-environment node */
'use strict';

jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }));

const { getDatabase } = require('firebase-admin/database');
const { createRtdbSessionStore, PATH } = require('./rtdbSessionStore');
const { createMemoryRtdb } = require('../../testing/memoryRtdb');
const { grantOf } = require('../domain/sessionToken');

// The Realtime Database session store (Admin SDK). Its contract runs on
// the database emulator (test/rules/sessionStore.rules.js, npm run
// test:rules); here only what needs no database: the fixed path and that
// a malformed key never reaches the database.

const KEY = '0'.repeat(63) + '1';

// A database that fails the spec on any use
function untouchableDb() {
  return { ref: jest.fn(() => { throw new Error('the database was used'); }) };
}

describe('functions', () => {
  describe('sessions/adapters/rtdbSessionStore', () => {
    it('keeps the sessions under the fixed node /sessions', () => {
      expect(PATH).toBe('sessions');
    });

    it.each([
      ['a path', `${KEY.slice(0, 32)}/${KEY.slice(33)}`],
      ['a parent path', `../${KEY.slice(3)}`],
      ['a key with a dot', `${KEY.slice(0, 63)}.`],
      ['upper-case hex', 'A'.repeat(64)],
      ['the empty string', ''],
      ['null', null],
    ])('refuses %s as key without using the database', async (name, key) => {
      const db = untouchableDb();
      const store = createRtdbSessionStore({ db: () => db });

      await expect(store.get(key)).rejects.toThrow();
      await expect(store.create(key, { kind: 'guest', createdAt: 1, lastUsedAt: 1, expiresAt: 2 })).rejects.toThrow();
      await expect(store.touch(key, { lastUsedAt: 2, expiresAt: 3 })).rejects.toThrow();
      await expect(store.remove(key)).rejects.toThrow();
      await expect(store.removeAll([KEY, key])).rejects.toThrow();
      expect(db.ref).not.toHaveBeenCalled();
    });

    it('uses the database of the Admin SDK by default', async () => {
      const empty = async () => ({ val: () => null, exists: () => false });
      const node = { once: jest.fn(empty), get: jest.fn(empty) };
      const db = { ref: jest.fn(() => node) };
      node.child = jest.fn(() => node);
      getDatabase.mockReturnValue(db);

      expect(await createRtdbSessionStore().get(KEY)).toBeNull();
      expect(getDatabase).toHaveBeenCalled();
      const paths = db.ref.mock.calls.map(([at]) => String(at).replace(/^\//, ''));
      paths.forEach(at => expect(at === PATH || at === `${PATH}/${KEY}`).toBe(true));
    });

    describe('currentGrant', () => {
      it('gives the grant of /settings/<kind>AccessToken, null where none or no string is set', async () => {
        const db = createMemoryRtdb({ settings: { guestAccessToken: 'guest-access-token', kioskAccessToken: 42 } });
        const store = createRtdbSessionStore({ db: () => db });

        expect(await store.currentGrant('guest')).toBe(grantOf('guest-access-token'));
        expect(await store.currentGrant('kiosk')).toBeNull();
        await db.ref('settings/guestAccessToken').remove();
        expect(await store.currentGrant('guest')).toBeNull();
      });

      it.each(['personal', '../admins', undefined])('refuses the kind %s without using the database', async (kind) => {
        const db = untouchableDb();
        await expect(createRtdbSessionStore({ db: () => db }).currentGrant(kind)).rejects.toThrow('not a shared session kind');
        expect(db.ref).not.toHaveBeenCalled();
      });
    });
  });
});
