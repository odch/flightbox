/** @jest-environment node */
'use strict';

const { icaoOf, aerodromesFromStore, aerodromeFromStore } = require('./aerodromes');

const STORED = {
  LSZT: { name: 'LOMMIS', country: 'CH', timezone: 'Europe/Zurich', lastUpdated: 1765000000000 },
  EDNY: { name: 'FRIEDRICHSHAFEN', country: 'DE', timezone: 'Europe/Berlin', lastUpdated: 1765000000000 },
};

describe('functions', () => {
  describe('referenceData/domain/aerodromes', () => {
    it('takes a code in capitals', () => {
      expect(icaoOf(' lszt ')).toEqual({ icao: 'LSZT' });
      expect(icaoOf('LS')).toEqual({ icao: 'LS' });
      expect(icaoOf('ABCDEFGH')).toEqual({ icao: 'ABCDEFGH' });
    });

    it.each([[''], ['L'], ['ABCDEFGHI'], ['LS-ZT'], ['LSZT/x'], ['__proto__'], [null], [42]])(
      'refuses the code %p', value => {
        expect(icaoOf(value)).toEqual({ validationErrors: [{ field: 'icao', reason: 'invalid' }] });
      });

    it('lists the stored aerodromes by code, without the update time', () => {
      expect(aerodromesFromStore(STORED)).toEqual([
        { icao: 'EDNY', name: 'FRIEDRICHSHAFEN', country: 'DE', timezone: 'Europe/Berlin' },
        { icao: 'LSZT', name: 'LOMMIS', country: 'CH', timezone: 'Europe/Zurich' },
      ]);
    });

    it('leaves out fields of another shape and entries that are no aerodromes', () => {
      expect(aerodromesFromStore({ LSZT: { name: 'LOMMIS', country: 41 }, LSZR: true, LSPV: null })).toEqual([
        { icao: 'LSZT', name: 'LOMMIS' },
      ]);
    });

    it.each([[null], [[]], ['LSZT']])('reads %p as no aerodromes', stored => {
      expect(aerodromesFromStore(stored)).toEqual([]);
      expect(aerodromeFromStore(stored, 'LSZT')).toBeNull();
    });

    it('finds one aerodrome', () => {
      expect(aerodromeFromStore(STORED, 'LSZT')).toEqual({
        icao: 'LSZT', name: 'LOMMIS', country: 'CH', timezone: 'Europe/Zurich',
      });
      expect(aerodromeFromStore(STORED, 'LSZR')).toBeNull();
      expect(aerodromeFromStore(STORED, 'constructor')).toBeNull();
      expect(aerodromeFromStore({ LSZR: true }, 'LSZR')).toBeNull();
    });
  });
});
