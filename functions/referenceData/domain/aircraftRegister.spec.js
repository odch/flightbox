/** @jest-environment node */
'use strict';

const { aircraftFromStore } = require('./aircraftRegister');

describe('functions', () => {
  describe('referenceData/domain/aircraftRegister', () => {
    it('lists the stored aircraft by registration, without the update time', () => {
      expect(aircraftFromStore({
        HBKOF: { category: 'Flugzeug', mtow: 1000, type: 'DR40', lastUpdated: 1765000000000 },
        HBABC: { category: 'Hubschrauber', mtow: 1406.5, type: 'R44', lastUpdated: 1765000000000 },
      })).toEqual([
        { registration: 'HBABC', type: 'R44', category: 'Hubschrauber', mtow: 1406.5 },
        { registration: 'HBKOF', type: 'DR40', category: 'Flugzeug', mtow: 1000 },
      ]);
    });

    it('leaves out fields that are missing or of another shape', () => {
      expect(aircraftFromStore({
        HBKOF: { category: 'Flugzeug' },
        HBXYZ: { type: '', category: 7, mtow: '1000' },
      })).toEqual([
        { registration: 'HBKOF', category: 'Flugzeug' },
        { registration: 'HBXYZ' },
      ]);
    });

    it('skips entries that are no aircraft', () => {
      expect(aircraftFromStore({ HBKOF: true, HBABC: null, HBXYZ: ['DR40'], HBDEF: { type: 'C172' } })).toEqual([
        { registration: 'HBDEF', type: 'C172' },
      ]);
    });

    it.each([[null], [[]], ['HBKOF'], [42]])('reads %p as an empty register', stored => {
      expect(aircraftFromStore(stored)).toEqual([]);
    });
  });
});
