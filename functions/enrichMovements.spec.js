'use strict';

// Capture handlers registered by the module
const mockCapturedHandlers = {};

jest.mock('firebase-functions/v2/database', () => ({
  onValueCreated: jest.fn((opts, handler) => {
    mockCapturedHandlers[`onCreate:${opts.ref}`] = handler;
  }),
  onValueWritten: jest.fn((opts, handler) => {
    mockCapturedHandlers[`onWrite:${opts.ref}`] = handler;
  })
}));

jest.mock('firebase-functions/v2', () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    log: jest.fn()
  }
}));

jest.mock('firebase-functions/params', () => ({
  defineString: jest.fn(name => ({ name }))
}));

const mockOnce = jest.fn();
const mockRef = jest.fn();

jest.mock('firebase-admin/database', () => ({
  getDatabase: jest.fn(() => ({
    ref: mockRef
  }))
}));

const { logger } = require('firebase-functions/v2');

require('./enrichMovements');

// Models ref.transaction() of the Admin SDK: the function first gets the
// SDK's empty cache (null); if the server holds something else, the server
// refuses and the SDK calls the function again with the stored value. The
// stored value after the commit is the function's last result. `stored`
// is the movement in the database when the transaction runs.
const transactionOn = stored => jest.fn(async apply => {
  let result = apply(null);
  if (stored !== null) {
    result = apply(stored);
  }
  return {
    committed: true,
    snapshot: { exists: () => result !== null, val: () => result }
  };
});

// The value a transaction stored, or undefined if none ran
const storedBy = transaction => transaction.mock.results.length === 0
  ? undefined
  : transaction.mock.results[0].value.then(({ snapshot }) => snapshot.val());

// getDatabase().ref('aerodromes').child(icao).once('value') answers with
// `aerodromeSnapshot`, getDatabase().ref(path).child(key).transaction()
// with `transaction`
const mockDatabase = (aerodromeSnapshot, transaction) => {
  const movementChild = jest.fn(() => ({ transaction }));
  mockRef.mockImplementation(path => {
    if (path === 'aerodromes') {
      return {
        child: jest.fn(() => ({
          once: jest.fn().mockResolvedValue(aerodromeSnapshot)
        }))
      };
    }
    return { child: movementChild };
  });
  return movementChild;
};

const aerodrome = data => ({ exists: () => true, val: () => data });

describe('functions/enrichMovements', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  const ZURICH = { name: 'Zurich', country: 'CH', timezone: 'Europe/Zurich' };

  const createDeparture = (key, movement) =>
    mockCapturedHandlers['onCreate:/departures/{departureId}']({
      data: { ref: { key }, val: () => movement }
    });

  describe('getEnrichedData (via enrichMovementWithAerodromeMetadata)', () => {
    it('enriches departure with aerodrome data when aerodrome exists', async () => {
      const movement = { location: 'lszh', immatriculation: 'HBKOF' };
      const transaction = transactionOn(movement);
      mockDatabase(aerodrome(ZURICH), transaction);

      await createDeparture('mov-001', movement);

      await expect(storedBy(transaction)).resolves.toEqual({
        location: 'lszh',
        immatriculation: 'HBKOF',
        locationName: 'Zurich',
        locationCountry: 'CH',
        locationTimezone: 'Europe/Zurich'
      });
      expect(logger.info).toHaveBeenCalledWith(
        'Enriched departure mov-001 with aerodrome metadata for LSZH: Zurich, CH'
      );
    });

    it('converts location to uppercase for ICAO lookup', async () => {
      const childMock = jest.fn(() => ({
        once: jest.fn().mockResolvedValue(aerodrome(ZURICH))
      }));
      const transaction = transactionOn({ location: 'lszh' });
      mockRef.mockImplementation(path => path === 'aerodromes'
        ? { child: childMock }
        : { child: jest.fn(() => ({ transaction })) });

      await createDeparture('mov-002', { location: 'lszh' });

      expect(childMock).toHaveBeenCalledWith('LSZH');
    });

    it('clears enriched data when aerodrome is not found', async () => {
      const movement = {
        location: 'XXXX',
        locationName: 'Old',
        locationCountry: 'CH',
        locationTimezone: 'Europe/Zurich'
      };
      const transaction = transactionOn(movement);
      mockDatabase({ exists: () => false, val: () => null }, transaction);

      await createDeparture('mov-003', movement);

      await expect(storedBy(transaction)).resolves.toEqual({
        location: 'XXXX',
        locationName: null,
        locationCountry: null,
        locationTimezone: null
      });
    });

    it('handles missing optional aerodrome fields with null', async () => {
      const transaction = transactionOn({ location: 'LSZH' });
      mockDatabase(aerodrome({ name: 'Zurich' }), transaction);

      await createDeparture('mov-004', { location: 'LSZH' });

      await expect(storedBy(transaction)).resolves.toEqual({
        location: 'LSZH',
        locationName: 'Zurich',
        locationCountry: null,
        locationTimezone: null
      });
    });

    it('does not write when data has not changed', async () => {
      const movement = {
        location: 'LSZH',
        locationName: 'Zurich',
        locationCountry: 'CH',
        locationTimezone: 'Europe/Zurich'
      };
      const transaction = transactionOn(movement);
      mockDatabase(aerodrome(ZURICH), transaction);

      await createDeparture('mov-005', movement);

      expect(transaction).not.toHaveBeenCalled();
    });

    it('skips enrichment when movement has no location', async () => {
      mockRef.mockImplementation(() => ({
        child: jest.fn(() => ({ once: mockOnce }))
      }));

      await createDeparture('mov-006', {});

      expect(mockOnce).not.toHaveBeenCalled();
      expect(mockRef).not.toHaveBeenCalled();
    });

    it('skips enrichment when movement is null', async () => {
      mockRef.mockImplementation(() => ({
        child: jest.fn(() => ({ once: mockOnce }))
      }));

      await createDeparture('mov-007', null);

      expect(mockOnce).not.toHaveBeenCalled();
    });

    it('throws and rethrows on database error', async () => {
      mockRef.mockImplementation(() => ({
        child: jest.fn(() => ({
          once: jest.fn().mockRejectedValue(new Error('DB error'))
        }))
      }));

      await expect(createDeparture('mov-008', { location: 'LSZH' }))
        .rejects.toThrow('DB error');
    });

    it('rethrows when the transaction fails', async () => {
      const transaction = jest.fn().mockRejectedValue(new Error('TX error'));
      mockDatabase(aerodrome(ZURICH), transaction);

      await expect(createDeparture('mov-009', { location: 'LSZH' }))
        .rejects.toThrow('TX error');
    });
  });

  describe('a movement changed while the trigger runs', () => {
    it('does not recreate a movement deleted before the write', async () => {
      // The trigger got the created movement, the user deleted it before
      // the trigger wrote: the database holds nothing at that key.
      const transaction = transactionOn(null);
      mockDatabase(aerodrome(ZURICH), transaction);

      await createDeparture('mov-010', { location: 'LSZH' });

      await expect(storedBy(transaction)).resolves.toBeNull();
      expect(logger.info).toHaveBeenCalledWith(
        'departure mov-010 no longer exists, skipping enrichment'
      );
      expect(logger.info).not.toHaveBeenCalledWith(
        expect.stringContaining('Enriched departure mov-010')
      );
    });

    it('keeps changes made after the trigger read the movement', async () => {
      // The trigger got the movement as created; the stored one has been
      // corrected since. The enrichment adds to the stored one.
      const transaction = transactionOn({
        location: 'LSZH',
        immatriculation: 'HBKOF',
        remarks: 'corrected'
      });
      mockDatabase(aerodrome(ZURICH), transaction);

      await createDeparture('mov-011', {
        location: 'LSZH',
        immatriculation: 'HBKOG'
      });

      await expect(storedBy(transaction)).resolves.toEqual({
        location: 'LSZH',
        immatriculation: 'HBKOF',
        remarks: 'corrected',
        locationName: 'Zurich',
        locationCountry: 'CH',
        locationTimezone: 'Europe/Zurich'
      });
    });

    it('leaves a movement whose location changed since the event', async () => {
      // The event saw LSZH; the location is LSGG by now and the trigger of
      // that change enriches it. The Zurich data must not land on it.
      const stored = {
        location: 'LSGG',
        locationName: 'Geneva',
        locationCountry: 'CH',
        locationTimezone: 'Europe/Zurich'
      };
      const transaction = transactionOn(stored);
      mockDatabase(aerodrome(ZURICH), transaction);

      await createDeparture('mov-013', { location: 'LSZH' });

      await expect(storedBy(transaction)).resolves.toEqual(stored);
      expect(logger.info).toHaveBeenCalledWith(
        'departure mov-013 has another location by now, skipping enrichment'
      );
      expect(logger.info).not.toHaveBeenCalledWith(
        expect.stringContaining('Enriched departure mov-013')
      );
    });

    it('answers the empty cache with null, never aborts', () => {
      // An undefined result would abort the transaction before the SDK
      // has seen the stored movement.
      const transaction = transactionOn({ location: 'LSZH' });
      mockDatabase(aerodrome(ZURICH), transaction);

      return createDeparture('mov-012', { location: 'LSZH' }).then(() => {
        const apply = transaction.mock.calls[0][0];
        expect(apply(null)).toBeNull();
      });
    });
  });

  describe('enrichOnCreate for arrivals', () => {
    it('uses arrivals path when enriching arrival', async () => {
      const transaction = transactionOn({ location: 'LSZB' });
      const movementChild = mockDatabase(
        aerodrome({ name: 'Bern', country: 'CH', timezone: 'Europe/Zurich' }),
        transaction
      );

      const handler = mockCapturedHandlers['onCreate:/arrivals/{arrivalId}'];
      await handler({
        data: { ref: { key: 'arr-001' }, val: () => ({ location: 'LSZB' }) }
      });

      expect(mockRef).toHaveBeenCalledWith('arrivals');
      expect(movementChild).toHaveBeenCalledWith('arr-001');
      await expect(storedBy(transaction)).resolves.toMatchObject({
        locationName: 'Bern'
      });
    });
  });

  describe('handleUpdate / enrichOnUpdate', () => {
    const callEnrichOnWrite = async (beforeVal, afterVal) => {
      const change = {
        before: {
          exists: () => !!beforeVal,
          val: () => beforeVal,
          ref: { key: 'dep-001' }
        },
        after: {
          exists: () => !!afterVal,
          val: () => afterVal,
          ref: { key: 'dep-001' }
        }
      };

      const handler = mockCapturedHandlers['onWrite:/departures/{departureId}'];
      return handler({ data: change });
    };

    it('returns null when before does not exist (create event)', async () => {
      const result = await callEnrichOnWrite(null, { location: 'LSZH' });
      expect(result).toBeNull();
    });

    it('returns null when after does not exist (delete event)', async () => {
      const result = await callEnrichOnWrite({ location: 'LSZH' }, null);
      expect(result).toBeNull();
    });

    it('returns null for an anonymized movement', async () => {
      const result = await callEnrichOnWrite(
        { location: 'LSZH' },
        { location: 'LSGG', anonymized: true }
      );
      expect(result).toBeNull();
      expect(mockRef).not.toHaveBeenCalled();
    });

    it('enriches when location changes', async () => {
      const after = {
        location: 'LSGG',
        locationName: 'Zurich',
        locationCountry: 'CH',
        locationTimezone: 'Europe/Zurich'
      };
      const transaction = transactionOn(after);
      mockDatabase(
        aerodrome({ name: 'Geneva', country: 'CH', timezone: 'Europe/Zurich' }),
        transaction
      );

      await callEnrichOnWrite({ ...after, location: 'LSZH' }, after);

      await expect(storedBy(transaction)).resolves.toMatchObject({
        location: 'LSGG',
        locationName: 'Geneva'
      });
    });

    it('enriches when location metadata is missing', async () => {
      const transaction = transactionOn({ location: 'LSZH' });
      mockDatabase(aerodrome(ZURICH), transaction);

      await callEnrichOnWrite(
        { location: 'LSZH' },
        { location: 'LSZH' } // same location but no metadata yet
      );

      await expect(storedBy(transaction)).resolves.toMatchObject({
        locationName: 'Zurich'
      });
    });

    it('does not enrich when location unchanged and metadata complete', async () => {
      const movement = {
        location: 'LSZH',
        locationName: 'X',
        locationCountry: 'CH',
        locationTimezone: 'TZ'
      };

      await callEnrichOnWrite(movement, { ...movement });

      // No aerodrome lookup or write since location is same and metadata is complete
      expect(mockRef).not.toHaveBeenCalled();
    });
  });
});
