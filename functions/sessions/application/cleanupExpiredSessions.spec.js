'use strict';

const {
  DAY, T0, PERSONAL, setup, spiedStore, sessionRecord, keyOf,
} = require('./testing/sessionsSetup');
const { cleanupExpiredSessions } = require('./cleanupExpiredSessions');
const { BATCH_SIZE, MAX_BATCHES } = require('./batches');
const { ABSOLUTE_LIFETIME_MS, IDLE_LIFETIME_MS } = require('../domain/session');
const { sessionKeyOf } = require('../domain/sessionToken');
const { createMemorySessionStore } = require('../adapters/memorySessionStore');

// Removing the expired instance sessions (PR FA2, not wired yet).

describe('functions', () => {
  describe('sessions/application/cleanupExpiredSessions', () => {
    it('removes exactly the expired sessions', async () => {
      const { issue, clock, store, ports } = setup();
      const old = await issue({ kind: 'guest' });
      const oldPilot = await issue(PERSONAL);
      clock.at = T0 + 3 * DAY;
      const recent = await issue({ kind: 'kiosk' });
      clock.at = T0 + IDLE_LIFETIME_MS;

      expect(await cleanupExpiredSessions({ store, now: ports.now })).toEqual({ removed: 2 });
      expect(Object.keys(store.contents())).toEqual([sessionKeyOf(recent.token)]);
      expect(store.contents()[sessionKeyOf(old.token)]).toBeUndefined();
      expect(store.contents()[sessionKeyOf(oldPilot.token)]).toBeUndefined();
    });

    it('keeps a session that expires one millisecond later', async () => {
      const { issue, clock, store, ports } = setup();
      const { token } = await issue({ kind: 'guest' });
      clock.at = T0 + IDLE_LIFETIME_MS - 1;

      expect(await cleanupExpiredSessions({ store, now: ports.now })).toEqual({ removed: 0 });
      expect(Object.keys(store.contents())).toEqual([sessionKeyOf(token)]);
    });

    it('removes a session past 30 days that was used within the last 7', async () => {
      const store = createMemorySessionStore({
        records: {
          [keyOf(1)]: sessionRecord('personal', T0, {
            email: 'pilot@example.com', lastUsedAt: T0 + 25 * DAY, expiresAt: T0 + ABSOLUTE_LIFETIME_MS,
          }),
        },
      });
      expect(await cleanupExpiredSessions({ store, now: () => T0 + ABSOLUTE_LIFETIME_MS })).toEqual({ removed: 1 });
      expect(store.contents()).toEqual({});
    });

    it('removes more expired sessions than one batch holds, in batches, and terminates', async () => {
      const records = {};
      const count = BATCH_SIZE * 3 + 1;
      for (let i = 0; i < count; i++) {
        records[keyOf(i + 1)] = sessionRecord(i % 2 === 0 ? 'guest' : 'personal', T0 - i,
          i % 2 === 0 ? {} : { email: 'pilot@example.com' });
      }
      const live = keyOf(900000);
      records[live] = sessionRecord('kiosk', T0 + 5 * DAY);
      const store = spiedStore(records);

      expect(await cleanupExpiredSessions({ store, now: () => T0 + IDLE_LIFETIME_MS }))
        .toEqual({ removed: count });
      expect(Object.keys(store.contents())).toEqual([live]);
      expect(store.listExpiredKeys.mock.calls.length).toBeGreaterThan(1);
      store.listExpiredKeys.mock.calls.forEach(([at, limit]) => {
        expect(at).toBe(T0 + IDLE_LIFETIME_MS);
        expect(limit).toBeLessThanOrEqual(BATCH_SIZE);
      });
      store.removeAll.mock.calls.forEach(([keys]) => expect(keys.length).toBeLessThanOrEqual(BATCH_SIZE));
    });

    it('terminates on a store whose removals do not take effect', async () => {
      const store = spiedStore();
      const keys = Array.from({ length: BATCH_SIZE }, (_, i) => keyOf(i + 1));
      store.listExpiredKeys.mockResolvedValue({ keys, listed: keys.length });
      store.removeAll.mockResolvedValue(undefined);

      // no error: the next run goes on
      expect(await cleanupExpiredSessions({ store, now: () => T0 }))
        .toEqual({ removed: BATCH_SIZE * MAX_BATCHES });
      expect(store.listExpiredKeys).toHaveBeenCalledTimes(MAX_BATCHES);
    });

    it('gets past more entries without expiresAt under other names than one batch holds', async () => {
      const records = {};
      for (let i = 0; i < BATCH_SIZE + 3; i++) {
        records[`JUNK-${String(i).padStart(4, '0')}`] = { kind: 'guest' };
      }
      records[keyOf(1)] = sessionRecord('guest', T0);
      const store = spiedStore(records);

      expect(await cleanupExpiredSessions({ store, now: () => T0 + IDLE_LIFETIME_MS })).toEqual({ removed: 1 });
      expect(store.contents()).toEqual({});
    });

    it('takes the time from the clock once', async () => {
      const store = spiedStore();
      const now = jest.fn(() => T0);
      await cleanupExpiredSessions({ store, now });
      expect(now).toHaveBeenCalledTimes(1);
    });

    it('resolves with none removed on an empty store', async () => {
      expect(await cleanupExpiredSessions({ store: createMemorySessionStore(), now: () => T0 }))
        .toEqual({ removed: 0 });
    });

    it('uses batches of a sensible, bounded size', () => {
      expect(Number.isInteger(BATCH_SIZE)).toBe(true);
      expect(BATCH_SIZE).toBeGreaterThan(0);
      expect(BATCH_SIZE).toBeLessThanOrEqual(500);
      expect(Number.isInteger(MAX_BATCHES)).toBe(true);
      expect(MAX_BATCHES).toBeGreaterThan(1);
    });
  });
});
