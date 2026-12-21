'use strict';

const {
  T0, PERSONAL, setup, spiedStore, sessionRecord, keyOf,
} = require('./testing/sessionsSetup');
const { revokeSessionsOfKind } = require('./revokeSessionsOfKind');
const { BATCH_SIZE, MAX_BATCHES } = require('./batches');
const { REASONS } = require('../domain/session');
const { sessionKeyOf } = require('../domain/sessionToken');

// Ending every guest or kiosk session (PR FA2, not wired yet).

describe('functions', () => {
  describe('sessions/application/revokeSessionsOfKind', () => {
    it('removes every session of that kind and no other', async () => {
      const { issue, verify, store } = setup();
      const guests = [await issue({ kind: 'guest' }), await issue({ kind: 'guest' })];
      const kiosk = await issue({ kind: 'kiosk' });
      const pilot = await issue(PERSONAL);

      expect(await revokeSessionsOfKind({ store, kind: 'guest' })).toEqual({ removed: 2 });
      for (const { token } of guests) {
        expect(await verify(token)).toBeNull();
      }
      expect(await verify(kiosk.token)).not.toBeNull();
      expect(await verify(pilot.token)).not.toBeNull();
      expect(Object.keys(store.contents()).sort()).toEqual([sessionKeyOf(kiosk.token), sessionKeyOf(pilot.token)].sort());
    });

    it('removes more sessions than one batch holds, in batches', async () => {
      const records = {};
      const count = BATCH_SIZE * 2 + 7;
      for (let i = 0; i < count; i++) {
        records[keyOf(i + 1)] = sessionRecord('kiosk', T0);
      }
      records[keyOf(100000)] = sessionRecord('guest', T0);
      const store = spiedStore(records);

      expect(await revokeSessionsOfKind({ store, kind: 'kiosk' })).toEqual({ removed: count });
      expect(store.contents()).toEqual({ [keyOf(100000)]: sessionRecord('guest', T0) });
      store.listKeysOfKind.mock.calls.forEach(([kind, limit]) => {
        expect(kind).toBe('kiosk');
        expect(limit).toBeLessThanOrEqual(BATCH_SIZE);
      });
      store.removeAll.mock.calls.forEach(([keys]) => expect(keys.length).toBeLessThanOrEqual(BATCH_SIZE));
    });

    it('resolves with none removed where there is none', async () => {
      const store = spiedStore();
      expect(await revokeSessionsOfKind({ store, kind: 'kiosk' })).toEqual({ removed: 0 });
    });

    it('terminates on a store whose removals do not take effect', async () => {
      const store = spiedStore({ [keyOf(1)]: sessionRecord('guest', T0) });
      const keys = Array.from({ length: BATCH_SIZE }, (_, i) => keyOf(i + 1));
      store.listKeysOfKind.mockResolvedValue({ keys, listed: keys.length });
      store.removeAll.mockResolvedValue(undefined);

      const error = await revokeSessionsOfKind({ store, kind: 'guest' }).catch(e => e);
      expect(error).toBeInstanceOf(Error);
      expect(error.message).toMatch(/remain/);
      keys.forEach(key => expect(error.message).not.toContain(key));
      expect(store.listKeysOfKind).toHaveBeenCalledTimes(MAX_BATCHES);
    });

    it('rejects while a store lists entries without session keys that never go away', async () => {
      const store = spiedStore();
      store.listKeysOfKind.mockResolvedValue({ keys: [], listed: BATCH_SIZE });

      await expect(revokeSessionsOfKind({ store, kind: 'kiosk' })).rejects.toThrow(/remain/);
      expect(store.removeAll).not.toHaveBeenCalled();
    });

    it('gets past more entries under other names than one batch holds to the sessions after them', async () => {
      const records = {};
      for (let i = 0; i < BATCH_SIZE + 3; i++) {
        records[`JUNK-${String(i).padStart(4, '0')}`] = sessionRecord('guest', T0);
      }
      const last = 'f'.repeat(64);
      records[last] = sessionRecord('guest', T0);
      const store = spiedStore(records);

      expect(await revokeSessionsOfKind({ store, kind: 'guest' })).toEqual({ removed: 1 });
      expect(store.contents()).toEqual({});
    });

    it.each([
      ['personal', REASONS.NOT_SHARED_KIND],
      ['admin', REASONS.UNKNOWN_KIND],
      [undefined, REASONS.UNKNOWN_KIND],
    ])('refuses the kind %s, without using the store', async (kind, reason) => {
      const store = spiedStore({ [keyOf(1)]: sessionRecord('personal', T0, { email: 'pilot@example.com' }) });
      await expect(revokeSessionsOfKind({ store, kind })).rejects.toMatchObject({ name: 'InvalidSessionRequest', reason });
      expect(store.listKeysOfKind).not.toHaveBeenCalled();
      expect(store.removeAll).not.toHaveBeenCalled();
    });
  });
});
