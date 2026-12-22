'use strict';

// saveMovement when the stored movement changes before the transaction or
// between its attempts (the use case reads no movement before it). Until
// PR I3b-3 the database rules checked each write against the state they
// held at that moment; once the API writes with the Admin SDK (PR I3c
// locks .write), the update runs as a transaction whose update function
// decides again, with the whole domain, on the value the transaction sees. The answer is the domain's answer for
// that value, the written patch the domain's patch for it, and nothing is
// written when it refuses. The repository's transaction is modelled by
// testing/movementWriteStore.js (`seen`: the values the transaction sees).

const { saveMovement } = require('./saveMovement');
const { prepareWrite } = require('../domain/prepareWrite');
const { toOrderKey } = require('../domain/orderKey');
const { loadVariant } = require('../domain/testing/projectPolicies');
const {
  ACTORS, departureInput, arrivalInput, stored, DATE_TIME, BEFORE_LOCK, LOCK_DATE, LOCK_DATE_ISO,
} = require('../domain/testing/movementCases');
const { movementWriteStore } = require('./testing/movementWriteStore');

const KEY = '-Nabc123_XYZ-def4567';
const NOT_FOUND = Object.freeze({ ok: false, code: 'not-found', reason: 'not-found' });
const NOT_OWNER = Object.freeze({ ok: false, code: 'permission-denied', reason: 'not-owner' });
const LOCKED = Object.freeze({ ok: false, code: 'failed-precondition', reason: 'movement-locked' });
const UPDATED = Object.freeze({ ok: true, key: KEY, created: false });
const NO_SETTINGS = Object.freeze({ lockDate: null, lockDateIso: null, customsBaseUrl: null });

/**
 * A repository that stores `read` (the movement before the change) while
 * the transaction sees `inTransaction` (a value, null for deleted, or a
 * list: the values of the transaction's attempts after the null-first
 * call). Its findMovement would answer `read`; it is kept only so the
 * specs can show that no early read decides (it is never called).
 */
function racingRepository({ type, read, inTransaction, settings = {} }) {
  // null: nothing stored when the transaction runs (only its null-first
  // call, which the server confirms).
  const values = Array.isArray(inTransaction) ? inTransaction : [inTransaction].filter(value => value !== null);
  const store = movementWriteStore({
    movements: { [`${type}/${KEY}`]: read },
    seen: () => values,
  });
  return {
    ...store,
    findMovement: jest.fn(async () => read),
    loadWriteSettings: jest.fn(async () => ({ ...NO_SETTINGS, ...settings })),
  };
}

// The movement as the store holds it once the transaction ended.
const storedAfter = (repository, type) => repository.movements[`${type}/${KEY}`];

describe('functions', () => {
  describe('movements/application/saveMovement with a concurrent change', () => {
    describe.each(['lsze', 'lsze-lockOnDateTime'])('personal access (%s)', variant => {
      const { policy } = loadVariant(variant);
      const owned = (type, createdBy, overrides = {}) => stored(type, policy, { createdBy, ...overrides });
      const save = (repository, { type = 'departure', actor = ACTORS.pilot, input }) =>
        saveMovement({ repository, policy, actor, type, key: KEY, input });

      it('answers not-found and re-creates nothing when the movement was deleted meanwhile', async () => {
        const read = owned('departure', ACTORS.pilot.email);
        const repository = racingRepository({ type: 'departure', read, inTransaction: null });

        expect(await save(repository, { input: { remarks: 'x' } })).toEqual(NOT_FOUND);
        expect(repository.updates).toEqual([]);
        expect(repository.createMovement).not.toHaveBeenCalled();
        expect(repository.decisions.map(([, , value, decision]) => [value, decision.ok])).toEqual([[null, false]]);
      });

      it('answers not-found when the movement was deleted between attempts of the transaction', async () => {
        const read = owned('departure', ACTORS.pilot.email);
        const repository = racingRepository({ type: 'departure', read, inTransaction: [read, null] });

        expect(await save(repository, { input: { remarks: 'x' } })).toEqual(NOT_FOUND);
        expect(repository.updates).toEqual([]);
        expect(repository.createMovement).not.toHaveBeenCalled();
      });

      it('re-creates nothing for an admin either', async () => {
        const read = owned('arrival', ACTORS.pilot.email);
        const repository = racingRepository({ type: 'arrival', read, inTransaction: null });

        expect(await save(repository, { type: 'arrival', actor: ACTORS.admin, input: arrivalInput(policy) })).toEqual(NOT_FOUND);
        expect(repository.updates).toEqual([]);
        expect(repository.createMovement).not.toHaveBeenCalled();
      });

      it('refuses the owner\'s edit when the movement got another owner meanwhile', async () => {
        const read = owned('departure', ACTORS.pilot.email);
        const changed = owned('departure', ACTORS.otherPilot.email);
        const repository = racingRepository({ type: 'departure', read, inTransaction: changed });

        expect(await save(repository, { input: { remarks: 'x' } })).toEqual(NOT_OWNER);
        expect(repository.updates).toEqual([]);
        expect(storedAfter(repository, 'departure')).toEqual(read);
      });

      it('refuses the guest\'s edit of an ownerless movement that got an owner meanwhile', async () => {
        const read = stored('departure', policy);
        const changed = owned('departure', ACTORS.pilot.email);
        const repository = racingRepository({ type: 'departure', read, inTransaction: changed });

        expect(await save(repository, { actor: ACTORS.guest, input: { remarks: 'x' } })).toEqual(NOT_OWNER);
        expect(repository.updates).toEqual([]);
      });

      it('lets an admin edit a movement that got another owner meanwhile and keeps the new owner', async () => {
        const read = owned('departure', ACTORS.pilot.email);
        const changed = owned('departure', ACTORS.otherPilot.email, { remarks: 'by other' });
        const repository = racingRepository({ type: 'departure', read, inTransaction: changed });
        const input = { phone: '+41 79 000 00 00', createdBy: ACTORS.admin.email };

        expect(await save(repository, { actor: ACTORS.admin, input })).toEqual(UPDATED);
        const { patch, movement } = prepareWrite({ type: 'departure', actor: ACTORS.admin, existing: changed, input });
        expect(repository.updates).toEqual([['departure', KEY, patch]]);
        expect(patch.createdBy_orderKey).toBe(toOrderKey(ACTORS.otherPilot.email, -Date.parse(DATE_TIME)));
        expect(storedAfter(repository, 'departure')).toEqual(movement);
        expect(storedAfter(repository, 'departure').createdBy).toBe(ACTORS.otherPilot.email);
      });

      it('refuses the edit when the movement was moved into the locked period meanwhile', async () => {
        const settings = { lockDate: LOCK_DATE, lockDateIso: LOCK_DATE_ISO };
        const read = owned('departure', ACTORS.pilot.email);
        const changed = owned('departure', ACTORS.pilot.email, {
          dateTime: BEFORE_LOCK, negativeTimestamp: -Date.parse(BEFORE_LOCK),
        });
        const repository = racingRepository({ type: 'departure', read, inTransaction: changed, settings });

        expect(await save(repository, { input: { remarks: 'x' } })).toEqual(LOCKED);
        expect(repository.updates).toEqual([]);
      });

      it('refuses an admin\'s edit of a movement moved into the locked period meanwhile', async () => {
        const settings = { lockDate: LOCK_DATE, lockDateIso: LOCK_DATE_ISO };
        const read = owned('arrival', ACTORS.pilot.email);
        const changed = owned('arrival', ACTORS.pilot.email, {
          dateTime: BEFORE_LOCK, negativeTimestamp: -Date.parse(BEFORE_LOCK),
        });
        const repository = racingRepository({ type: 'arrival', read, inTransaction: changed, settings });

        expect(await save(repository, { type: 'arrival', actor: ACTORS.admin, input: { remarks: 'x' } })).toEqual(LOCKED);
        expect(repository.updates).toEqual([]);
      });

      it('refuses rewriting the payment method the client saw once the server changed it meanwhile', async () => {
        const read = owned('arrival', ACTORS.pilot.email, { paymentMethod: { method: 'checkout', status: 'pending' } });
        const changed = owned('arrival', ACTORS.pilot.email, { paymentMethod: { method: 'checkout', status: 'completed' } });
        const repository = racingRepository({ type: 'arrival', read, inTransaction: changed });
        const input = { remarks: 'x', paymentMethod: { method: 'checkout', status: 'pending' } };

        expect(await save(repository, { type: 'arrival', input })).toEqual({
          ok: false, code: 'invalid-argument', validationErrors: [{ field: 'paymentMethod', reason: 'not-allowed' }],
        });
        expect(repository.updates).toEqual([]);
        expect(storedAfter(repository, 'arrival').paymentMethod).toEqual({ method: 'checkout', status: 'pending' });
      });

      it('refuses removing a payment method recorded meanwhile', async () => {
        const read = owned('arrival', ACTORS.pilot.email);
        const changed = owned('arrival', ACTORS.pilot.email, { paymentMethod: { method: 'cash' } });
        const repository = racingRepository({ type: 'arrival', read, inTransaction: changed });

        expect(await save(repository, { type: 'arrival', input: { remarks: 'x', paymentMethod: null } })).toEqual({
          ok: false, code: 'invalid-argument', validationErrors: [{ field: 'paymentMethod', reason: 'not-allowed' }],
        });
        expect(repository.updates).toEqual([]);
      });

      it('keeps a payment method recorded meanwhile when the edit does not name it', async () => {
        const read = owned('arrival', ACTORS.pilot.email);
        const changed = owned('arrival', ACTORS.pilot.email, { paymentMethod: { method: 'cash' } });
        const repository = racingRepository({ type: 'arrival', read, inTransaction: changed });
        const input = arrivalInput(policy, { remarks: 'edited' });

        expect(await save(repository, { type: 'arrival', input })).toEqual(UPDATED);
        const { patch } = prepareWrite({ type: 'arrival', actor: ACTORS.pilot, existing: changed, input });
        expect(repository.updates).toEqual([['arrival', KEY, patch]]);
        expect(storedAfter(repository, 'arrival').paymentMethod).toEqual({ method: 'cash' });
      });

      it('validates against the stored state the transaction sees: a required field removed meanwhile', async () => {
        const read = owned('departure', ACTORS.pilot.email);
        const changed = owned('departure', ACTORS.pilot.email, { mtow: undefined });
        const repository = racingRepository({ type: 'departure', read, inTransaction: changed });

        expect(await save(repository, { input: { remarks: 'x' } })).toEqual({
          ok: false, code: 'invalid-argument', validationErrors: [{ field: 'mtow', reason: 'required' }],
        });
        expect(repository.updates).toEqual([]);
      });

      it('derives the server-owned fields from the state the transaction sees: dateTime changed meanwhile', async () => {
        const read = owned('departure', ACTORS.pilot.email);
        const movedTo = '2026-06-17T08:15:00.000Z';
        const changed = owned('departure', ACTORS.pilot.email, { dateTime: movedTo });
        const repository = racingRepository({ type: 'departure', read, inTransaction: changed });

        expect(await save(repository, { input: { remarks: 'x' } })).toEqual(UPDATED);
        const { patch, movement } = prepareWrite({ type: 'departure', actor: ACTORS.pilot, existing: changed, input: { remarks: 'x' } });
        expect(repository.updates).toEqual([['departure', KEY, patch]]);
        expect(patch.negativeTimestamp).toBe(-Date.parse(movedTo));
        expect(patch.createdBy_orderKey).toBe(toOrderKey(ACTORS.pilot.email, -Date.parse(movedTo)));
        expect(storedAfter(repository, 'departure')).toEqual(movement);
      });

      it('keeps other fields changed meanwhile and writes only what the edit names', async () => {
        const read = owned('arrival', ACTORS.pilot.email);
        const changed = owned('arrival', ACTORS.pilot.email, { feeTotalGross: 30, landingFeeTotal: 27.75, phone: '+41' });
        const repository = racingRepository({ type: 'arrival', read, inTransaction: changed });

        expect(await save(repository, { type: 'arrival', input: { remarks: 'x' } })).toEqual(UPDATED);
        expect(storedAfter(repository, 'arrival')).toEqual(
          prepareWrite({ type: 'arrival', actor: ACTORS.pilot, existing: changed, input: { remarks: 'x' } }).movement);
        expect(storedAfter(repository, 'arrival')).toMatchObject({ feeTotalGross: 30, landingFeeTotal: 27.75, phone: '+41' });
      });

      it('decides on the last value of a retried transaction', async () => {
        const read = owned('departure', ACTORS.pilot.email);
        const changed = owned('departure', ACTORS.otherPilot.email);
        const repository = racingRepository({ type: 'departure', read, inTransaction: [read, changed] });

        expect(await save(repository, { input: { remarks: 'x' } })).toEqual(NOT_OWNER);
        expect(repository.updates).toEqual([]);
      });

      it('writes when a retried transaction ends on a value it may write', async () => {
        const read = owned('departure', ACTORS.pilot.email);
        const changed = owned('departure', ACTORS.pilot.email, { remarks: 'other edit' });
        const repository = racingRepository({ type: 'departure', read, inTransaction: [read, changed] });

        expect(await save(repository, { input: { phone: '+41' } })).toEqual(UPDATED);
        expect(storedAfter(repository, 'departure')).toEqual({ ...changed, phone: '+41' });
      });

      it('makes every decision with the full domain: the transaction\'s decisions agree with saving on that value', async () => {
        const read = owned('departure', ACTORS.pilot.email);
        const values = [
          null,
          read,
          owned('departure', ACTORS.otherPilot.email),
          stored('departure', policy),
          owned('departure', ACTORS.pilot.email, { dateTime: BEFORE_LOCK, negativeTimestamp: -Date.parse(BEFORE_LOCK) }),
          owned('departure', ACTORS.pilot.email, { runway: undefined }),
        ];
        const settings = { lockDate: LOCK_DATE, lockDateIso: LOCK_DATE_ISO };
        const input = { remarks: 'x', mtow: 1200 };
        for (const value of values) {
          const racing = racingRepository({ type: 'departure', read, inTransaction: value, settings });
          const quiet = racingRepository({ type: 'departure', read: value, inTransaction: value, settings });
          const answers = [await save(racing, { input }), value === null ? NOT_FOUND : await save(quiet, { input })];
          expect([value, answers[0]]).toEqual([value, answers[1]]);
          expect(racing.updates).toEqual(quiet.updates);
        }
      });

      it('creates without a transaction and without reading a movement', async () => {
        const repository = racingRepository({ type: 'departure', read: null, inTransaction: null });

        expect(await saveMovement({
          repository, policy, actor: ACTORS.pilot, type: 'departure', key: null, input: departureInput(policy),
        })).toEqual({ ok: true, key: '-Nnew', created: true });
        expect(repository.updateMovementIf).not.toHaveBeenCalled();
        expect(repository.findMovement).not.toHaveBeenCalled();
      });
    });

    describe('shared access (lspv)', () => {
      const { policy } = loadVariant('lspv');
      const SHARED_LOGIN = Object.freeze({ uid: 'foo', email: null, isAdmin: false });

      it('answers not-found and re-creates nothing for a deleted movement', async () => {
        const read = stored('departure', policy);
        const repository = racingRepository({ type: 'departure', read, inTransaction: null });

        expect(await saveMovement({
          repository, policy, actor: SHARED_LOGIN, type: 'departure', key: KEY, input: { remarks: 'x' },
        })).toEqual(NOT_FOUND);
        expect(repository.updates).toEqual([]);
        expect(repository.createMovement).not.toHaveBeenCalled();
      });

      it('refuses an edit of a movement moved into the locked period meanwhile', async () => {
        const settings = { lockDate: LOCK_DATE, lockDateIso: LOCK_DATE_ISO };
        const read = stored('departure', policy);
        const changed = stored('departure', policy, { dateTime: BEFORE_LOCK, negativeTimestamp: -Date.parse(BEFORE_LOCK) });
        const repository = racingRepository({ type: 'departure', read, inTransaction: changed, settings });

        expect(await saveMovement({
          repository, policy, actor: SHARED_LOGIN, type: 'departure', key: KEY, input: { remarks: 'x' },
        })).toEqual(LOCKED);
        expect(repository.updates).toEqual([]);
      });
    });
  });
});
