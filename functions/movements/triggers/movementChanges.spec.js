/** @jest-environment node */
'use strict';

const mockCaptured = {};
const mockWrites = [];
const mockState = { failWrite: null };

jest.mock('firebase-functions/v2/database', () => ({
  onValueWritten: jest.fn((opts, handler) => {
    mockCaptured[opts.ref] = { opts, handler };
    return handler;
  }),
}));
jest.mock('firebase-functions/params', () => ({
  defineString: jest.fn((name, opts) => ({ name, ...(opts || {}) })),
}));
jest.mock('firebase-admin/database', () => ({
  getDatabase: jest.fn(() => ({
    ref: path => ({
      set: async value => {
        mockWrites.push({ path, method: 'set', value });
        if (mockState.failWrite) {
          throw mockState.failWrite;
        }
      },
      once: async () => {
        throw new Error('the change marker is bumped without a read');
      },
      transaction: async () => {
        throw new Error('the change marker is bumped without a transaction');
      },
    }),
  })),
  ServerValue: { increment: jest.fn(delta => ({ '.sv': { increment: delta } })) },
}));

const { onValueWritten } = require('firebase-functions/v2/database');
const { defineString } = require('firebase-functions/params');
const triggers = require('./movementChanges');

const OPTIONS = {
  region: '{{ params.RTDB_REGION }}',
  instance: '{{ params.RTDB_INSTANCE }}',
};

const snap = value => ({ exists: () => value !== null, val: () => value });
const event = (before, after, params = {}) => ({ data: { before: snap(before), after: snap(after) }, params });

const BUMP = { path: 'movementChanges/version', method: 'set', value: { '.sv': { increment: 1 } } };

beforeEach(() => {
  mockWrites.length = 0;
  mockState.failWrite = null;
});

describe('functions', () => {
  describe('movements/triggers/movementChanges', () => {
    it('reads the database instance and region from the params, the region defaulting to europe-west1', () => {
      expect(defineString).toHaveBeenCalledWith('RTDB_INSTANCE');
      expect(defineString).toHaveBeenCalledWith('RTDB_REGION', { default: 'europe-west1' });
    });

    it('registers one trigger each on departures, arrivals and the associations', () => {
      expect(onValueWritten).toHaveBeenCalledTimes(3);
      expect(Object.keys(mockCaptured).sort()).toEqual([
        '/arrivals/{movementId}',
        '/departures/{movementId}',
        '/movementAssociations/{collection}/{movementKey}',
      ]);
      expect(mockCaptured['/departures/{movementId}'].opts).toEqual({ ...OPTIONS, ref: '/departures/{movementId}' });
      expect(mockCaptured['/arrivals/{movementId}'].opts).toEqual({ ...OPTIONS, ref: '/arrivals/{movementId}' });
      expect(mockCaptured['/movementAssociations/{collection}/{movementKey}'].opts).toEqual({
        ...OPTIONS, ref: '/movementAssociations/{collection}/{movementKey}',
      });
    });

    it('exports the three triggers under their deploy names', () => {
      expect(triggers.movementChangesOnDepartureWrite).toBe(mockCaptured['/departures/{movementId}'].handler);
      expect(triggers.movementChangesOnArrivalWrite).toBe(mockCaptured['/arrivals/{movementId}'].handler);
      expect(triggers.movementChangesOnAssociationWrite)
        .toBe(mockCaptured['/movementAssociations/{collection}/{movementKey}'].handler);
    });

    describe.each([
      ['departures', '/departures/{movementId}', { movementId: 'd1' }],
      ['arrivals', '/arrivals/{movementId}', { movementId: 'a1' }],
      ['associations', '/movementAssociations/{collection}/{movementKey}', { collection: 'departures', movementKey: 'd1' }],
    ])('a write to the %s', (name, ref, params) => {
      const handler = () => mockCaptured[ref].handler;

      it('bumps the change marker once on a create', async () => {
        await handler()(event(null, { immatriculation: 'HBKOF' }, params));
        expect(mockWrites).toEqual([BUMP]);
      });

      it('bumps the change marker once on an update', async () => {
        await handler()(event({ immatriculation: 'HBKOF' }, { immatriculation: 'HBKOF', feeTotalGross: 20 }, params));
        expect(mockWrites).toEqual([BUMP]);
      });

      it('bumps the change marker once on a delete', async () => {
        await handler()(event({ immatriculation: 'HBKOF' }, null, params));
        expect(mockWrites).toEqual([BUMP]);
      });

      it('rejects when the bump fails, so the failure is visible', async () => {
        const failure = new Error('unavailable');
        mockState.failWrite = failure;

        await expect(handler()(event(null, { immatriculation: 'HBKOF' }, params))).rejects.toBe(failure);
        expect(mockWrites).toEqual([BUMP]);
      });
    });
  });
});
