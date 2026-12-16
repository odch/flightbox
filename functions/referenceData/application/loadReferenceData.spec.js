/** @jest-environment node */
'use strict';

const referenceData = require('./loadReferenceData');

const memoryStore = (values = {}) => ({
  load: jest.fn(async register => values[register] ?? null),
});

describe('functions', () => {
  describe('referenceData/application/loadReferenceData', () => {
    it('loads the aircraft register', async () => {
      const store = memoryStore({ aircrafts: { HBKOF: { type: 'DR40', category: 'Flugzeug', mtow: 1000 } } });

      expect(await referenceData.loadAircraftRegister({ store })).toEqual({
        ok: true,
        aircraft: [{ registration: 'HBKOF', type: 'DR40', category: 'Flugzeug', mtow: 1000 }],
      });
      expect(store.load).toHaveBeenCalledWith('aircrafts');
    });

    it('loads the aerodromes', async () => {
      const store = memoryStore({ aerodromes: { LSZT: { name: 'LOMMIS', country: 'CH' } } });

      expect(await referenceData.loadAerodromes({ store })).toEqual({
        ok: true,
        aerodromes: [{ icao: 'LSZT', name: 'LOMMIS', country: 'CH' }],
      });
      expect(store.load).toHaveBeenCalledWith('aerodromes');
    });

    it('answers empty registers when none are stored', async () => {
      expect(await referenceData.loadAircraftRegister({ store: memoryStore() })).toEqual({ ok: true, aircraft: [] });
      expect(await referenceData.loadAerodromes({ store: memoryStore() })).toEqual({ ok: true, aerodromes: [] });
    });

    it('finds an aerodrome, or reports it as not found', async () => {
      const store = memoryStore({ aerodromes: { LSZT: { name: 'LOMMIS' } } });

      expect(await referenceData.findAerodrome({ store, icao: 'LSZT' })).toEqual({
        ok: true, aerodrome: { icao: 'LSZT', name: 'LOMMIS' },
      });
      expect(await referenceData.findAerodrome({ store, icao: 'LSZR' })).toEqual({
        ok: false, code: 'not-found', reason: 'aerodrome-not-found',
      });
    });
  });
});
