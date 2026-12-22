/** @jest-environment node */
'use strict';

jest.mock('firebase-admin/app', () => ({ getApp: jest.fn() }));
jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }));

const { createRtdbCardPaymentStore } = require('./rtdbCardPaymentStore');

// A push id: 20 characters
const ID = '-Npay1aaaaaaaaaaaaaa';
const ENTRY = {
  amount: 3000, currency: 'CHF', method: 'card', arrivalReference: '-Nabc123_XYZ-def4567', refNr: '4567',
  status: 'pending', timestamp: 1700000000000, owner: 'kiosk',
};

// A fake of the Admin SDK database. Reads (once) answer `values[path]`;
// push() gives a ref with the key PUSHED; every write is recorded as
// {path, method, value}. transaction(update, onComplete, applyLocally)
// behaves like the SDK: update on null first (nothing cached), then on the
// stored value (`values[path]`) if there is one; commits unless the last
// result is undefined.
const PUSHED = '-Nnew1aaaaaaaaaaaaaa';
function fakeDb(values = {}, { transactionFailure } = {}) {
  const writes = [];
  const transactions = [];
  const refOf = path => ({
    key: path.split('/').pop(),
    once: jest.fn(async () => {
      const value = Object.prototype.hasOwnProperty.call(values, path) ? values[path] : null;
      return { val: () => (typeof value === 'function' ? value() : value) };
    }),
    push: jest.fn(value => {
      if (value !== undefined) {
        writes.push({ path: `${path}/${PUSHED}`, method: 'push', value });
      }
      return refOf(`${path}/${PUSHED}`);
    }),
    set: jest.fn(async value => {
      writes.push({ path, method: 'set', value });
    }),
    update: jest.fn(async value => {
      writes.push({ path, method: 'update', value });
    }),
    remove: jest.fn(async () => {
      writes.push({ path, method: 'remove' });
    }),
    transaction: jest.fn(async (update, onComplete, applyLocally) => {
      const record = { path, applyLocally, inputs: [], results: [] };
      transactions.push(record);
      if (transactionFailure) {
        throw transactionFailure;
      }
      const stored = Object.prototype.hasOwnProperty.call(values, path) ? values[path] : null;
      [null, ...(stored === null ? [] : [stored])].forEach(input => {
        record.inputs.push(input);
        record.results.push(update(input === null ? null : { ...input }));
      });
      const last = record.results[record.results.length - 1];
      const committed = last !== undefined;
      if (committed) {
        writes.push({ path, method: 'transaction', value: last });
      }
      return { committed, snapshot: { val: () => (committed ? last : stored) } };
    }),
  });
  const db = { ref: jest.fn(path => refOf(path)) };
  return { db, writes, transactions };
}

const storeOn = (db, options = {}) => createRtdbCardPaymentStore({ db: () => db, ...options });

describe('functions', () => {
  describe('movements/adapters/rtdbCardPaymentStore', () => {
    describe('create', () => {
      it('writes the complete entry in one write under a new push key and answers the key', async () => {
        const { db, writes } = fakeDb();

        expect(await storeOn(db).create(ENTRY)).toBe(PUSHED);
        expect(db.ref).toHaveBeenCalledTimes(1);
        expect(db.ref).toHaveBeenCalledWith('card-payments');
        // One write: the payment service fires on the entry's creation only.
        expect(writes).toEqual([{ path: `card-payments/${PUSHED}`, method: 'set', value: ENTRY }]);
      });

      it('passes a failing write on', async () => {
        const { db } = fakeDb();
        db.ref.mockImplementation(() => ({ push: () => ({ key: PUSHED, set: async () => { throw new Error('write failed'); } }) }));

        await expect(storeOn(db).create(ENTRY)).rejects.toThrow('write failed');
      });
    });

    describe('find', () => {
      it('reads the entry by its id with the Admin SDK', async () => {
        const { db } = fakeDb({ [`card-payments/${ID}`]: ENTRY });

        expect(await storeOn(db).find(ID)).toEqual(ENTRY);
        expect(db.ref).toHaveBeenCalledWith(`card-payments/${ID}`);
      });

      it.each([
        ['nothing stored', null],
        ['a string', 'x'],
        ['a number', 3],
        ['true', true],
      ])('answers null for %s', async (label, value) => {
        const { db } = fakeDb({ [`card-payments/${ID}`]: value });

        expect(await storeOn(db).find(ID)).toBeNull();
      });

      it.each([
        ['a/b'], ['../settings'], ['-Npay1aaaaaaaaaaaaa'], ['-Npay1aaaaaaaaaaaaaaa'], ['-Npay1aaaaaaaaaaaa.a'], ['-Npay1aaaaaaaaaaaa/a'],
        ['-Npay1aaaaaaaaaaaa$a'], [''], [7], [undefined], [null],
      ])('never reads for the id %p', async id => {
        const { db } = fakeDb();

        await expect(storeOn(db).find(id)).rejects.toThrow(TypeError);
        expect(db.ref).not.toHaveBeenCalled();
      });
    });

    describe('cancelPending', () => {
      it('turns pending into cancelled in a transaction and answers the entry as committed', async () => {
        const { db, transactions, writes } = fakeDb({ [`card-payments/${ID}`]: ENTRY });

        expect(await storeOn(db).cancelPending(ID)).toEqual({ ...ENTRY, status: 'cancelled' });
        expect(db.ref).toHaveBeenCalledWith(`card-payments/${ID}`);
        expect(transactions).toHaveLength(1);
        expect(transactions[0].inputs).toEqual([null, ENTRY]);
        expect(writes).toEqual([{ path: `card-payments/${ID}`, method: 'transaction', value: { ...ENTRY, status: 'cancelled' } }]);
      });

      it.each(['success', 'failure', 'cancelled', 'inprogress'])('leaves the status %s as it is and answers it', async status => {
        const stored = { ...ENTRY, status };
        const { db, transactions, writes } = fakeDb({ [`card-payments/${ID}`]: stored });

        expect(await storeOn(db).cancelPending(ID)).toEqual(stored);
        expect(transactions[0].results[transactions[0].results.length - 1]).toBeUndefined();
        expect(writes).toEqual([]);
      });

      it('commits the no-op and answers null when nothing is stored', async () => {
        const { db, transactions } = fakeDb();

        expect(await storeOn(db).cancelPending(ID)).toBeNull();
        expect(transactions[0].results).toEqual([null]);
      });

      it('runs without applying attempts to the local cache', async () => {
        const { db } = fakeDb({ [`card-payments/${ID}`]: ENTRY });
        await storeOn(db).cancelPending(ID);

        const ref = db.ref.mock.results[0].value;
        expect(ref.transaction).toHaveBeenCalledTimes(1);
        expect(ref.transaction).toHaveBeenCalledWith(expect.any(Function), undefined, false);
      });

      it('passes a failing transaction on', async () => {
        const { db } = fakeDb({ [`card-payments/${ID}`]: ENTRY }, { transactionFailure: new Error('transaction failed') });

        await expect(storeOn(db).cancelPending(ID)).rejects.toThrow('transaction failed');
      });

      it.each([['a/b'], ['short'], [''], [undefined]])('never touches the database for the id %p', async id => {
        const { db } = fakeDb();

        await expect(storeOn(db).cancelPending(id)).rejects.toThrow(TypeError);
        expect(db.ref).not.toHaveBeenCalled();
      });
    });

    describe('waitForCheckout', () => {
      it('waits for the checkout URL of the payment service', async () => {
        const answers = [{ status: 'pending' }, { status: 'pending', data: 'https://pay.example.com/c/1' }];
        const { db } = fakeDb({ [`card-payments/${ID}`]: () => answers.shift() ?? null });
        const sleep = jest.fn(async () => undefined);

        expect(await storeOn(db, { sleep }).waitForCheckout(ID)).toEqual({ url: 'https://pay.example.com/c/1' });
        expect(db.ref).toHaveBeenCalledWith(`card-payments/${ID}`);
        expect(sleep).toHaveBeenCalledTimes(1);
        expect(sleep).toHaveBeenCalledWith(500);
      });

      it('reports a failure of the payment service', async () => {
        const { db } = fakeDb({ [`card-payments/${ID}`]: { status: 'failure' } });
        const sleep = jest.fn(async () => undefined);

        expect(await storeOn(db, { sleep }).waitForCheckout(ID)).toEqual({ failed: true });
        expect(sleep).not.toHaveBeenCalled();
      });

      it('gives up after the timeout', async () => {
        const { db } = fakeDb();
        const sleep = jest.fn(async () => undefined);

        expect(await storeOn(db, { sleep }).waitForCheckout(ID, { timeoutMs: 1000, intervalMs: 500 })).toEqual({ pending: true });
        expect(sleep).toHaveBeenCalledTimes(3);
      });

      it('waits 10 seconds by default', async () => {
        const { db } = fakeDb();
        const sleep = jest.fn(async () => undefined);

        expect(await storeOn(db, { sleep }).waitForCheckout(ID)).toEqual({ pending: true });
        expect(sleep).toHaveBeenCalledTimes(21);
      });

      it('never reads for an invalid id', async () => {
        const { db } = fakeDb();

        await expect(storeOn(db, { sleep: async () => undefined }).waitForCheckout('a/b')).rejects.toThrow(TypeError);
        expect(db.ref).not.toHaveBeenCalled();
      });
    });

    it('uses the Admin SDK database by default', () => {
      const { getDatabase } = require('firebase-admin/database');
      const { db } = fakeDb({ [`card-payments/${ID}`]: ENTRY });
      getDatabase.mockReturnValue(db);

      return createRtdbCardPaymentStore().find(ID).then(found => {
        expect(found).toEqual(ENTRY);
        expect(getDatabase).toHaveBeenCalled();
      });
    });
  });
});
