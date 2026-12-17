/** @jest-environment node */
'use strict';

jest.mock('firebase-admin/app', () => ({ getApp: jest.fn() }));
jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }));

const { createRtdbMovementRepository, authOverrideFor } = require('./rtdbMovementRepository');

function fakeDb(data) {
  return {
    ref: jest.fn(path => ({
      once: async () => ({ val: () => (path in data ? data[path] : null) }),
    })),
  };
}

// Signed in with an e-mail code
const PILOT = { uid: 'pilot-uid', email: 'pilot@example.com', emailVerified: true, isAdmin: false };
const PILOT_AUTH = { uid: 'pilot-uid', token: { email: 'pilot@example.com', email_verified: true } };

describe('functions', () => {
  describe('movements/adapters/rtdbMovementRepository', () => {
    describe('authOverrideFor', () => {
      it.each([
        ['a pilot', PILOT, PILOT_AUTH],
        ['an admin', { uid: 'admin-uid', email: 'admin@example.com', emailVerified: true, isAdmin: true },
          { uid: 'admin-uid', token: { email: 'admin@example.com', email_verified: true } }],
        ['a user with an unverified e-mail', { uid: 'u', email: 'u@example.com', emailVerified: false },
          { uid: 'u', token: { email: 'u@example.com', email_verified: false } }],
        ['a user without the flag', { uid: 'u', email: 'u@example.com' },
          { uid: 'u', token: { email: 'u@example.com', email_verified: false } }],
        ['the guest session', { uid: 'guest', email: null, isGuest: true }, { uid: 'guest', token: {} }],
        ['the kiosk session', { uid: 'kiosk', email: null, isKiosk: true }, { uid: 'kiosk', token: {} }],
        ['a user with an empty e-mail', { uid: 'u', email: '' }, { uid: 'u', token: {} }],
      ])('presents %s as the client SDK would', (_, actor, override) => {
        expect(authOverrideFor(actor)).toEqual(override);
      });
    });

    describe('reads', () => {
      it('finds a stored movement or null', async () => {
        const db = fakeDb({ 'departures/k1': { immatriculation: 'HBABC' } });
        const repository = createRtdbMovementRepository({ db: () => db, rest: {} });

        expect(await repository.findMovement('departure', 'k1')).toEqual({ immatriculation: 'HBABC' });
        expect(await repository.findMovement('arrival', 'k1')).toBeNull();
        expect(db.ref.mock.calls.map(([path]) => path)).toEqual(['departures/k1', 'arrivals/k1']);
      });

      it('loads the settings of a movement write', async () => {
        const db = fakeDb({
          'settings/lockDate': 1700000000000,
          'settings/customsDeclarationApp/baseUrl': 'https://customs.example.com/',
        });
        const repository = createRtdbMovementRepository({ db: () => db, rest: {} });

        expect(await repository.loadWriteSettings()).toEqual({
          lockDate: 1700000000000,
          lockDateIso: null,
          customsBaseUrl: 'https://customs.example.com/',
        });
      });

      it('rejects unknown movement types', async () => {
        const repository = createRtdbMovementRepository({ db: () => fakeDb({}), rest: {} });

        await expect(repository.findMovement('departures', 'k1')).rejects.toThrow(TypeError);
      });
    });

    describe('writes', () => {
      it('pushes a new movement as the actor', async () => {
        const rest = { write: jest.fn(async () => ({ name: '-Nnew' })) };
        const repository = createRtdbMovementRepository({ db: () => fakeDb({}), rest });

        expect(await repository.createMovement('arrival', { a: 1 }, PILOT)).toBe('-Nnew');
        expect(rest.write).toHaveBeenCalledWith('POST', 'arrivals', { a: 1 }, PILOT_AUTH);
      });

      it('fails when the push answer has no key', async () => {
        const rest = { write: jest.fn(async () => null) };
        const repository = createRtdbMovementRepository({ db: () => fakeDb({}), rest });

        await expect(repository.createMovement('arrival', {}, PILOT)).rejects.toThrow('without the new key');
      });

      it('updates a movement as the actor', async () => {
        const rest = { write: jest.fn(async () => null) };
        const repository = createRtdbMovementRepository({ db: () => fakeDb({}), rest });

        await repository.updateMovement('departure', 'k1', { remarks: null }, { uid: 'guest', email: null });

        expect(rest.write).toHaveBeenCalledWith(
          'PATCH', 'departures/k1', { remarks: null }, { uid: 'guest', token: {} });
      });

      it('passes write failures on', async () => {
        const failure = new Error('denied');
        const rest = { write: jest.fn(async () => { throw failure; }) };
        const repository = createRtdbMovementRepository({ db: () => fakeDb({}), rest });

        await expect(repository.updateMovement('departure', 'k1', {}, PILOT)).rejects.toBe(failure);
      });
    });

    describe('movement lists', () => {
      const loginCaller = (sub, email) => ({
        uid: `login:${sub}`, email, emailVerified: true, isAdmin: false, scopes: ['movements:read'],
      });
      const LOGIN_PILOT = loginCaller('sub-1', 'pilot@example.com');
      const LOGIN_ADMIN = loginCaller('sub-2', 'admin@example.com');
      const LOGIN_FLUGLEITER = loginCaller('sub-3', 'flugleiter@lspl.ch');

      // Firebase users of the app by e-mail.
      function fakeAuth(users) {
        return {
          getUserByEmail: jest.fn(async email => {
            if (!users[email]) {
              const error = new Error('no user');
              error.code = 'auth/user-not-found';
              throw error;
            }
            return { emailVerified: true, disabled: false, ...users[email] };
          }),
        };
      }

      const reader = (data, users = {}) => createRtdbMovementRepository({
        db: () => fakeDb(data), auth: () => fakeAuth(users), rest: {},
      });

      it('loads the /admins entry and the read access list entry of a Firebase actor', async () => {
        const repository = reader({
          'admins/admin-uid': true,
          '/settings/readAccess/safety%2Eofficer@example%2Ecom': true,
        });
        const officer = { uid: 'officer-uid', email: 'Safety.Officer@example.com', emailVerified: true };

        expect(await repository.loadReaderFacts({ uid: 'admin-uid', email: 'admin@example.com', isAdmin: true }))
          .toEqual({ appUid: 'admin-uid', admin: true, onReadAccessList: false });
        expect(await repository.loadReaderFacts(officer))
          .toEqual({ appUid: 'officer-uid', admin: false, onReadAccessList: true });
        expect(await repository.loadReaderFacts(PILOT)).toEqual({ appUid: 'pilot-uid', admin: false, onReadAccessList: false });
        expect(await repository.loadReaderFacts({ uid: 'phone-uid', email: null }))
          .toEqual({ appUid: 'phone-uid', admin: false, onReadAccessList: false });
      });

      it('reports the list entry as it is; whether it counts is for the domain', async () => {
        const repository = reader({ '/settings/readAccess/pilot@example%2Ecom': true });

        expect(await repository.loadReaderFacts({ ...PILOT, emailVerified: false }))
          .toEqual({ appUid: 'pilot-uid', admin: false, onReadAccessList: true });
      });

      it('takes the app user with the same verified e-mail for a login caller', async () => {
        const repository = reader({ 'admins/admin-uid': true }, {
          'admin@example.com': { uid: 'admin-uid' },
          'pilot@example.com': { uid: 'pilot-uid' },
        });

        expect(await repository.loadReaderFacts(LOGIN_ADMIN)).toEqual({ appUid: 'admin-uid', admin: true, onReadAccessList: false });
        expect(await repository.loadReaderFacts(LOGIN_PILOT)).toEqual({ appUid: 'pilot-uid', admin: false, onReadAccessList: false });
      });

      it('finds a login caller on the read access list without an app user', async () => {
        const repository = reader({ '/settings/readAccess/flugleiter@lspl%2Ech': true });

        expect(await repository.loadReaderFacts(LOGIN_FLUGLEITER))
          .toEqual({ appUid: null, admin: false, onReadAccessList: true });
      });

      it.each([
        ['no app user', {}],
        ['an unverified app user', { 'admin@example.com': { uid: 'admin-uid', emailVerified: false } }],
        ['a disabled app user', { 'admin@example.com': { uid: 'admin-uid', disabled: true } }],
        // the shared sessions' users can carry an address their sessions set
        ['the address of the guest user', { 'admin@example.com': { uid: 'guest' } }],
        ['the address of the kiosk user', { 'admin@example.com': { uid: 'kiosk' } }],
      ])('finds no app user for a login caller with %s', async (_, users) => {
        const repository = reader({ 'admins/admin-uid': true }, users);

        expect(await repository.loadReaderFacts(LOGIN_ADMIN)).toEqual({ appUid: null, admin: false, onReadAccessList: false });
      });

      it('passes other failures of the user lookup on', async () => {
        const failure = Object.assign(new Error('quota'), { code: 'auth/quota-exceeded' });
        const repository = createRtdbMovementRepository({
          db: () => fakeDb({}), auth: () => ({ getUserByEmail: async () => { throw failure; } }), rest: {},
        });

        await expect(repository.loadReaderFacts(LOGIN_ADMIN)).rejects.toBe(failure);
      });

      it('passes failures of the read access lookup on', async () => {
        const failure = new Error('database down');
        const repository = createRtdbMovementRepository({
          db: () => ({ ref: () => ({ once: async () => { throw failure; } }) }), rest: {},
        });

        await expect(repository.loadReaderFacts(PILOT)).rejects.toBe(failure);
      });

      it('queries the owner\'s index or the timestamp, as the caller, newest first', async () => {
        const rest = {
          read: jest.fn(async () => ({
            older: { negativeTimestamp: -2000 },
            newer: { negativeTimestamp: -3000 },
            broken: 'x',
          })),
        };
        const repository = createRtdbMovementRepository({ db: () => fakeDb({}), rest });
        const caller = { uid: 'login:sub-1', email: 'pilot@example.com', emailVerified: true };
        const override = { uid: 'login:sub-1', token: { email: 'pilot@example.com', email_verified: true } };

        const own = await repository.listMovements('arrival', { fromMs: 1000, toMs: 5000, owner: 'pilot@example.com', limit: 11 }, caller);
        await repository.listMovements('departure', { fromMs: 1000, toMs: 5000, owner: null, limit: 11 }, caller);

        expect(own.map(([key]) => key)).toEqual(['newer', 'older']);
        expect(rest.read).toHaveBeenNthCalledWith(1, 'arrivals', {
          orderBy: 'createdBy_orderKey',
          startAt: 'pilot@example.com_9999999994999',
          endAt: 'pilot@example.com_9999999998999',
          limitToFirst: 11,
        }, override);
        expect(rest.read).toHaveBeenNthCalledWith(2, 'departures', {
          orderBy: 'negativeTimestamp', startAt: -5000, endAt: -1000, limitToFirst: 11,
        }, override);
      });

      it('answers an empty list for no result', async () => {
        const repository = createRtdbMovementRepository({ db: () => fakeDb({}), rest: { read: async () => null } });

        expect(await repository.listMovements('arrival', { fromMs: 0, toMs: 1, owner: null, limit: 1 }, { uid: 'u', email: null })).toEqual([]);
      });
    });

    describe('movements of a period (counterpart check)', () => {
      // A query of the Admin SDK that records how it was built.
      function queryDb(value) {
        const calls = [];
        const query = {
          orderByChild: jest.fn(child => { calls.push(['orderByChild', child]); return query; }),
          startAt: jest.fn(at => { calls.push(['startAt', at]); return query; }),
          endAt: jest.fn(at => { calls.push(['endAt', at]); return query; }),
          once: jest.fn(async () => ({ val: () => value })),
        };
        return { calls, db: { ref: jest.fn(() => query) } };
      }

      it('reads every movement of the period through the dateTime index, with the server\'s rights', async () => {
        const { calls, db } = queryDb({
          a1: { dateTime: '2026-11-20T09:00:00.000Z', createdBy: 'staff@example.com' },
          broken: 'x',
          empty: null,
        });
        const rest = { read: jest.fn() };
        const repository = createRtdbMovementRepository({ db: () => db, rest });

        const entries = await repository.loadMovementsOfPeriod('arrival', {
          fromMs: Date.parse('2026-11-20T08:00:00.000Z'), toMs: Date.parse('2026-11-20T12:00:00.000Z'),
        });

        expect(entries).toEqual([['a1', { dateTime: '2026-11-20T09:00:00.000Z', createdBy: 'staff@example.com' }]]);
        expect(db.ref).toHaveBeenCalledWith('arrivals');
        expect(calls).toEqual([
          ['orderByChild', 'dateTime'],
          ['startAt', '2026-11-20T08:00:00.000Z'],
          ['endAt', '2026-11-20T12:00:00.000Z'],
        ]);
        expect(rest.read).not.toHaveBeenCalled();
      });

      it('answers an empty list for no result and rejects unknown types', async () => {
        const repository = createRtdbMovementRepository({ db: () => queryDb(null).db, rest: {} });

        expect(await repository.loadMovementsOfPeriod('departure', { fromMs: 0, toMs: 1 })).toEqual([]);
        await expect(repository.loadMovementsOfPeriod('departures', { fromMs: 0, toMs: 1 })).rejects.toThrow(TypeError);
      });
    });

    describe('one movement', () => {
      const CALLER = { uid: 'pilot-uid', email: 'pilot@example.com', emailVerified: true };

      it('reads it as the caller', async () => {
        const rest = { read: jest.fn(async () => ({ dateTime: '2026-11-20T09:15:00.000Z' })) };
        const repository = createRtdbMovementRepository({ db: () => fakeDb({}), rest });

        expect(await repository.readMovement('arrival', 'a1', CALLER)).toEqual({ dateTime: '2026-11-20T09:15:00.000Z' });
        expect(rest.read).toHaveBeenCalledWith('arrivals/a1', null, PILOT_AUTH);
      });

      it('answers null for none and for what the rules deny, and passes other failures on', async () => {
        const { RulesRejectedError } = require('./databaseRest');
        const failure = new Error('network');
        const rest = {
          read: jest.fn(async path => {
            if (path === 'arrivals/denied') {
              throw new RulesRejectedError(path, 'read');
            }
            if (path === 'arrivals/broken') {
              throw failure;
            }
            return null;
          }),
        };
        const repository = createRtdbMovementRepository({ db: () => fakeDb({}), rest });

        expect(await repository.readMovement('arrival', 'gone', CALLER)).toBeNull();
        expect(await repository.readMovement('arrival', 'denied', CALLER)).toBeNull();
        await expect(repository.readMovement('arrival', 'broken', CALLER)).rejects.toBe(failure);
        await expect(repository.readMovement('landing', 'a1', CALLER)).rejects.toThrow(TypeError);
      });
    });

    describe('associated movements', () => {
      const CALLER = { uid: 'pilot-uid', email: 'pilot@example.com', emailVerified: true };

      it('queries the key range of the associations per type, as the caller', async () => {
        const rest = {
          read: jest.fn(async (path) => (path === 'movementAssociations/departures'
            ? { d1: { type: 'arrival', key: 'a1' }, dX: { type: 'none' }, d3: { type: 'none' } }
            : { a1: { type: 'departure', key: 'd1' } })),
        };
        const repository = createRtdbMovementRepository({ db: () => fakeDb({}), rest });

        const associations = await repository.loadMovementAssociations(
          [{ type: 'departure', key: 'd3' }, { type: 'departure', key: 'd1' }, { type: 'arrival', key: 'a1' }], CALLER);

        expect(associations).toEqual(new Map([
          ['departure/d1', { type: 'arrival', key: 'a1' }],
          ['departure/d3', { type: 'none' }],
          ['arrival/a1', { type: 'departure', key: 'd1' }],
        ]));
        expect(rest.read).toHaveBeenCalledTimes(2);
        expect(rest.read).toHaveBeenCalledWith('movementAssociations/departures',
          { orderBy: '$key', startAt: 'd1', endAt: 'd3', limitToFirst: 1000 }, PILOT_AUTH);
        expect(rest.read).toHaveBeenCalledWith('movementAssociations/arrivals',
          { orderBy: '$key', startAt: 'a1', endAt: 'a1', limitToFirst: 1000 }, PILOT_AUTH);
      });

      it('reads what the range did not return one by one, leaving out what is not stored or fails', async () => {
        const rest = {
          read: jest.fn(async (path) => {
            if (path === 'movementAssociations/departures') {
              return { d1: { type: 'none' } };
            }
            if (path === 'movementAssociations/departures/d2') {
              return { type: 'arrival', key: 'a9' };
            }
            if (path === 'movementAssociations/departures/d3') {
              return null;
            }
            throw new Error('network');
          }),
        };
        const repository = createRtdbMovementRepository({ db: () => fakeDb({}), rest });
        const refs = ['d1', 'd2', 'd3', 'd4'].map(key => ({ type: 'departure', key }));

        const associations = await repository.loadMovementAssociations([...refs, { type: 'departure', key: '../x' }], CALLER);

        expect(associations).toEqual(new Map([
          ['departure/d1', { type: 'none' }],
          ['departure/d2', { type: 'arrival', key: 'a9' }],
        ]));
        expect(rest.read).toHaveBeenCalledTimes(4);
      });

      it('falls back to single reads when the range query fails', async () => {
        const rest = {
          read: jest.fn(async (path) => {
            if (path === 'movementAssociations/arrivals') {
              throw new Error('timeout');
            }
            return { type: 'none' };
          }),
        };
        const repository = createRtdbMovementRepository({ db: () => fakeDb({}), rest });

        const associations = await repository.loadMovementAssociations([{ type: 'arrival', key: 'a1' }], CALLER);

        expect(associations).toEqual(new Map([['arrival/a1', { type: 'none' }]]));
        expect(rest.read).toHaveBeenLastCalledWith('movementAssociations/arrivals/a1', null, PILOT_AUTH);
      });

      it('reads only the createdBy of each associated movement, as the caller', async () => {
        const rest = { read: jest.fn(async path => (path === 'arrivals/a1/createdBy' ? 'pilot@example.com' : null)) };
        const repository = createRtdbMovementRepository({ db: () => fakeDb({}), rest });

        const owners = await repository.findMovementOwners(
          [{ type: 'arrival', key: 'a1' }, { type: 'departure', key: 'gone' }], CALLER);

        expect(owners).toEqual(new Map([['arrival/a1', 'pilot@example.com']]));
        expect(rest.read).toHaveBeenCalledWith('arrivals/a1/createdBy', null, PILOT_AUTH);
        expect(rest.read).toHaveBeenCalledWith('departures/gone/createdBy', null, PILOT_AUTH);
      });

      it('leaves out what the rules deny or what fails to read', async () => {
        const { RulesRejectedError } = require('./databaseRest');
        const rest = {
          read: jest.fn(async path => {
            if (path.startsWith('arrivals/denied')) {
              throw new RulesRejectedError(path, 'read');
            }
            throw new Error('network');
          }),
        };
        const repository = createRtdbMovementRepository({ db: () => fakeDb({}), rest });

        const owners = await repository.findMovementOwners(
          [{ type: 'arrival', key: 'denied' }, { type: 'departure', key: 'broken' }], CALLER);

        expect(owners.size).toBe(0);
      });

      it('never reads a key that is no push key, and bounds parallel reads', async () => {
        let running = 0;
        let most = 0;
        const rest = {
          read: jest.fn(async () => {
            running += 1;
            most = Math.max(most, running);
            await new Promise(resolve => setImmediate(resolve));
            running -= 1;
            return 'other@example.com';
          }),
        };
        const repository = createRtdbMovementRepository({ db: () => fakeDb({}), rest });
        const refs = Array.from({ length: 25 }, (_, i) => ({ type: 'arrival', key: `k${i}` }));

        const owners = await repository.findMovementOwners([...refs, { type: 'arrival', key: '../admins' }], CALLER);

        expect(owners.size).toBe(25);
        expect(rest.read).toHaveBeenCalledTimes(25);
        expect(most).toBeLessThanOrEqual(10);
      });
    });

    describe('loadBasedAircraft', () => {
      it('gives the club and home-base aircraft, with the Admin SDK', async () => {
        const repository = createRtdbMovementRepository({
          db: () => fakeDb({
            'settings/aircrafts/club': { HBKOF: true, HBOLD: false },
            'settings/aircrafts/homeBase': { HBPIV: true },
          }),
          rest: {},
        });

        expect(await repository.loadBasedAircraft()).toEqual(new Set(['HBKOF', 'HBPIV']));
      });

      it('gives none without settings', async () => {
        const repository = createRtdbMovementRepository({ db: () => fakeDb({}), rest: {} });

        expect(await repository.loadBasedAircraft()).toEqual(new Set());
      });
    });

    describe('findMovementTimes', () => {
      it('reads the times with the Admin SDK, whoever created the movements', async () => {
        const db = fakeDb({ 'arrivals/a1/negativeTimestamp': -1700000000000, 'departures/d1/negativeTimestamp': 'x' });
        const rest = { read: jest.fn() };
        const repository = createRtdbMovementRepository({ db: () => db, rest });

        const times = await repository.findMovementTimes([
          { type: 'arrival', key: 'a1' }, { type: 'departure', key: 'd1' }, { type: 'arrival', key: 'gone' },
        ]);

        expect(times).toEqual(new Map([['arrival/a1', 1700000000000]]));
        expect(db.ref).toHaveBeenCalledWith('arrivals/a1/negativeTimestamp');
        expect(rest.read).not.toHaveBeenCalled();
      });

      it('leaves out what fails to read, never reads a key that is no push key, and bounds parallel reads', async () => {
        let running = 0;
        let most = 0;
        const db = {
          ref: jest.fn(path => ({
            once: async () => {
              running += 1;
              most = Math.max(most, running);
              await new Promise(resolve => setImmediate(resolve));
              running -= 1;
              if (path.startsWith('departures/broken')) {
                throw new Error('network');
              }
              return { val: () => -1700000000000 };
            },
          })),
        };
        const repository = createRtdbMovementRepository({ db: () => db, rest: {} });
        const refs = Array.from({ length: 25 }, (_, i) => ({ type: 'arrival', key: `k${i}` }));

        const times = await repository.findMovementTimes([
          ...refs, { type: 'departure', key: 'broken' }, { type: 'arrival', key: '../admins' }, { type: 'x', key: 'k' },
        ]);

        expect(times.size).toBe(25);
        expect(db.ref).toHaveBeenCalledTimes(26);
        expect(most).toBeLessThanOrEqual(10);
      });
    });

    describe('payments', () => {
      it('loads the invoice recipients of the actor and whether the aircraft is home-based', async () => {
        const repository = createRtdbMovementRepository({
          db: () => fakeDb({
            '/settings/invoiceRecipients': [{ name: 'Fluggruppe A', emails: ['pilot@example.com'] }, { name: 'Firma B', emails: ['x@example.com'] }],
            'settings/aircrafts/club': { HBKOF: true },
            'settings/aircrafts/homeBase': { HBPIV: true },
          }),
          rest: {},
        });

        expect(await repository.loadPaymentFacts(PILOT, { immatriculation: 'HBPIV' }))
          .toEqual({ invoiceRecipientNames: ['Fluggruppe A'], isHomeBase: true });
        expect(await repository.loadPaymentFacts({ uid: 'guest', email: null }, { immatriculation: 'HBXYZ' }))
          .toEqual({ invoiceRecipientNames: [], isHomeBase: false });
      });

      it('pushes the card payment as the actor', async () => {
        const rest = { write: jest.fn(async () => ({ name: '-Npay1' })) };
        const repository = createRtdbMovementRepository({ db: () => fakeDb({}), rest });

        expect(await repository.createCardPayment({ amount: 3000 }, PILOT)).toBe('-Npay1');
        expect(rest.write).toHaveBeenCalledWith('POST', 'card-payments', { amount: 3000 }, PILOT_AUTH);
      });

      it('waits for the checkout URL or a failure of the payment service', async () => {
        const answers = [{ status: 'pending' }, { status: 'pending', data: 'https://pay.example.com/c/1' }];
        const db = { ref: jest.fn(() => ({ once: async () => ({ val: () => answers.shift() ?? null }) })) };
        const sleep = jest.fn(async () => undefined);
        const repository = createRtdbMovementRepository({ db: () => db, rest: {}, sleep });

        expect(await repository.waitForCheckout('-Npay1')).toEqual({ url: 'https://pay.example.com/c/1' });
        expect(db.ref).toHaveBeenCalledWith('card-payments/-Npay1');
        expect(sleep).toHaveBeenCalledTimes(1);

        const failing = createRtdbMovementRepository({ db: () => fakeDb({ 'card-payments/p2': { status: 'failure' } }), rest: {}, sleep });
        expect(await failing.waitForCheckout('p2')).toEqual({ failed: true });
        const silent = createRtdbMovementRepository({ db: () => fakeDb({}), rest: {}, sleep });
        expect(await silent.waitForCheckout('p3', { timeoutMs: 1000, intervalMs: 500 })).toEqual({ pending: true });
      });
    });
  });
});
