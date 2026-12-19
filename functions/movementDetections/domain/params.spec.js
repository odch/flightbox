/** @jest-environment node */
'use strict';

const {
  parseDate, parseRowId, parseRegistrationQuery, parseNoQuery,
  ROW_ID_RE, MAX_REGISTRATION_LENGTH, REGISTRATION_INPUT_RE,
} = require('./params');

const invalid = (field, reason) => ({ validationErrors: [{ field, reason }] });

describe('functions', () => {
  describe('movementDetections/domain/params', () => {
    it('has the documented limits', () => {
      expect(MAX_REGISTRATION_LENGTH).toBe(20);
      expect(ROW_ID_RE.source).toBe('^[A-Za-z0-9_-]{1,200}$');
      expect(REGISTRATION_INPUT_RE.source).toBe('^[A-Za-z0-9-]+$');
    });

    describe('parseDate', () => {
      it.each([['2026-07-14'], ['2000-01-01'], ['2099-12-31'], ['2028-02-29']])('accepts %s', date => {
        expect(parseDate(date)).toEqual({ value: date });
      });

      it.each([
        ['2026-02-30'],
        ['2027-02-29'],
        ['2026-7-14'],
        ['2026-07-14T00'],
        ['2026-07-14 '],
        [''],
        ['../x'],
        ['2026/07/14'],
        [20260714],
        [['2026-07-14']],
        [{ date: '2026-07-14' }],
        [undefined],
        [null],
      ])('refuses %p as invalid-format', value => {
        expect(parseDate(value)).toEqual(invalid('date', 'invalid-format'));
      });

      it.each([['1999-12-31'], ['2100-01-01'], ['0001-01-01'], ['9999-12-31']])('refuses %s as out-of-range', date => {
        expect(parseDate(date)).toEqual(invalid('date', 'out-of-range'));
      });
    });

    describe('parseRowId', () => {
      it.each([
        ['m_departure_-Nabc_12'],
        ['c_arrival_-Narr1'],
        ['t_HBTOW2'],
        ['d_adsb_icao_4b0001_T_29000000'],
        ['x_ogn_flarm_dd1001_L_29000000'],
        ['s_adsb_icao_4b0005_L_29713100_1'],
        ['n_departure_-Ndep9'],
        ['a'.repeat(200)],
      ])('accepts %s', rowId => {
        expect(parseRowId(rowId)).toEqual({ value: rowId });
      });

      it.each([
        ['a'.repeat(201)],
        ['a/b'],
        ['a.b'],
        ['a$b'],
        ['a#b'],
        ['a[b]'],
        ['a b'],
        ['..'],
        [''],
        [42],
        [['d_x']],
        [undefined],
      ])('refuses %p as invalid-format', value => {
        expect(parseRowId(value)).toEqual(invalid('rowId', 'invalid-format'));
      });
    });

    describe('parseRegistrationQuery', () => {
      it.each([
        ['HB-XYZ', 'HBXYZ'],
        ['hbxyz', 'HBXYZ'],
        ['HBXYZ', 'HBXYZ'],
        ['D-EABC', 'DEABC'],
        ['A'.repeat(20), 'A'.repeat(20)],
      ])('normalizes %s to %s', (registration, value) => {
        expect(parseRegistrationQuery({ registration })).toEqual({ value });
      });

      it.each([
        ['missing', {}],
        ['empty', { registration: '' }],
      ])('refuses a %s registration as required', (label, query) => {
        expect(parseRegistrationQuery(query)).toEqual(invalid('registration', 'required'));
      });

      it('refuses a missing query as required', () => {
        expect(parseRegistrationQuery(undefined)).toEqual(invalid('registration', 'required'));
      });

      it.each([
        ['a repeated parameter', { registration: ['HBA', 'HBB'] }],
        ['an object', { registration: { a: 'HBA' } }],
        ['a number', { registration: 42 }],
      ])('refuses %s as invalid-format', (label, query) => {
        expect(parseRegistrationQuery(query)).toEqual(invalid('registration', 'invalid-format'));
      });

      it('refuses more than 20 characters as too-long', () => {
        expect(parseRegistrationQuery({ registration: 'A'.repeat(21) })).toEqual(invalid('registration', 'too-long'));
      });

      // The limit is on what the caller sent, before the hyphens are
      // stripped: 21 characters are refused even if 20 would remain.
      it('counts the characters as sent, hyphens included', () => {
        expect(parseRegistrationQuery({ registration: `HB-${'A'.repeat(17)}` }))
          .toEqual({ value: `HB${'A'.repeat(17)}` });
        expect(parseRegistrationQuery({ registration: `HB-${'A'.repeat(18)}` }))
          .toEqual(invalid('registration', 'too-long'));
      });

      it.each([['HB XYZ'], ['HB.X'], ['HB/X'], ['HB_XYZ'], ['HBXYZ\n'], ['---'], ['-'], ['ÄBC']])(
        'refuses %p as invalid-format', registration => {
          expect(parseRegistrationQuery({ registration })).toEqual(invalid('registration', 'invalid-format'));
        });

      it('refuses any other parameter without echoing its name', () => {
        const result = parseRegistrationQuery({ registration: 'HBXYZ', secretName: '1' });
        expect(result).toEqual(invalid('query', 'unknown-parameter'));
        expect(JSON.stringify(result)).not.toContain('secretName');
      });

      it('lists every failing field', () => {
        const result = parseRegistrationQuery({ registration: 'A'.repeat(21), other: 'x' });
        expect(result.validationErrors).toHaveLength(2);
        expect(result.validationErrors).toEqual(expect.arrayContaining([
          { field: 'registration', reason: 'too-long' },
          { field: 'query', reason: 'unknown-parameter' },
        ]));
        expect(result.value).toBeUndefined();
      });
    });

    describe('parseNoQuery', () => {
      it('accepts no parameters', () => {
        [{}, undefined].forEach(query => {
          const result = parseNoQuery(query);
          expect(result).toHaveProperty('value');
          expect(result.validationErrors).toBeUndefined();
        });
      });

      it('refuses any parameter without echoing its name', () => {
        const result = parseNoQuery({ a: '1' });
        expect(result).toEqual(invalid('query', 'unknown-parameter'));
        expect(JSON.stringify(result)).not.toContain('"a"');
      });

      it('refuses several parameters with one error', () => {
        expect(parseNoQuery({ a: '1', b: '2' })).toEqual(invalid('query', 'unknown-parameter'));
      });
    });
  });
});
