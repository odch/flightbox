'use strict';

const {
  MINUTE, HOUR, DAY, T0, SUB, PERSONAL, setup, spiedStore, randomToken, GUEST, KIOSK,
} = require('./testing/sessionsSetup');
const {
  ABSOLUTE_LIFETIME_MS, IDLE_LIFETIME_MS, TOUCH_INTERVAL_MS, MAX_CLOCK_SKEW_MS,
} = require('../domain/session');
const { sessionKeyOf } = require('../domain/sessionToken');
const { createMemorySessionStore } = require('../adapters/memorySessionStore');
const { revokeSessionsOfKind } = require('./revokeSessionsOfKind');
const { BATCH_SIZE, MAX_BATCHES } = require('./batches');
const { grantOf } = require('../domain/sessionToken');

// Verifying an instance session (PR FA2, not wired yet); setup().verify
// calls verifySession (./verifySession.js).

describe('functions', () => {
  describe('sessions/application/verifySession', () => {
    it('gives the view of the session the token stands for', async () => {
      const { issue, verify } = setup();
      const { token, session } = await issue(PERSONAL);
      expect(await verify(token)).toEqual(session);
    });

    it('tells two sessions apart', async () => {
      const { issue, verify } = setup();
      const pilot = await issue(PERSONAL);
      const kiosk = await issue(KIOSK);
      expect((await verify(pilot.token)).kind).toBe('personal');
      expect((await verify(kiosk.token)).kind).toBe('kiosk');
    });

    it('gives null for a well-formed token of no session', async () => {
      const { issue, verify } = setup();
      await issue(PERSONAL);
      expect(await verify(randomToken())).toBeNull();
    });

    it.each([
      ['a padded token', 'A'.repeat(43) + '='],
      ['a short token', 'A'.repeat(42)],
      ['the stored hash', 'a'.repeat(64)],
      ['the empty string', ''],
      ['undefined', undefined],
      ['null', null],
      ['a number', 12345],
      ['an object', { token: 'A'.repeat(43) }],
    ])('gives null for %s without reading the store', async (name, token) => {
      const store = spiedStore();
      const { verify } = setup({ store });
      expect(await verify(token)).toBeNull();
      expect(store.get).not.toHaveBeenCalled();
      expect(store.touch).not.toHaveBeenCalled();
      expect(store.remove).not.toHaveBeenCalled();
    });

    it('gives null for the hash of a session used as token', async () => {
      const { issue, verify } = setup();
      const { token } = await issue(PERSONAL);
      expect(await verify(sessionKeyOf(token))).toBeNull();
    });

    it('is live one millisecond before the idle end and gone at it, when not used in between', async () => {
      const { issue, verify, clock, store } = setup();
      const a = await issue(GUEST);
      const b = await issue(GUEST);

      clock.at = T0 + IDLE_LIFETIME_MS - 1;
      expect(await verify(a.token)).not.toBeNull();
      clock.at = T0 + IDLE_LIFETIME_MS;
      expect(await verify(b.token)).toBeNull();
      expect(Object.keys(store.contents())).toEqual([sessionKeyOf(a.token)]);
    });

    it('keeps a session in use live: each use pushes the idle end out', async () => {
      const { issue, verify, clock } = setup();
      const { token } = await issue(PERSONAL);

      clock.at = T0 + 6 * DAY;
      expect(await verify(token)).not.toBeNull();
      clock.at = T0 + 13 * DAY - 1;
      expect(await verify(token)).not.toBeNull();
      clock.at = T0 + 19 * DAY;
      expect((await verify(token)).lastUsedAt).toBe(T0 + 19 * DAY);
    });

    it('expires when the last use is 7 days ago, though it was used before', async () => {
      const { issue, verify, clock, store } = setup();
      const { token } = await issue(PERSONAL);

      clock.at = T0 + 6 * DAY;
      expect(await verify(token)).not.toBeNull();
      clock.at = T0 + 13 * DAY;
      expect(await verify(token)).toBeNull();
      expect(store.contents()).toEqual({});
    });

    it('expires 30 days after creation, to the millisecond, however often it is used', async () => {
      const { issue, verify, clock, store } = setup();
      const { token } = await issue(PERSONAL);

      for (let day = 5; day < 30; day += 5) {
        clock.at = T0 + day * DAY;
        expect(await verify(token)).not.toBeNull();
      }
      clock.at = T0 + ABSOLUTE_LIFETIME_MS - 1;
      const last = await verify(token);
      expect(last).not.toBeNull();
      expect(last.expiresAt).toBe(T0 + ABSOLUTE_LIFETIME_MS);

      clock.at = T0 + ABSOLUTE_LIFETIME_MS;
      expect(await verify(token)).toBeNull();
      expect(store.contents()).toEqual({});
    });

    it('gives null for an expired session even when its removal fails', async () => {
      const store = spiedStore();
      const { issue, verify, clock } = setup({ store });
      const { token } = await issue(KIOSK);
      store.remove.mockRejectedValue(new Error('database down'));
      store.removeAll.mockRejectedValue(new Error('database down'));

      clock.at = T0 + IDLE_LIFETIME_MS;
      expect(await verify(token)).toBeNull();
    });

    it('tells onFailure once of a failed removal', async () => {
      const store = spiedStore();
      const { issue, verify, clock } = setup({ store });
      const { token } = await issue(KIOSK);
      const failure = new Error('database down');
      store.remove.mockRejectedValue(failure);
      const onFailure = jest.fn();

      clock.at = T0 + IDLE_LIFETIME_MS;
      expect(await verify(token, onFailure)).toBeNull();
      expect(onFailure).toHaveBeenCalledTimes(1);
      expect(onFailure).toHaveBeenCalledWith(failure);
    });

    it('gives null for an expired session even when onFailure throws', async () => {
      const store = spiedStore();
      const { issue, verify, clock } = setup({ store });
      const { token } = await issue(KIOSK);
      store.remove.mockRejectedValue(new Error('database down'));

      clock.at = T0 + IDLE_LIFETIME_MS;
      expect(await verify(token, () => { throw new Error('logger down'); })).toBeNull();
    });

    it('tells onFailure nothing when the removal and the touch succeed', async () => {
      const { issue, verify, clock } = setup();
      const live = await issue(GUEST);
      const old = await issue(GUEST);
      const onFailure = jest.fn();

      clock.at = T0 + 2 * HOUR;
      expect(await verify(live.token, onFailure)).not.toBeNull();
      clock.at = T0 + IDLE_LIFETIME_MS + 3 * HOUR;
      expect(await verify(old.token, onFailure)).toBeNull();
      expect(onFailure).not.toHaveBeenCalled();
    });

    it.each([
      ['a createdAt', { createdAt: T0 + MAX_CLOCK_SKEW_MS + 1, lastUsedAt: T0 + MAX_CLOCK_SKEW_MS + 1 }],
      ['a lastUsedAt', { createdAt: T0 - DAY, lastUsedAt: T0 + MAX_CLOCK_SKEW_MS + 1 }],
      ['times in microseconds', { createdAt: T0 * 1000, lastUsedAt: T0 * 1000 }],
    ])('gives null for a record with %s from the future and removes it', async (name, times) => {
      const token = randomToken();
      const expiresAt = Math.min(times.createdAt + ABSOLUTE_LIFETIME_MS, times.lastUsedAt + IDLE_LIFETIME_MS);
      const store = createMemorySessionStore({
        records: { [sessionKeyOf(token)]: { kind: 'guest', grant: GUEST.grant, ...times, expiresAt } },
      });
      const { verify } = setup({ store });

      expect(await verify(token)).toBeNull();
      expect(store.contents()).toEqual({});
    });

    it('takes a record written by an instance whose clock is up to MAX_CLOCK_SKEW_MS ahead', async () => {
      const { issue, verify, clock } = setup();
      clock.at = T0 + MAX_CLOCK_SKEW_MS;
      const { token } = await issue(GUEST);
      clock.at = T0;
      expect(await verify(token)).toMatchObject({ kind: 'guest', createdAt: T0 + MAX_CLOCK_SKEW_MS });
    });

    it('gives null for a record whose stored expiresAt is not the derived one, and removes it', async () => {
      const token = randomToken();
      const store = createMemorySessionStore({
        records: {
          [sessionKeyOf(token)]: {
            kind: 'guest', grant: GUEST.grant, createdAt: T0, lastUsedAt: T0, expiresAt: T0 + 300 * DAY,
          },
        },
      });
      const { verify, clock } = setup({ store });
      clock.at = T0 + HOUR;

      expect(await verify(token)).toBeNull();
      expect(store.contents()).toEqual({});
    });

    it('gives null for a malformed record under the key and removes it', async () => {
      const token = randomToken();
      const key = sessionKeyOf(token);
      const store = createMemorySessionStore({
        records: { [key]: { kind: 'admin', createdAt: T0, lastUsedAt: T0, expiresAt: T0 + DAY } },
      });
      const { verify, clock } = setup({ store });
      clock.at = T0 + HOUR;

      expect(await verify(token)).toBeNull();
      expect(store.contents()).toEqual({});
    });

    it('rejects when the store cannot be read (an outage is no sign-out)', async () => {
      const store = spiedStore();
      const { issue, verify } = setup({ store });
      const { token } = await issue(GUEST);
      store.get.mockRejectedValue(new Error('database down'));

      await expect(verify(token)).rejects.toThrow('database down');
    });

    describe('a guest or kiosk session after its access token rotated', () => {
      it('gives null for every session of the rotated kind and removes it; the others stay', async () => {
        const { issue, verify, store } = setup();
        const guest = await issue(GUEST);
        const kiosk = await issue(KIOSK);
        const pilot = await issue(PERSONAL);

        store.setAccessToken('guest', 'rotated-guest-token');

        expect(await verify(guest.token)).toBeNull();
        expect(store.contents()).not.toHaveProperty(sessionKeyOf(guest.token));
        expect((await verify(kiosk.token)).kind).toBe('kiosk');
        expect((await verify(pilot.token)).kind).toBe('personal');
      });

      it('gives null where the access token of the kind was removed (guest access off)', async () => {
        const { issue, verify, store } = setup();
        const { token } = await issue(KIOSK);
        store.setAccessToken('kiosk', null);
        expect(await verify(token)).toBeNull();
      });

      it('gives the session of a sign-in with the new token', async () => {
        const { issue, verify, store } = setup();
        store.setAccessToken('guest', 'rotated-guest-token');
        const { token } = await issue({ kind: 'guest', grant: grantOf('rotated-guest-token') });
        expect((await verify(token)).kind).toBe('guest');
      });

      it('gives null for a session a sign-in wrote after the rotation with the old token it had checked', async () => {
        const { issue, verify, store } = setup();
        // the sign-in checked the old token, then the token rotated and
        // the revocation ran, then the sign-in wrote its session
        store.setAccessToken('guest', 'rotated-guest-token');
        await revokeSessionsOfKind({ store, kind: 'guest' });
        const late = await issue(GUEST);

        expect(await verify(late.token)).toBeNull();
      });

      it('ends more sessions than the revocation by kind removes at once, all of them', async () => {
        const { issue, verify, store } = setup();
        const count = BATCH_SIZE * MAX_BATCHES + 1;
        const tokens = [];
        for (let i = 0; i < count; i++) {
          tokens.push((await issue(GUEST)).token);
        }

        store.setAccessToken('guest', 'rotated-guest-token');
        await expect(revokeSessionsOfKind({ store, kind: 'guest' })).rejects.toThrow(/remain/);
        const left = tokens.filter(token => Object.prototype.hasOwnProperty.call(store.contents(), sessionKeyOf(token)));
        expect(left.length).toBeGreaterThan(0);

        const verified = await Promise.all(left.map(token => verify(token)));
        expect(verified.filter(view => view !== null)).toEqual([]);
      });

      it('reads the current grant only for a shared session', async () => {
        const store = spiedStore();
        const { issue, verify } = setup({ store });
        const pilot = await issue(PERSONAL);
        const guest = await issue(GUEST);

        await verify(pilot.token);
        expect(store.currentGrant).not.toHaveBeenCalled();
        await verify(guest.token);
        expect(store.currentGrant.mock.calls).toEqual([['guest']]);
      });

      it('rejects when the current grant cannot be read (an outage is no sign-out)', async () => {
        const store = spiedStore();
        const { issue, verify } = setup({ store });
        const { token } = await issue(GUEST);
        store.currentGrant.mockRejectedValue(new Error('database down'));

        await expect(verify(token)).rejects.toThrow('database down');
        expect(store.remove).not.toHaveBeenCalled();
      });
    });

    describe('the touch', () => {
      it('writes nothing within an hour of the last use', async () => {
        const store = spiedStore();
        const { issue, verify, clock } = setup({ store });
        const { token } = await issue(PERSONAL);

        clock.at = T0 + TOUCH_INTERVAL_MS - 1;
        const view = await verify(token);
        expect(view.lastUsedAt).toBe(T0);
        expect(store.touch).not.toHaveBeenCalled();
        expect(store.contents()[sessionKeyOf(token)].lastUsedAt).toBe(T0);
      });

      it('sets lastUsedAt and expiresAt once the last use is an hour ago', async () => {
        const store = spiedStore();
        const { issue, verify, clock } = setup({ store });
        const { token } = await issue(PERSONAL);

        clock.at = T0 + TOUCH_INTERVAL_MS;
        const view = await verify(token);
        expect(view).toEqual({
          kind: 'personal', email: 'pilot@example.com', sub: SUB,
          createdAt: T0, lastUsedAt: T0 + TOUCH_INTERVAL_MS, expiresAt: T0 + TOUCH_INTERVAL_MS + IDLE_LIFETIME_MS,
          absoluteExpiresAt: T0 + ABSOLUTE_LIFETIME_MS,
        });
        expect(store.touch).toHaveBeenCalledTimes(1);
        expect(store.touch).toHaveBeenCalledWith(sessionKeyOf(token), {
          lastUsedAt: T0 + TOUCH_INTERVAL_MS, expiresAt: T0 + TOUCH_INTERVAL_MS + IDLE_LIFETIME_MS,
        });
        expect(store.contents()[sessionKeyOf(token)]).toEqual({
          kind: 'personal', email: 'pilot@example.com', sub: SUB,
          createdAt: T0, lastUsedAt: T0 + TOUCH_INTERVAL_MS, expiresAt: T0 + TOUCH_INTERVAL_MS + IDLE_LIFETIME_MS,
        });
      });

      it('touches once per interval, however often the session is used', async () => {
        const store = spiedStore();
        const { issue, verify, clock } = setup({ store });
        const { token } = await issue(GUEST);

        for (let minute = 0; minute <= 150; minute += 5) {
          clock.at = T0 + minute * MINUTE;
          expect(await verify(token)).not.toBeNull();
        }
        // at 60 and 120 minutes
        expect(store.touch).toHaveBeenCalledTimes(2);
      });

      it('does not extend past 30 days after creation', async () => {
        const { issue, verify, clock, store } = setup();
        const { token } = await issue(GUEST);
        for (let day = 6; day <= 24; day += 6) {
          clock.at = T0 + day * DAY;
          await verify(token);
        }
        clock.at = T0 + 26 * DAY;
        expect((await verify(token)).expiresAt).toBe(T0 + ABSOLUTE_LIFETIME_MS);
        expect(store.contents()[sessionKeyOf(token)].expiresAt).toBe(T0 + ABSOLUTE_LIFETIME_MS);
      });

      it('still gives the session when the touch fails', async () => {
        const store = spiedStore();
        const { issue, verify, clock } = setup({ store });
        const { token } = await issue(GUEST);
        store.touch.mockRejectedValue(new Error('database down'));

        clock.at = T0 + 2 * HOUR;
        expect(await verify(token)).toMatchObject({ kind: 'guest', createdAt: T0 });
      });

      it('tells onFailure once of a failed touch, and still gives the session when onFailure throws', async () => {
        const store = spiedStore();
        const { issue, verify, clock } = setup({ store });
        const { token } = await issue(GUEST);
        const failure = new Error('database down');
        store.touch.mockRejectedValue(failure);
        const onFailure = jest.fn(() => { throw new Error('logger down'); });

        clock.at = T0 + 2 * HOUR;
        expect(await verify(token, onFailure)).toMatchObject({ kind: 'guest', lastUsedAt: T0 });
        expect(onFailure).toHaveBeenCalledTimes(1);
        expect(onFailure).toHaveBeenCalledWith(failure);
      });
    });
  });
});
