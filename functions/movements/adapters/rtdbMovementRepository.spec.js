/** @jest-environment node */
'use strict';

jest.mock('firebase-admin/app', () => ({ getApp: jest.fn() }));
jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }));

const { FeeNotComputableError } = require('../../fees');
const { createRtdbMovementRepository, authOverrideFor } = require('./rtdbMovementRepository');
const { recordingDb, children, chainOf } = require('./testing/recordingDb');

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
    // The table of cases is in authOverride.spec.js.
    it('presents the caller to the rules with authOverride.js', () => {
      expect(authOverrideFor).toBe(require('./authOverride').authOverrideFor);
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

      it.each([
        ['with a slash', 'a/b'],
        ['with a dot', 'a.b'],
        ['walking up the tree', '-x/../y'],
        ['empty', ''],
        ['of 129 characters', 'k'.repeat(129)],
        ['with a hash', 'a#b'],
        ['not a string', 42],
        ['null', null],
      ])('re-validates the key: never reads a key %s', async (label, key) => {
        const db = fakeDb({});
        const repository = createRtdbMovementRepository({ db: () => db, rest: {} });

        await expect(repository.findMovement('departure', key)).rejects.toThrow(TypeError);
        expect(db.ref).not.toHaveBeenCalled();
      });

      it('reads a key of 128 characters', async () => {
        const db = fakeDb({});
        const repository = createRtdbMovementRepository({ db: () => db, rest: {} });
        const key = `-${'A'.repeat(126)}_`;

        expect(await repository.findMovement('arrival', key)).toBeNull();
        expect(db.ref).toHaveBeenCalledWith(`arrivals/${key}`);
      });
    });

    describe('deleteMovementIf', () => {
      const OK = { ok: true };
      const LOCKED = { ok: false, code: 'failed-precondition', reason: 'movement-locked' };
      const NOT_FOUND = { ok: false, code: 'not-found', reason: 'not-found' };

      // Like the Admin SDK: calls the update with null first (nothing
      // cached), then with each stored value it sees; commits unless the
      // last update returned undefined. `committed` overrides the outcome.
      // test/rules/movementDelete.rules.js checks this, and that no attempt
      // reaches the local cache, on firebase-admin against the emulator.
      function transactionDb({ values = [], committed, failure } = {}) {
        const results = [];
        const transaction = jest.fn(async update => {
          if (failure) {
            throw failure;
          }
          [null, ...values].forEach((value, index) => {
            if (index === 0 || value !== null) {
              results.push(update(value));
            }
          });
          const last = results[results.length - 1];
          return {
            committed: committed !== undefined ? committed : last !== undefined,
            snapshot: { val: () => (last === undefined ? values[values.length - 1] ?? null : last) },
          };
        });
        return { db: { ref: jest.fn(() => ({ transaction })) }, transaction, results };
      }

      const repositoryOn = db => createRtdbMovementRepository({ db: () => db, rest: {} });

      it('removes the movement when the decision allows it', async () => {
        const stored = { createdBy: 'pilot@example.com' };
        const { db, results } = transactionDb({ values: [stored] });
        const decide = jest.fn(value => (value === null ? NOT_FOUND : OK));

        expect(await repositoryOn(db).deleteMovementIf('departure', 'k1', decide)).toEqual(OK);
        expect(db.ref).toHaveBeenCalledTimes(1);
        expect(db.ref).toHaveBeenCalledWith('departures/k1');
        expect(decide.mock.calls).toEqual([[null], [stored]]);
        expect(results[results.length - 1]).toBeNull();
      });

      it('uses the arrivals path for arrivals', async () => {
        const { db } = transactionDb({ values: [{ a: 1 }] });

        await repositoryOn(db).deleteMovementIf('arrival', 'a1', value => (value === null ? NOT_FOUND : OK));
        expect(db.ref).toHaveBeenCalledWith('arrivals/a1');
      });

      it('aborts and resolves the refusal when the decision refuses', async () => {
        const stored = { createdBy: 'pilot@example.com' };
        const { db, results } = transactionDb({ values: [stored] });
        const decide = jest.fn(value => (value === null ? NOT_FOUND : LOCKED));

        expect(await repositoryOn(db).deleteMovementIf('departure', 'k1', decide)).toEqual(LOCKED);
        expect(results[results.length - 1]).toBeUndefined();
      });

      it('commits the no-op and resolves the decision on nothing when nothing is stored', async () => {
        const { db, results } = transactionDb();
        const decide = jest.fn(() => NOT_FOUND);

        expect(await repositoryOn(db).deleteMovementIf('departure', 'k1', decide)).toEqual(NOT_FOUND);
        expect(decide.mock.calls).toEqual([[null]]);
        expect(results).toEqual([null]);
      });

      it('rejects when an allowed delete was not committed', async () => {
        const { db } = transactionDb({ values: [{ a: 1 }], committed: false });

        await expect(repositoryOn(db).deleteMovementIf('departure', 'k1', value => (value === null ? NOT_FOUND : OK)))
          .rejects.toThrow('Movement delete was not committed');
      });

      it('decides on the last value the transaction saw (the value changed between attempts)', async () => {
        const allowed = { createdBy: 'pilot@example.com', dateTime: '2026-06-16T10:00:00.000Z' };
        const locked = { createdBy: 'pilot@example.com', dateTime: '2026-05-20T10:00:00.000Z' };
        const { db, results } = transactionDb({ values: [allowed, locked] });
        const decide = jest.fn(value => {
          if (value === null) {
            return NOT_FOUND;
          }
          return value === allowed ? OK : LOCKED;
        });

        expect(await repositoryOn(db).deleteMovementIf('departure', 'k1', decide)).toEqual(LOCKED);
        expect(decide.mock.calls).toEqual([[null], [allowed], [locked]]);
        expect(results).toEqual([null, null, undefined]);
      });

      // With the SDK default (applyLocally true) the null-first guess, a
      // removal, would be shown to every other read of the movement in this
      // instance until the server answers, also when the delete is refused:
      // the owner's GET, PATCH, payment and customs form would get 404
      // meanwhile, and anyone who knows the key could keep it that way.
      it.each([
        ['a refused', LOCKED],
        ['an allowed', OK],
      ])('runs %s delete without applying it to the local cache first', async (label, decision) => {
        const { db, transaction } = transactionDb({ values: [{ a: 1 }] });

        await repositoryOn(db).deleteMovementIf('departure', 'k1', value => (value === null ? NOT_FOUND : decision));
        expect(transaction).toHaveBeenCalledTimes(1);
        expect(transaction).toHaveBeenCalledWith(expect.any(Function), undefined, false);
      });

      it('passes a failing transaction on', async () => {
        const { db } = transactionDb({ failure: new Error('transaction failed') });

        await expect(repositoryOn(db).deleteMovementIf('departure', 'k1', () => OK)).rejects.toThrow('transaction failed');
      });

      it.each([
        ['a/b'], ['a.b'], [''], ['k'.repeat(129)], [7], [undefined],
      ])('never touches the database for the key %p', async key => {
        const { db, transaction } = transactionDb({ values: [{ a: 1 }] });
        const decide = jest.fn(() => OK);

        await expect(repositoryOn(db).deleteMovementIf('departure', key, decide)).rejects.toThrow(TypeError);
        expect(db.ref).not.toHaveBeenCalled();
        expect(transaction).not.toHaveBeenCalled();
        expect(decide).not.toHaveBeenCalled();
      });

      it('rejects unknown movement types without a transaction', async () => {
        const { db, transaction } = transactionDb({ values: [{ a: 1 }] });

        await expect(repositoryOn(db).deleteMovementIf('departures', 'k1', () => OK)).rejects.toThrow(TypeError);
        expect(transaction).not.toHaveBeenCalled();
      });
    });

    describe('recordPaymentMethodIf', () => {
      const KEY = '-Nabc123_XYZ-def4567';
      const NOT_FOUND = { ok: false, code: 'not-found', reason: 'not-found' };
      const PAID = { ok: false, code: 'failed-precondition', reason: 'already-paid' };
      const allow = paymentMethod => ({ ok: true, paymentMethod, method: paymentMethod.method, payment: { due: true } });

      // As in deleteMovementIf: null first, then each stored value; commits
      // unless the last update returned undefined.
      function transactionDb({ values = [], committed, failure } = {}) {
        const results = [];
        const transaction = jest.fn(async update => {
          if (failure) {
            throw failure;
          }
          [null, ...values].forEach((value, index) => {
            if (index === 0 || value !== null) {
              results.push(update(value));
            }
          });
          const last = results[results.length - 1];
          return {
            committed: committed !== undefined ? committed : last !== undefined,
            snapshot: { val: () => (last === undefined ? values[values.length - 1] ?? null : last) },
          };
        });
        return { db: { ref: jest.fn(() => ({ transaction })) }, transaction, results };
      }

      const repositoryOn = db => createRtdbMovementRepository({ db: () => db, rest: {} });

      it('writes the payment method into the stored arrival and answers the decision with the arrival', async () => {
        const stored = { createdBy: 'pilot@example.com', feeTotalGross: 30, remarks: 'x' };
        const { db, results } = transactionDb({ values: [stored] });
        const decision = allow({ method: 'checkout', status: 'pending' });
        const decide = jest.fn(value => (value === null ? NOT_FOUND : decision));

        expect(await repositoryOn(db).recordPaymentMethodIf(KEY, decide)).toEqual({
          ...decision,
          arrival: { ...stored, paymentMethod: { method: 'checkout', status: 'pending' } },
        });
        expect(db.ref).toHaveBeenCalledTimes(1);
        expect(db.ref).toHaveBeenCalledWith(`arrivals/${KEY}`);
        expect(decide.mock.calls).toEqual([[null], [stored]]);
        expect(results[results.length - 1]).toEqual({ ...stored, paymentMethod: { method: 'checkout', status: 'pending' } });
      });

      it('replaces a stored payment method and leaves every other field as stored', async () => {
        const stored = { createdBy: 'pilot@example.com', feeTotalGross: 30, paymentMethod: { method: 'card', status: 'pending' } };
        const { db, results } = transactionDb({ values: [stored] });

        await repositoryOn(db).recordPaymentMethodIf(KEY, value => (value === null ? NOT_FOUND : allow({ method: 'cash' })));
        expect(results[results.length - 1]).toEqual({ createdBy: 'pilot@example.com', feeTotalGross: 30, paymentMethod: { method: 'cash' } });
      });

      it('aborts and resolves the refusal when the decision refuses', async () => {
        const { db, results } = transactionDb({ values: [{ a: 1 }] });

        expect(await repositoryOn(db).recordPaymentMethodIf(KEY, value => (value === null ? NOT_FOUND : PAID))).toEqual(PAID);
        expect(results[results.length - 1]).toBeUndefined();
      });

      it('commits the no-op and resolves the decision on nothing when nothing is stored', async () => {
        const { db, results } = transactionDb();
        const decide = jest.fn(() => NOT_FOUND);

        expect(await repositoryOn(db).recordPaymentMethodIf(KEY, decide)).toEqual(NOT_FOUND);
        expect(decide.mock.calls).toEqual([[null]]);
        expect(results).toEqual([null]);
      });

      it('rejects when an allowed record was not committed', async () => {
        const { db } = transactionDb({ values: [{ a: 1 }], committed: false });

        await expect(repositoryOn(db).recordPaymentMethodIf(KEY, value => (value === null ? NOT_FOUND : allow({ method: 'cash' }))))
          .rejects.toThrow('Payment method was not committed');
      });

      it('decides on the last value the transaction saw (the value changed between attempts)', async () => {
        const open = { createdBy: 'pilot@example.com' };
        const paid = { createdBy: 'pilot@example.com', paymentMethod: { method: 'checkout', status: 'completed' } };
        const { db, results } = transactionDb({ values: [open, paid] });
        const decide = jest.fn(value => {
          if (value === null) {
            return NOT_FOUND;
          }
          return value === open ? allow({ method: 'cash' }) : PAID;
        });

        expect(await repositoryOn(db).recordPaymentMethodIf(KEY, decide)).toEqual(PAID);
        expect(decide.mock.calls).toEqual([[null], [open], [paid]]);
        expect(results[results.length - 1]).toBeUndefined();
      });

      it('runs without applying attempts to the local cache first', async () => {
        const { db, transaction } = transactionDb({ values: [{ a: 1 }] });

        await repositoryOn(db).recordPaymentMethodIf(KEY, value => (value === null ? NOT_FOUND : allow({ method: 'cash' })));
        expect(transaction).toHaveBeenCalledTimes(1);
        expect(transaction).toHaveBeenCalledWith(expect.any(Function), undefined, false);
      });

      it('passes a failing transaction on', async () => {
        const { db } = transactionDb({ failure: new Error('transaction failed') });

        await expect(repositoryOn(db).recordPaymentMethodIf(KEY, () => allow({ method: 'cash' }))).rejects.toThrow('transaction failed');
      });

      it.each([
        ['a/b'], ['a.b'], [''], ['k'.repeat(129)], [7], [undefined],
      ])('never touches the database for the key %p', async key => {
        const { db, transaction } = transactionDb({ values: [{ a: 1 }] });
        const decide = jest.fn(() => allow({ method: 'cash' }));

        await expect(repositoryOn(db).recordPaymentMethodIf(key, decide)).rejects.toThrow(TypeError);
        expect(db.ref).not.toHaveBeenCalled();
        expect(transaction).not.toHaveBeenCalled();
        expect(decide).not.toHaveBeenCalled();
      });

      it('no longer writes card payments or waits for them (the card payment store does)', () => {
        const repository = createRtdbMovementRepository({ db: () => ({}), rest: {} });
        expect(repository.createCardPayment).toBeUndefined();
        expect(repository.waitForCheckout).toBeUndefined();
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

      describe('loadLoginAdmin', () => {
        it('reads the admin flag of the app\'s UI at /logins/<uid>/admin, exactly true', async () => {
          const data = { 'logins/admin-uid/admin': true, 'logins/pilot-uid/admin': 'true', 'logins/other-uid/admin': 1 };
          const repository = reader(data);

          expect(await repository.loadLoginAdmin({ uid: 'admin-uid', email: null })).toBe(true);
          expect(await repository.loadLoginAdmin(PILOT)).toBe(false);
          expect(await repository.loadLoginAdmin({ uid: 'other-uid', email: null })).toBe(false);
          expect(await repository.loadLoginAdmin({ uid: 'none-uid', email: null })).toBe(false);
        });

        it.each([
          ['a token of the central login', LOGIN_ADMIN],
          ['a uid with a path character', { uid: 'a/b', email: null }],
          ['a uid with a dot', { uid: 'a.b', email: null }],
          ['no uid', { email: null }],
          ['an empty uid', { uid: '', email: null }],
        ])('answers false for %s without reading', async (_, actor) => {
          const db = fakeDb({ 'logins/a/b/admin': true });
          const repository = createRtdbMovementRepository({ db: () => db, rest: {} });

          expect(await repository.loadLoginAdmin(actor)).toBe(false);
          expect(db.ref).not.toHaveBeenCalled();
        });

        it('passes failures on', async () => {
          const failure = new Error('database down');
          const repository = createRtdbMovementRepository({
            db: () => ({ ref: () => ({ once: async () => { throw failure; } }) }), rest: {},
          });

          await expect(repository.loadLoginAdmin(PILOT)).rejects.toBe(failure);
        });
      });

      // The reads of the central login's movement API (I3b-2): with the
      // Admin SDK, as the server, so the rules no longer filter them; the
      // use case is the only gate (application/listMovements.js). No caller
      // is taken, none is presented to the database.
      const QUERY_EVENTS = ['value', 'get'];
      const noRestRead = () => ({
        read: jest.fn(async () => { throw new Error('read through the REST API as the caller'); }),
        write: jest.fn(),
      });

      it('queries the owner\'s index or the timestamp with the Admin SDK, newest first, without a caller', async () => {
        const fake = recordingDb(() => children([
          ['older', { negativeTimestamp: -2000, createdBy: 'pilot@example.com' }],
          ['newer', { negativeTimestamp: -3000, createdBy: 'pilot@example.com' }],
          ['broken', 'x'],
          ['empty', null],
        ]));
        const rest = noRestRead();
        const repository = createRtdbMovementRepository({ db: () => fake.db, rest });

        const own = await repository.listMovements('arrival', { fromMs: 1000, toMs: 5000, owner: 'pilot@example.com', limit: 11 });
        const all = await repository.listMovements('departure', { fromMs: 1000, toMs: 5000, owner: null, limit: 11 });

        expect(own.map(([key]) => key)).toEqual(['newer', 'older']);
        expect(all.map(([key]) => key)).toEqual(['newer', 'older']);
        expect(fake.queries.map(entry => [entry.path, chainOf(entry)])).toEqual([
          ['arrivals', {
            orderByChild: ['createdBy_orderKey'],
            startAt: ['pilot@example.com_9999999994999'],
            endAt: ['pilot@example.com_9999999998999'],
            limitToFirst: [11],
          }],
          ['departures', { orderByChild: ['negativeTimestamp'], startAt: [-5000], endAt: [-1000], limitToFirst: [11] }],
        ]);
        fake.queries.forEach(entry => expect(QUERY_EVENTS).toContain(entry.event));
        expect(fake.writes).toEqual([]);
        expect(rest.read).not.toHaveBeenCalled();
        expect(rest.write).not.toHaveBeenCalled();
      });

      // The query bounds are the owner's order keys; another address can
      // share their prefix. The adapter hands over what the query gives,
      // the use case checks each row's createdBy.
      it('hands over every row of the owner\'s range, also those of another creator', async () => {
        const foreign = 'pilot@example.com_99999999950';
        const fake = recordingDb(() => children([
          ['mine', { negativeTimestamp: -3000, createdBy: 'pilot@example.com' }],
          ['prefix', { negativeTimestamp: -4000, createdBy: foreign }],
        ]));
        const repository = createRtdbMovementRepository({ db: () => fake.db, rest: noRestRead() });

        const rows = await repository.listMovements('departure', { fromMs: 1000, toMs: 5000, owner: 'pilot@example.com', limit: 5 });

        expect(rows).toEqual([
          ['prefix', { negativeTimestamp: -4000, createdBy: foreign }],
          ['mine', { negativeTimestamp: -3000, createdBy: 'pilot@example.com' }],
        ]);
      });

      it('answers an empty list for no result', async () => {
        const repository = createRtdbMovementRepository({ db: () => recordingDb(() => null).db, rest: noRestRead() });

        expect(await repository.listMovements('arrival', { fromMs: 0, toMs: 1, owner: null, limit: 1 })).toEqual([]);
      });

      it('passes a failing query on', async () => {
        const failure = new Error('timeout');
        const repository = createRtdbMovementRepository({
          db: () => recordingDb(() => { throw failure; }).db, rest: noRestRead(),
        });

        await expect(repository.listMovements('arrival', { fromMs: 0, toMs: 1, owner: 'pilot@example.com', limit: 1 }))
          .rejects.toBe(failure);
      });

      // A failing read ends in the generic error log (api/http/errors.js
      // logs its stack). The owner query's bounds are the caller's order
      // keys ('<address>_<digits>'): should the database's error echo
      // them, the address must not reach the log.
      it('keeps the owner\'s address out of a failing owner query\'s error', async () => {
        const echo = (path, chain) => {
          const bounds = chain.filter(([method]) => method === 'startAt' || method === 'endAt')
            .map(([, value]) => value).join(' .. ');
          const failure = new Error(`Query of /${path} failed: ${bounds}`);
          failure.code = 'unavailable';
          throw failure;
        };
        const repository = createRtdbMovementRepository({ db: () => recordingDb(echo).db, rest: noRestRead() });

        const error = await repository
          .listMovements('arrival', { fromMs: 1000, toMs: 5000, owner: 'pilot@example.com', limit: 1 })
          .catch(failure => failure);

        expect(error).toBeInstanceOf(Error);
        expect(error.code).toBe('unavailable');
        expect(error.message).toBe('Query of /arrivals failed: <owner>_9999999994999 .. <owner>_9999999998999');
        expect(String(error.stack)).toContain('Query of /arrivals failed');
        expect(String(error.stack)).not.toContain('pilot@example.com');
        expect(JSON.stringify({ ...error, message: error.message })).not.toContain('pilot@example.com');
      });

      it('drops fields naming the owner and scrubs its URL-encoded form', async () => {
        const failing = (throwing) => createRtdbMovementRepository({
          db: () => recordingDb(() => { throw throwing; }).db, rest: noRestRead(),
        });
        const encoded = new Error('GET /arrivals.json?startAt=%22pilot%40example.com_9%22 failed');
        encoded.url = 'https://db.example/arrivals.json?endAt=pilot%40example.com_9';
        encoded.code = 'unavailable';
        const read = (throwing, owner = 'pilot@example.com') => failing(throwing)
          .listMovements('arrival', { fromMs: 1000, toMs: 5000, owner, limit: 1 })
          .catch(failure => failure);

        const error = await read(encoded);

        expect(error.message).toBe('GET /arrivals.json?startAt=%22<owner>_9%22 failed');
        expect(error.url).toBeUndefined();
        expect(error.code).toBe('unavailable');
        expect(error.name).toBe('Error');
        expect(String(error.stack)).not.toMatch(/pilot(@|%40)example\.com/);
        expect(await read('pilot@example.com down')).toBe('<owner> down');
        expect(await read(42)).toBe(42);
        const other = new Error('down: other@example.com');
        expect(await read(other)).toBe(other);
      });

      it('rejects unknown movement types without a query', async () => {
        const fake = recordingDb(() => children([]));
        const repository = createRtdbMovementRepository({ db: () => fake.db, rest: noRestRead() });

        await expect(repository.listMovements('departures', { fromMs: 0, toMs: 1, owner: null, limit: 1 }))
          .rejects.toThrow(TypeError);
        await expect(repository.listMovements('__proto__', { fromMs: 0, toMs: 1, owner: null, limit: 1 }))
          .rejects.toThrow(TypeError);
        expect(fake.refs).toEqual([]);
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
      const noRestRead = () => ({
        read: jest.fn(async () => { throw new Error('read through the REST API as the caller'); }),
        write: jest.fn(),
      });

      it('reads it with the Admin SDK, without a caller', async () => {
        const fake = recordingDb(path => (path === 'arrivals/a1'
          ? { dateTime: '2026-11-20T09:15:00.000Z', createdBy: 'other@example.com' }
          : null));
        const rest = noRestRead();
        const repository = createRtdbMovementRepository({ db: () => fake.db, rest });

        expect(await repository.readMovement('arrival', 'a1'))
          .toEqual({ dateTime: '2026-11-20T09:15:00.000Z', createdBy: 'other@example.com' });
        expect(fake.queries.map(entry => [entry.path, entry.chain])).toEqual([['arrivals/a1', []]]);
        expect(['value', 'get']).toContain(fake.queries[0].event);
        expect(rest.read).not.toHaveBeenCalled();
        expect(rest.write).not.toHaveBeenCalled();
      });

      it('answers null for none and for what is no movement, and passes failures on', async () => {
        const failure = new Error('network');
        const fake = recordingDb(path => {
          if (path === 'arrivals/broken') {
            throw failure;
          }
          return { 'arrivals/text': 'x', 'arrivals/number': 7, 'arrivals/flag': true }[path] ?? null;
        });
        const repository = createRtdbMovementRepository({ db: () => fake.db, rest: noRestRead() });

        expect(await repository.readMovement('arrival', 'gone')).toBeNull();
        expect(await repository.readMovement('arrival', 'text')).toBeNull();
        expect(await repository.readMovement('arrival', 'number')).toBeNull();
        expect(await repository.readMovement('arrival', 'flag')).toBeNull();
        await expect(repository.readMovement('arrival', 'broken')).rejects.toBe(failure);
      });

      it.each([
        ['with a slash', 'a/b'],
        ['with a dot', 'a.b'],
        ['walking up the tree', '-x/../y'],
        ['empty', ''],
        ['of 129 characters', 'k'.repeat(129)],
        ['with a hash', 'a#b'],
        ['not a string', 42],
        ['null', null],
      ])('re-validates the key: never reads a key %s', async (label, key) => {
        const fake = recordingDb(() => ({ createdBy: 'pilot@example.com' }));
        const rest = noRestRead();
        const checked = createRtdbMovementRepository({ db: () => fake.db, rest });

        const error = await checked.readMovement('departure', key).then(() => null, e => e);
        expect(error).toBeInstanceOf(TypeError);
        expect(error.message).toBe('Invalid movement key');
        expect(fake.refs).toEqual([]);
        expect(rest.read).not.toHaveBeenCalled();
      });

      it('rejects unknown movement types without a read, and reads a key of 128 characters', async () => {
        const fake = recordingDb(() => null);
        const repository = createRtdbMovementRepository({ db: () => fake.db, rest: noRestRead() });
        const key = `-${'A'.repeat(126)}_`;

        await expect(repository.readMovement('landing', 'a1')).rejects.toThrow(TypeError);
        await expect(repository.readMovement('departures', 'a1')).rejects.toThrow(TypeError);
        expect(fake.refs).toEqual([]);
        expect(await repository.readMovement('arrival', key)).toBeNull();
        expect(fake.refs).toEqual([`arrivals/${key}`]);
      });
    });

    describe('associated movements', () => {
      // /movementAssociations is locked for clients: the server reads it.
      it('queries the key range of the associations per type with the Admin SDK', async () => {
        const fake = recordingDb((path) => (path === 'movementAssociations/departures'
          ? children([['d1', { type: 'arrival', key: 'a1' }], ['d3', { type: 'none' }], ['dX', { type: 'none' }]])
          : children([['a1', { type: 'departure', key: 'd1' }]])));
        const rest = { read: jest.fn() };
        const repository = createRtdbMovementRepository({ db: () => fake.db, rest });

        const associations = await repository.loadMovementAssociations(
          [{ type: 'departure', key: 'd3' }, { type: 'departure', key: 'd1' }, { type: 'arrival', key: 'a1' }]);

        expect(associations).toEqual(new Map([
          ['departure/d1', { type: 'arrival', key: 'a1' }],
          ['departure/d3', { type: 'none' }],
          ['arrival/a1', { type: 'departure', key: 'd1' }],
        ]));
        expect(fake.queries.map(entry => [entry.path, chainOf(entry), entry.event]).sort()).toEqual([
          ['movementAssociations/arrivals', { orderByKey: [], startAt: ['a1'], endAt: ['a1'], limitToFirst: [1000] }, 'value'],
          ['movementAssociations/departures', { orderByKey: [], startAt: ['d1'], endAt: ['d3'], limitToFirst: [1000] }, 'value'],
        ]);
        expect(rest.read).not.toHaveBeenCalled();
      });

      it('takes the refs alone, no caller', () => {
        const repository = createRtdbMovementRepository({ db: () => recordingDb().db, rest: {} });

        expect(repository.loadMovementAssociations.length).toBe(1);
      });

      it('reads what the range did not return one by one, leaving out what is not stored or fails', async () => {
        const fake = recordingDb((path) => {
          if (path === 'movementAssociations/departures') {
            return children([['d1', { type: 'none' }]]);
          }
          if (path === 'movementAssociations/departures/d2') {
            return { type: 'arrival', key: 'a9' };
          }
          if (path === 'movementAssociations/departures/d3') {
            return null;
          }
          throw new Error('network');
        });
        const rest = { read: jest.fn() };
        const repository = createRtdbMovementRepository({ db: () => fake.db, rest });
        const refs = ['d1', 'd2', 'd3', 'd4'].map(key => ({ type: 'departure', key }));

        const associations = await repository.loadMovementAssociations([...refs, { type: 'departure', key: '../x' }]);

        expect(associations).toEqual(new Map([
          ['departure/d1', { type: 'none' }],
          ['departure/d2', { type: 'arrival', key: 'a9' }],
        ]));
        expect(fake.queries).toHaveLength(4);
        expect(fake.queries.filter(entry => entry.chain.length === 0).map(entry => entry.path).sort()).toEqual([
          'movementAssociations/departures/d2',
          'movementAssociations/departures/d3',
          'movementAssociations/departures/d4',
        ]);
        expect(fake.refs.some(path => path.includes('..'))).toBe(false);
        expect(rest.read).not.toHaveBeenCalled();
      });

      it('reads the misses at most 10 at once', async () => {
        let running = 0;
        let most = 0;
        const fake = recordingDb(async (path) => {
          if (path === 'movementAssociations/arrivals') {
            return children([]);
          }
          running += 1;
          most = Math.max(most, running);
          await new Promise(resolve => setImmediate(resolve));
          running -= 1;
          return { type: 'none' };
        });
        const repository = createRtdbMovementRepository({ db: () => fake.db, rest: {} });
        const refs = Array.from({ length: 25 }, (_, i) => ({ type: 'arrival', key: `k${String(i).padStart(2, '0')}` }));

        const associations = await repository.loadMovementAssociations(refs);

        expect(associations.size).toBe(25);
        expect(most).toBeLessThanOrEqual(10);
      });

      it('falls back to single reads when the range query fails', async () => {
        const fake = recordingDb((path) => {
          if (path === 'movementAssociations/arrivals') {
            throw new Error('timeout');
          }
          return { type: 'none' };
        });
        const repository = createRtdbMovementRepository({ db: () => fake.db, rest: {} });

        const associations = await repository.loadMovementAssociations([{ type: 'arrival', key: 'a1' }]);

        expect(associations).toEqual(new Map([['arrival/a1', { type: 'none' }]]));
        const last = fake.queries[fake.queries.length - 1];
        expect([last.path, last.chain, last.event]).toEqual(['movementAssociations/arrivals/a1', [], 'value']);
      });

      it('reads nothing for no refs', async () => {
        const fake = recordingDb(() => children([]));
        const repository = createRtdbMovementRepository({ db: () => fake.db, rest: {} });

        expect(await repository.loadMovementAssociations([])).toEqual(new Map());
        expect(fake.queries).toEqual([]);
      });

      // Who created an associated movement is read by the server for every
      // ref, whoever created it; the domain decides whether its key reaches
      // the caller (application/listMovements.js).
      const noRestRead = () => ({
        read: jest.fn(async () => { throw new Error('read through the REST API as the caller'); }),
        write: jest.fn(),
      });

      it('reads only the createdBy of each associated movement with the Admin SDK, whoever created it', async () => {
        const fake = recordingDb(path => ({
          'arrivals/a1/createdBy': 'pilot@example.com',
          'arrivals/a2/createdBy': 'other@example.com',
          'departures/d1/createdBy': 'PILOT@example.com',
        })[path] ?? null);
        const rest = noRestRead();
        const repository = createRtdbMovementRepository({ db: () => fake.db, rest });

        const owners = await repository.findMovementOwners([
          { type: 'arrival', key: 'a1' }, { type: 'arrival', key: 'a2' },
          { type: 'departure', key: 'd1' }, { type: 'departure', key: 'gone' },
        ]);

        expect(owners).toEqual(new Map([
          ['arrival/a1', 'pilot@example.com'],
          ['arrival/a2', 'other@example.com'],
          ['departure/d1', 'PILOT@example.com'],
        ]));
        expect(fake.queries.map(entry => [entry.path, entry.chain]).sort()).toEqual([
          ['arrivals/a1/createdBy', []],
          ['arrivals/a2/createdBy', []],
          ['departures/d1/createdBy', []],
          ['departures/gone/createdBy', []],
        ]);
        expect(rest.read).not.toHaveBeenCalled();
        expect(rest.write).not.toHaveBeenCalled();
      });

      it('leaves out what is not stored, no address, or fails to read', async () => {
        const fake = recordingDb(path => {
          if (path.startsWith('arrivals/broken')) {
            throw new Error('network');
          }
          return {
            'arrivals/empty/createdBy': '',
            'arrivals/number/createdBy': 7,
            'arrivals/object/createdBy': { email: 'pilot@example.com' },
          }[path] ?? null;
        });
        const repository = createRtdbMovementRepository({ db: () => fake.db, rest: noRestRead() });

        const owners = await repository.findMovementOwners(
          ['broken', 'empty', 'number', 'object', 'gone'].map(key => ({ type: 'arrival', key })));

        expect(owners.size).toBe(0);
      });

      it('never reads a key that is no push key or an unknown type, and bounds parallel reads', async () => {
        let running = 0;
        let most = 0;
        const fake = recordingDb(async () => {
          running += 1;
          most = Math.max(most, running);
          await new Promise(resolve => setImmediate(resolve));
          running -= 1;
          return 'other@example.com';
        });
        const repository = createRtdbMovementRepository({ db: () => fake.db, rest: noRestRead() });
        const refs = Array.from({ length: 25 }, (_, i) => ({ type: 'arrival', key: `k${i}` }));

        const owners = await repository.findMovementOwners([
          ...refs,
          { type: 'arrival', key: '../admins' },
          { type: 'arrival', key: 'a/b' },
          { type: 'arrival', key: 42 },
          { type: 'landing', key: 'k1' },
          { type: '__proto__', key: 'k1' },
        ]);

        expect(owners.size).toBe(25);
        expect(fake.queries).toHaveLength(25);
        expect(fake.refs.every(path => /^arrivals\/k\d+\/createdBy$/.test(path))).toBe(true);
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
          .toEqual({ invoiceRecipientNames: ['Fluggruppe A'], isHomeBase: true, serverComputesFees: false });
        expect(await repository.loadPaymentFacts({ uid: 'guest', email: null }, { immatriculation: 'HBXYZ' }))
          .toEqual({ invoiceRecipientNames: [], isHomeBase: false, serverComputesFees: false });
      });

      it('tells whether the server computes the fees (a landing fee strategy is set)', async () => {
        const facts = async strategy => {
          const repository = createRtdbMovementRepository({
            db: () => fakeDb({ '/settings/landingFeesStrategy': strategy }), rest: {},
          });
          return (await repository.loadPaymentFacts(PILOT, { immatriculation: 'HBXYZ' })).serverComputesFees;
        };

        expect(await facts('lsze')).toBe(true);
        expect(await facts('default')).toBe(true);
        expect(await facts(null)).toBe(false);
        expect(await facts('')).toBe(false);
        expect(await facts(true)).toBe(false);
      });

      it.each([
        ['guest', { uid: 'guest', isGuest: true }],
        ['kiosk', { uid: 'kiosk', isKiosk: true }],
        ['guest by its uid alone', { uid: 'guest' }],
      ])('lists no invoice recipient for the shared %s session, even with a proven address', async (label, session) => {
        const repository = createRtdbMovementRepository({
          db: () => fakeDb({ '/settings/invoiceRecipients': [{ name: 'Fluggruppe A', emails: ['pilot@example.com'] }] }),
          rest: {},
        });

        expect(await repository.loadPaymentFacts(
          { ...session, email: 'pilot@example.com', emailVerified: true }, { immatriculation: 'HBPIV' }))
          .toEqual({ invoiceRecipientNames: [], isHomeBase: false, serverComputesFees: false });
      });

      it('computes the fee the server owns for an arrival, whatever fee it carries', async () => {
        const repository = createRtdbMovementRepository({
          db: () => fakeDb({
            '/settings/landingFeesStrategy': 'lsze',
            '/aircrafts/HBPIV': { mtow: 1157, category: 'Flugzeug' },
          }),
          rest: {},
        });

        expect(await repository.expectedFeeTotalGross({
          immatriculation: 'HBPIV', mtow: 500, flightType: 'private', aircraftCategory: 'Flugzeug', landingCount: 1,
          feeTotalGross: 0.5,
        })).toBe(30);
      });

      it('computes no fee where no strategy is set, and fails where it cannot compute one', async () => {
        const arrival = { immatriculation: 'HBPIV', mtow: 1157, flightType: 'private', aircraftCategory: 'Flugzeug', landingCount: 1 };
        const without = createRtdbMovementRepository({ db: () => fakeDb({}), rest: {} });
        expect(await without.expectedFeeTotalGross(arrival)).toBeUndefined();

        const unknown = createRtdbMovementRepository({ db: () => fakeDb({ '/settings/landingFeesStrategy': 'nowhere' }), rest: {} });
        await expect(unknown.expectedFeeTotalGross(arrival)).rejects.toBeInstanceOf(FeeNotComputableError);
      });

      it('lists no invoice recipient for an address the actor has not proven', async () => {
        const repository = createRtdbMovementRepository({
          db: () => fakeDb({ '/settings/invoiceRecipients': [{ name: 'Fluggruppe A', emails: ['pilot@example.com'] }] }),
          rest: {},
        });

        for (const emailVerified of [false, undefined]) {
          expect(await repository.loadPaymentFacts({ ...PILOT, emailVerified }, { immatriculation: 'HBPIV' }))
            .toEqual({ invoiceRecipientNames: [], isHomeBase: false, serverComputesFees: false });
        }
      });
    });
  });
});
