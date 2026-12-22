/** @jest-environment node */
'use strict';

const { frequentAerodromesOf } = require('./frequentAerodromes');
const domain = require('./index');

const OWNER = 'pilot@example.com';
const own = location => ({ location, createdBy: OWNER });
const repeat = (count, movement) => Array.from({ length: count }, () => ({ ...movement }));

describe('functions', () => {
  describe('movements/domain/frequentAerodromes', () => {
    it('gives the owner\'s aerodromes, most frequent first, uppercased', () => {
      const movements = [...repeat(3, own('lszr')), ...repeat(2, own('LSZB')), own('LSGG')];

      expect(frequentAerodromesOf(movements, { email: OWNER, homeIcao: 'LSZT' })).toEqual(['LSZR', 'LSZB', 'LSGG']);
    });

    it('counts only movements created with exactly the owner\'s address', () => {
      const movements = [
        own('LSZB'),
        ...repeat(5, { location: 'LSZR', createdBy: 'PILOT@example.com' }),
        ...repeat(5, { location: 'LSGG', createdBy: 'other@example.com' }),
        ...repeat(5, { location: 'LSZH' }),
      ];

      expect(frequentAerodromesOf(movements, { email: OWNER, homeIcao: 'LSZT' })).toEqual(['LSZB']);
    });

    it('leaves the home aerodrome out, whatever the letter case', () => {
      const movements = [...repeat(4, own('lszt')), ...repeat(3, own('LSZT')), own('LSZR')];

      expect(frequentAerodromesOf(movements, { email: OWNER, homeIcao: 'LSZT' })).toEqual(['LSZR']);
      expect(frequentAerodromesOf(movements, { email: OWNER, homeIcao: 'lszt' })).toEqual(['LSZR']);
    });

    it('orders equal counts alphabetically', () => {
      const movements = [own('LSZR'), own('LSGG'), own('LSZB'), own('LSGG'), own('LSZB')];

      expect(frequentAerodromesOf(movements, { email: OWNER, homeIcao: 'LSZT' })).toEqual(['LSGG', 'LSZB', 'LSZR']);
    });

    it('gives at most five', () => {
      const movements = ['A', 'B', 'C', 'D', 'E', 'F', 'G'].flatMap((code, i) => repeat(10 - i, own(`LS${code}`)));

      expect(frequentAerodromesOf(movements, { email: OWNER, homeIcao: 'LSZT' }))
        .toEqual(['LSA', 'LSB', 'LSC', 'LSD', 'LSE']);
    });

    it('counts only non-empty string locations', () => {
      const movements = [
        own(''), own(null), own(undefined), own(1234), own({ code: 'LSZR' }), own(['LSZR']), own('LSZB'), null,
        'LSZR',
      ];

      expect(frequentAerodromesOf(movements, { email: OWNER, homeIcao: 'LSZT' })).toEqual(['LSZB']);
    });

    it('gives none without an address', () => {
      expect(frequentAerodromesOf([own('LSZB')], { email: null, homeIcao: 'LSZT' })).toEqual([]);
      expect(frequentAerodromesOf([own('LSZB')], { email: '', homeIcao: 'LSZT' })).toEqual([]);
      expect(frequentAerodromesOf([{ location: 'LSZB' }], { email: undefined, homeIcao: 'LSZT' })).toEqual([]);
    });

    it('gives none without movements', () => {
      expect(frequentAerodromesOf([], { email: OWNER, homeIcao: 'LSZT' })).toEqual([]);
    });

    it('leaves nothing out without a home aerodrome', () => {
      expect(frequentAerodromesOf([own('LSZT')], { email: OWNER, homeIcao: null })).toEqual(['LSZT']);
    });

    it('is re-exported by the domain', () => {
      expect(domain.frequentAerodromesOf).toBe(frequentAerodromesOf);
    });
  });
});
