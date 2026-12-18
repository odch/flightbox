'use strict';

let mockCapturedHandler = null;

jest.mock('firebase-functions/v2/database', () => ({
  onValueWritten: jest.fn((opts, handler) => {
    mockCapturedHandler = handler;
  })
}));

const mockLogger = {
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  log: jest.fn()
};

jest.mock('firebase-functions/v2', () => ({
  logger: mockLogger
}));

jest.mock('firebase-functions/params', () => ({
  defineString: jest.fn(name => ({ name }))
}));

const mockAdmin = {
  getDatabase: jest.fn()
};

jest.mock('firebase-admin/database', () => mockAdmin);

require('./updateArrivalPaymentStatus');

// An Admin database over `tree` (paths without leading slash). Reads with
// once('value') on any ref (also via child()); transaction(update,
// onComplete, applyLocally) runs `update` like the Admin SDK: first on null
// (nothing cached), then on the stored value if there is one, and commits
// the last result unless it is undefined. `changeBeforeTransaction` stores
// other values just before the transaction runs (a write that landed
// between the read of the arrival and the transaction).
function fakeDatabase(tree, { changeBeforeTransaction = {}, transactionFailure } = {}) {
  const valueAt = path => path.split('/').reduce(
    (node, segment) => (node !== null && typeof node === 'object' && segment in node ? node[segment] : null), tree);
  const setAt = (path, value) => {
    const segments = path.split('/');
    const last = segments.pop();
    const parent = segments.reduce((node, segment) => {
      if (node[segment] === null || typeof node[segment] !== 'object') {
        node[segment] = {};
      }
      return node[segment];
    }, tree);
    if (value === null) {
      delete parent[last];
    } else {
      parent[last] = value;
    }
  };
  const transactions = [];
  const updates = [];
  const refOf = path => ({
    key: path.split('/').pop(),
    child: child => refOf(`${path}/${child}`),
    once: jest.fn(async () => ({ val: () => valueAt(path), exists: () => valueAt(path) !== null })),
    update: jest.fn(async value => {
      updates.push({ path, value });
      Object.entries(value).forEach(([child, childValue]) => setAt(`${path}/${child}`, childValue));
    }),
    set: jest.fn(async value => {
      updates.push({ path, value });
    }),
    transaction: jest.fn(async (update, onComplete, applyLocally) => {
      Object.entries(changeBeforeTransaction).forEach(([changed, value]) => setAt(changed, value));
      const record = { path, applyLocally, attempts: [] };
      transactions.push(record);
      if (transactionFailure) {
        throw transactionFailure;
      }
      const stored = valueAt(path);
      const inputs = stored === null ? [null] : [null, stored];
      let result;
      inputs.forEach(input => {
        result = update(input === null ? null : JSON.parse(JSON.stringify(input)));
        record.attempts.push(result);
      });
      const committed = result !== undefined;
      if (committed) {
        setAt(path, result);
      }
      record.committed = committed;
      return { committed, snapshot: { val: () => valueAt(path) } };
    }),
  });
  const db = { ref: jest.fn((path = '') => refOf(path.replace(/^\//, ''))) };
  return { db, tree, transactions, updates };
}

const PAYMENT_METHOD_PATH = 'arrivals/arr1/paymentMethod';

describe('functions', () => {
  describe('updateArrivalPaymentStatus handleUpdate', () => {
    beforeEach(() => {
      jest.clearAllMocks();
    });

    const makeChange = (beforeVal, afterVal, afterKey = 'pay1') => ({
      before: {
        exists: () => beforeVal !== null,
        val: () => beforeVal,
        ref: { key: afterKey }
      },
      after: {
        exists: () => afterVal !== null,
        val: () => afterVal,
        ref: { key: afterKey }
      }
    });

    const withArrival = (arrival, options) => {
      const database = fakeDatabase({ arrivals: arrival === null ? {} : { arr1: arrival } }, options);
      mockAdmin.getDatabase.mockReturnValue(database.db);
      return database;
    };

    const success = (overrides = {}) => makeChange(
      { status: 'pending' },
      { status: 'success', arrivalReference: 'arr1', amount: 1600, ...overrides }
    );

    // Nothing written: no committed transaction with a value, no update or set.
    const expectNothingWritten = database => {
      expect(database.updates).toEqual([]);
      database.transactions.forEach(record => {
        expect(record.attempts[record.attempts.length - 1] ?? undefined).toBeUndefined();
      });
    };

    it('returns null when before does not exist', async () => {
      const change = makeChange(null, { status: 'success', arrivalReference: 'arr1' });
      const result = await mockCapturedHandler({ data: change });
      expect(result).toBeNull();
    });

    it('returns null when after does not exist', async () => {
      const change = makeChange({ status: 'pending' }, null);
      const result = await mockCapturedHandler({ data: change });
      expect(result).toBeNull();
    });

    it('returns when status did not change to success', async () => {
      const change = makeChange(
        { status: 'pending' },
        { status: 'pending', arrivalReference: 'arr1' }
      );
      const result = await mockCapturedHandler({ data: change });
      expect(result).toBeUndefined();
      expect(mockAdmin.getDatabase).not.toHaveBeenCalled();
    });

    it('logs info and returns early when arrivalReference is missing', async () => {
      const change = makeChange(
        { status: 'pending' },
        { status: 'success' }  // no arrivalReference
      );
      await mockCapturedHandler({ data: change });
      expect(mockLogger.info).toHaveBeenCalled();
      expect(mockAdmin.getDatabase).not.toHaveBeenCalled();
    });

    it('logs info and returns early when the arrival does not exist', async () => {
      const database = withArrival(null);

      await mockCapturedHandler({ data: success({ arrivalReference: 'gone' }) });

      expect(mockLogger.info).toHaveBeenCalled();
      expect(database.transactions).toEqual([]);
      expectNothingWritten(database);
    });

    it('updates arrival payment status when status changes to success and amount matches', async () => {
      const database = withArrival({ paymentMethod: { status: 'pending', method: 'card' }, feeTotalGross: 16 });

      await mockCapturedHandler({ data: success() });

      expect(database.transactions).toHaveLength(1);
      expect(database.transactions[0].committed).toBe(true);
      expect(database.tree.arrivals.arr1.paymentMethod).toEqual({ status: 'completed', method: 'card' });
      expect(database.updates).toEqual([]);
    });

    it('does not complete when the paid amount does not match the arrival fee', async () => {
      const database = withArrival({ paymentMethod: { status: 'pending', method: 'card' }, feeTotalGross: 16 });

      // 1 cent paid against a 16.00 fee (1600 cents)
      await mockCapturedHandler({ data: success({ amount: 1 }) });

      expect(database.transactions).toEqual([]);
      expectNothingWritten(database);
      expect(database.tree.arrivals.arr1.paymentMethod).toEqual({ status: 'pending', method: 'card' });
      expect(mockLogger.warn).toHaveBeenCalled();
    });

    it('does not complete when the arrival has no recorded fee', async () => {
      const database = withArrival({ paymentMethod: { status: 'pending', method: 'card' } });

      await mockCapturedHandler({ data: success() });

      expect(database.transactions).toEqual([]);
      expectNothingWritten(database);
      expect(mockLogger.warn).toHaveBeenCalled();
    });

    it('does not update when arrival payment method is not pending', async () => {
      const database = withArrival({ paymentMethod: { status: 'completed' }, feeTotalGross: 16 });

      await mockCapturedHandler({ data: success() });

      expectNothingWritten(database);
      expect(database.tree.arrivals.arr1.paymentMethod).toEqual({ status: 'completed' });
    });

    it('throws and logs error when database update fails', async () => {
      withArrival(
        { paymentMethod: { status: 'pending', method: 'card' }, feeTotalGross: 16 },
        { transactionFailure: new Error('DB error') }
      );

      await expect(mockCapturedHandler({ data: success() })).rejects.toThrow('DB error');
      expect(mockLogger.error).toHaveBeenCalled();
    });

    describe('where the server computes the fees (a landing fee strategy is set)', () => {
      // LSZE prices HB-PIV (registry: 1157 kg, Flugzeug), one private
      // landing, at CHF 30.
      const PIV = {
        immatriculation: 'HBPIV', mtow: 1157, flightType: 'private', aircraftCategory: 'Flugzeug', landingCount: 1,
      };
      const withPricedArrival = (arrival, strategy = 'lsze') => {
        const database = fakeDatabase({
          settings: { landingFeesStrategy: strategy },
          aircrafts: { HBPIV: { mtow: 1157, category: 'Flugzeug' } },
          arrivals: { arr1: { ...PIV, ...arrival } },
        });
        mockAdmin.getDatabase.mockReturnValue(database.db);
        return database;
      };

      it('does not complete a payment of a stored fee the payer lowered', async () => {
        const database = withPricedArrival({ paymentMethod: { method: 'checkout', status: 'pending' }, feeTotalGross: 0.5 });

        await mockCapturedHandler({ data: success({ amount: 50, method: 'checkout' }) });

        expectNothingWritten(database);
        expect(database.tree.arrivals.arr1.paymentMethod).toEqual({ method: 'checkout', status: 'pending' });
        expect(mockLogger.warn).toHaveBeenCalled();
      });

      it('completes a payment of the fee the server computes', async () => {
        const database = withPricedArrival({ paymentMethod: { method: 'card', status: 'pending' }, feeTotalGross: 30 });

        await mockCapturedHandler({ data: success({ amount: 3000, method: 'card' }) });

        expect(database.tree.arrivals.arr1.paymentMethod).toEqual({ method: 'card', status: 'completed' });
      });

      it('completes a payment of the computed fee while the stored fee is being rewritten', async () => {
        const database = withPricedArrival({ paymentMethod: { method: 'card', status: 'pending' }, feeTotalGross: 0.5 });

        await mockCapturedHandler({ data: success({ amount: 3000, method: 'card' }) });

        expect(database.tree.arrivals.arr1.paymentMethod).toEqual({ method: 'card', status: 'completed' });
      });

      it('does not complete when the fee cannot be computed, and says so', async () => {
        const database = withPricedArrival({ paymentMethod: { method: 'card', status: 'pending' }, feeTotalGross: 30 }, 'unknown');

        await expect(mockCapturedHandler({ data: success({ amount: 3000, method: 'card' }) })).rejects.toThrow();

        expectNothingWritten(database);
        expect(database.tree.arrivals.arr1.paymentMethod).toEqual({ method: 'card', status: 'pending' });
        expect(mockLogger.error).toHaveBeenCalled();
      });

      it('does not complete when the server computes no fee', async () => {
        const database = withPricedArrival({
          paymentMethod: { method: 'card', status: 'pending' }, feeTotalGross: 30, flightType: undefined,
        });

        await mockCapturedHandler({ data: success({ amount: 3000, method: 'card' }) });

        expectNothingWritten(database);
        expect(mockLogger.warn).toHaveBeenCalled();
      });
    });

    describe('in a transaction on the payment method, recording the paid method', () => {
      it('completes a terminal payment as card', async () => {
        const database = withArrival({ paymentMethod: { method: 'card', status: 'pending' }, feeTotalGross: 16 });

        await mockCapturedHandler({ data: success({ method: 'card' }) });

        expect(database.tree.arrivals.arr1.paymentMethod).toEqual({ method: 'card', status: 'completed' });
      });

      it('records the online payment that was paid when the arrival had the terminal chosen again', async () => {
        const database = withArrival({ paymentMethod: { method: 'card', status: 'pending' }, feeTotalGross: 16 });

        await mockCapturedHandler({ data: success({ method: 'checkout' }) });

        expect(database.tree.arrivals.arr1.paymentMethod).toEqual({ method: 'checkout', status: 'completed' });
      });

      it('keeps the stored method for an entry of another or no method', async () => {
        const other = withArrival({ paymentMethod: { method: 'checkout', status: 'pending' }, feeTotalGross: 16 });
        await mockCapturedHandler({ data: success({ method: 'other' }) });
        expect(other.tree.arrivals.arr1.paymentMethod).toEqual({ method: 'checkout', status: 'completed' });

        const none = withArrival({ paymentMethod: { method: 'card', status: 'pending' }, feeTotalGross: 16 });
        await mockCapturedHandler({ data: success() });
        expect(none.tree.arrivals.arr1.paymentMethod).toEqual({ method: 'card', status: 'completed' });
      });

      it('keeps other children of the payment method', async () => {
        const database = withArrival({ paymentMethod: { method: 'checkout', status: 'pending', note: 'x' }, feeTotalGross: 16 });

        await mockCapturedHandler({ data: success({ method: 'checkout' }) });

        expect(database.tree.arrivals.arr1.paymentMethod).toEqual({ method: 'checkout', status: 'completed', note: 'x' });
      });

      it('runs on arrivals/<ref>/paymentMethod without applying attempts locally', async () => {
        const database = withArrival({ paymentMethod: { method: 'card', status: 'pending' }, feeTotalGross: 16 });

        await mockCapturedHandler({ data: success() });

        expect(database.transactions.map(({ path, applyLocally }) => [path, applyLocally]))
          .toEqual([[PAYMENT_METHOD_PATH, false]]);
        // Nothing cached: the first attempt sees null and returns null.
        expect(database.transactions[0].attempts[0]).toBeNull();
      });

      it('does not overwrite a method chosen between the read and the transaction', async () => {
        const database = withArrival(
          { paymentMethod: { method: 'card', status: 'pending' }, feeTotalGross: 16 },
          { changeBeforeTransaction: { [PAYMENT_METHOD_PATH]: { method: 'invoice', invoiceRecipientName: 'Fluggruppe A' } } }
        );

        await mockCapturedHandler({ data: success({ method: 'card' }) });

        expect(database.transactions).toHaveLength(1);
        expect(database.transactions[0].committed).toBe(false);
        expect(database.tree.arrivals.arr1.paymentMethod).toEqual({ method: 'invoice', invoiceRecipientName: 'Fluggruppe A' });
        expect(JSON.stringify(mockLogger.info.mock.calls)).toContain('not-pending');
      });

      it.each([
        ['cash', { method: 'cash' }],
        ['an invoice', { method: 'invoice', invoiceRecipientName: 'Fluggruppe A' }],
        ['a pending external method', { method: 'twint_external', status: 'pending' }],
        ['a completed payment', { method: 'card', status: 'completed' }],
      ])('leaves %s alone', async (label, paymentMethod) => {
        const database = withArrival({ paymentMethod, feeTotalGross: 16 });

        await mockCapturedHandler({ data: success({ method: 'card' }) });

        expect(database.tree.arrivals.arr1.paymentMethod).toEqual(paymentMethod);
        expect(database.updates).toEqual([]);
        database.transactions.forEach(record => expect(record.committed).toBe(false));
      });

      it('writes nothing for an arrival without a payment method', async () => {
        const database = withArrival({ feeTotalGross: 16 });

        await mockCapturedHandler({ data: success({ method: 'card' }) });

        expect(database.tree.arrivals.arr1).toEqual({ feeTotalGross: 16 });
        expect(database.updates).toEqual([]);
      });

      it.each([
        ['a/b'], ['../settings'], ['a.b'], ['a#b'], ['k'.repeat(129)],
      ])('reads and writes nothing for the arrival reference %p', async arrivalReference => {
        const database = withArrival({ paymentMethod: { method: 'card', status: 'pending' }, feeTotalGross: 16 });

        await mockCapturedHandler({ data: success({ arrivalReference }) });

        expect(database.db.ref).not.toHaveBeenCalled();
        expect(database.transactions).toEqual([]);
        expect(mockLogger.info.mock.calls.length + mockLogger.warn.mock.calls.length).toBeGreaterThan(0);
      });

      it('logs ids only, never the e-mail', async () => {
        withArrival({ paymentMethod: { method: 'card', status: 'pending' }, feeTotalGross: 16, email: 'pilot@example.com' });

        await mockCapturedHandler({ data: success({ method: 'card', email: 'pilot@example.com' }) });

        const logged = JSON.stringify([mockLogger.info.mock.calls, mockLogger.warn.mock.calls, mockLogger.error.mock.calls]);
        expect(logged).not.toContain('pilot@example.com');
      });
    });
  });
});
