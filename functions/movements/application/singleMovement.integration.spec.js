/** @jest-environment node */
'use strict';

jest.mock('firebase-admin/app', () => ({ getApp: jest.fn() }));
jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }));
jest.mock('firebase-admin/auth', () => ({ getAuth: jest.fn() }));

// The read and the delete of one movement end to end on the server: the use
// cases, the domain and the Realtime Database adapter on an in-memory
// database that runs a transaction like the Admin SDK without a cache (the
// update first with null, again with the stored value). The route tests
// fake the repository; here the adapter's transaction meets the real
// decision.

const { getFullMovement } = require('./getFullMovement');
const { deleteMovement } = require('./deleteMovement');
const { createRtdbMovementRepository } = require('../adapters/rtdbMovementRepository');
const { createMemoryDb } = require('../../apiKeys/testing/memoryDb');
const { loadVariant } = require('../domain/testing/projectPolicies');
const { emailKey } = require('../../settings/domain/emailKey');
const { LOCK_DATE, LOCK_DATE_ISO, BEFORE_LOCK, DATE_TIME } = require('../domain/testing/movementCases');

const firebaseActor = (uid, email, isAdmin = false) => Object.freeze({
  uid, email, emailVerified: typeof email === 'string', isAdmin, isGuest: uid === 'guest', isKiosk: uid === 'kiosk',
});
const PILOT = firebaseActor('pilot-uid', 'pilot@example.com');
const OTHER = firebaseActor('other-uid', 'other@example.com');
const READER = firebaseActor('reader-uid', 'reader@example.com');
const ADMIN = firebaseActor('admin-uid', 'admin@example.com', true);
const GUEST = firebaseActor('guest', null);

const OK = { ok: true };
const NOT_FOUND = { ok: false, code: 'not-found', reason: 'not-found' };
const NOT_OWNER = { ok: false, code: 'permission-denied', reason: 'not-owner' };
const LOCKED = { ok: false, code: 'failed-precondition', reason: 'movement-locked' };
const SHARED_SESSION = { ok: false, code: 'permission-denied', reason: 'shared-session' };

const movementAt = (dateTime, createdBy, overrides = {}) => ({
  dateTime,
  negativeTimestamp: -Date.parse(dateTime),
  immatriculation: 'HBABC',
  firstname: 'Hans',
  phone: '+41 79 000 00 00',
  createdBy,
  ...overrides,
});

function seed({ settings = {} } = {}) {
  return createMemoryDb({
    admins: { 'admin-uid': true },
    settings: { readAccess: { [emailKey('reader@example.com')]: true }, ...settings },
    departures: {
      own: movementAt(DATE_TIME, 'pilot@example.com'),
      foreign: movementAt(DATE_TIME, 'other@example.com'),
      locked: movementAt(BEFORE_LOCK, 'pilot@example.com'),
    },
    arrivals: {
      paid: movementAt(DATE_TIME, 'pilot@example.com', { paymentMethod: { method: 'card', status: 'completed' } }),
      anonymized: { dateTime: DATE_TIME, negativeTimestamp: -Date.parse(DATE_TIME), anonymized: true },
    },
  });
}

describe('functions', () => {
  describe('movements: one movement read and deleted through the adapter', () => {
    const { policy } = loadVariant('lsze');
    let memory;
    let repository;

    const use = database => {
      memory = database;
      repository = createRtdbMovementRepository({ db: () => memory, rest: {}, auth: () => ({}) });
    };
    const remove = (actor, type, key) => deleteMovement({ repository, policy, actor, type, key });
    const read = (actor, type, key) => getFullMovement({ repository, policy, actor, type, key });

    beforeEach(() => use(seed({ settings: { lockDate: LOCK_DATE, lockDateIso: LOCK_DATE_ISO } })));

    it('deletes the pilot\'s own movement and nothing else', async () => {
      expect(await remove(PILOT, 'departure', 'own')).toEqual(OK);

      expect(memory.read('departures/own')).toBeNull();
      expect(memory.read('departures/foreign')).not.toBeNull();
      expect(memory.read('departures/locked')).not.toBeNull();
      expect(memory.read('arrivals/paid')).not.toBeNull();

      // A second delete (another tab, a retry) finds nothing.
      expect(await remove(PILOT, 'departure', 'own')).toEqual(NOT_FOUND);
      expect(await read(PILOT, 'departure', 'own')).toBeNull();
    });

    it('keeps another pilot\'s movement and answers as for none', async () => {
      expect(await remove(PILOT, 'departure', 'foreign')).toEqual(NOT_FOUND);
      expect(await remove(PILOT, 'departure', 'none')).toEqual(NOT_FOUND);

      expect(memory.read('departures/foreign')).toEqual(movementAt(DATE_TIME, 'other@example.com'));
      expect(memory.read('departures/none')).toBeNull();
    });

    it('lets a login with read access see another\'s movement but not delete it', async () => {
      expect(await read(READER, 'departure', 'foreign')).toEqual({
        movement: {
          type: 'departure', key: 'foreign', dateTime: DATE_TIME, immatriculation: 'HBABC', firstname: 'Hans',
          phone: '+41 79 000 00 00', createdBy: 'other@example.com',
        },
      });
      expect(await remove(READER, 'departure', 'foreign')).toEqual(NOT_OWNER);
      expect(memory.read('departures/foreign')).not.toBeNull();
      // None stays none for whoever sees everything (404, never 403).
      expect(await remove(READER, 'departure', 'none')).toEqual(NOT_FOUND);
    });

    it('lets an admin delete another\'s movement, but not a locked or an anonymized one', async () => {
      expect(await remove(ADMIN, 'departure', 'locked')).toEqual(LOCKED);
      expect(await remove(ADMIN, 'arrival', 'anonymized')).toEqual(LOCKED);
      expect(memory.read('departures/locked')).not.toBeNull();
      expect(memory.read('arrivals/anonymized')).not.toBeNull();

      expect(await remove(ADMIN, 'departure', 'foreign')).toEqual(OK);
      expect(memory.read('departures/foreign')).toBeNull();
      expect(await remove(ADMIN, 'arrival', 'none')).toEqual(NOT_FOUND);
    });

    it('keeps the pilot\'s own locked movement and deletes the own paid arrival', async () => {
      expect(await remove(PILOT, 'departure', 'locked')).toEqual(LOCKED);
      expect(memory.read('departures/locked')).not.toBeNull();

      expect(await remove(PILOT, 'arrival', 'paid')).toEqual(OK);
      expect(memory.read('arrivals/paid')).toBeNull();
    });

    it('decides the lock by the stored settings, read at the delete', async () => {
      use(seed());
      expect(await remove(PILOT, 'departure', 'locked')).toEqual(OK);
      expect(memory.read('departures/locked')).toBeNull();
    });

    it('refuses a guest without reading or writing anything', async () => {
      const before = JSON.stringify(memory.read(''));
      const ref = jest.spyOn(memory, 'ref');

      expect(await remove(GUEST, 'departure', 'own')).toEqual(SHARED_SESSION);
      expect(ref).not.toHaveBeenCalled();
      expect(JSON.stringify(memory.read(''))).toBe(before);
    });

    it('reads in full only what the caller may read today', async () => {
      expect((await read(PILOT, 'departure', 'own')).movement).toMatchObject({ firstname: 'Hans', createdBy: 'pilot@example.com' });
      expect(await read(PILOT, 'departure', 'foreign')).toBeNull();
      expect(await read(OTHER, 'departure', 'own')).toBeNull();
      expect(await read(GUEST, 'departure', 'own')).toBeNull();
      expect((await read(ADMIN, 'departure', 'own')).movement).toMatchObject({ firstname: 'Hans', phone: '+41 79 000 00 00' });
      expect(await read(ADMIN, 'departure', 'none')).toBeNull();
      // Never the internal fields
      expect((await read(PILOT, 'departure', 'own')).movement).not.toHaveProperty('negativeTimestamp');
    });

    it('never builds a path from a key that is no movement key', async () => {
      const ref = jest.spyOn(memory, 'ref');

      await expect(remove(ADMIN, 'departure', '../admins')).rejects.toThrow(TypeError);
      await expect(read(ADMIN, 'departure', 'a/b')).rejects.toThrow(TypeError);
      expect(ref.mock.calls.map(([path]) => path).filter(path => path.startsWith('departures'))).toEqual([]);
      expect(memory.read('admins')).toEqual({ 'admin-uid': true });
    });
  });
});
