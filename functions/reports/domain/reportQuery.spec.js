'use strict';

const { reportQueryOf, reportMonthRange, REASONS } = require('./reportQuery');
const { monthRange } = require('../airstat/zurichTime');

const INTERNAL = { flags: ['internal'] };
// The airstat CSV: the internal flag and the delimiter of the file
const AIRSTAT = { flags: ['internal'], withDelimiter: true };
const errorsOf = (...validationErrors) => ({ validationErrors });

// Express 5 hands the routes a query object without a prototype
function nullPrototypeQuery(entries) {
  const query = Object.create(null);
  entries.forEach(([key, value]) => {
    query[key] = value;
  });
  return query;
}

describe('functions', () => {
  describe('reports/domain/reportQuery', () => {
    it('names the reasons of the validation errors', () => {
      expect(REASONS).toEqual({
        REQUIRED: 'required',
        INVALID_FORMAT: 'invalid-format',
        NOT_ALLOWED: 'not-allowed',
        UNKNOWN_FIELD: 'unknown-field',
      });
      expect(Object.isFrozen(REASONS)).toBe(true);
    });

    describe('year and month', () => {
      it('reads year and month as numbers', () => {
        expect(reportQueryOf({ year: '2026', month: '9' })).toEqual({ query: { year: 2026, month: 9 } });
      });

      it('reads a query object without a prototype, as Express gives it', () => {
        expect(reportQueryOf(nullPrototypeQuery([['year', '2026'], ['month', '10']])))
          .toEqual({ query: { year: 2026, month: 10 } });
      });

      it.each([
        ['09', 9],
        ['12', 12],
        ['1', 1],
        ['01', 1],
      ])('accepts the month %j', (month, expected) => {
        expect(reportQueryOf({ year: '2026', month })).toEqual({ query: { year: 2026, month: expected } });
      });

      it.each([
        ['2000', 2000],
        ['2099', 2099],
      ])('accepts the year %j at the bound of the engine', (year, expected) => {
        expect(reportQueryOf({ year, month: '1' })).toEqual({ query: { year: expected, month: 1 } });
      });

      it('requires the year', () => {
        expect(reportQueryOf({ month: '9' })).toEqual(errorsOf({ field: 'year', reason: 'required' }));
      });

      it('requires the month', () => {
        expect(reportQueryOf({ year: '2026' })).toEqual(errorsOf({ field: 'month', reason: 'required' }));
      });

      it('requires both, the year first', () => {
        expect(reportQueryOf({})).toEqual(errorsOf(
          { field: 'year', reason: 'required' },
          { field: 'month', reason: 'required' },
        ));
      });

      it.each([
        ['26'],
        ['20266'],
        ['2026.0'],
        [' 2026'],
        ['2026 '],
        ['+2026'],
        ['２０２６'],
        ['2026\n'],
        ['2026\n2027'],
        [['2026', '2027']],
        [{ x: '2026' }],
      ])('refuses the year %j as invalid-format', year => {
        expect(reportQueryOf({ year, month: '9' })).toEqual(errorsOf({ field: 'year', reason: 'invalid-format' }));
      });

      it.each([
        ['1999'],
        ['2100'],
        ['0000'],
        ['9999'],
      ])('refuses the year %j outside the years of the engine as not-allowed', year => {
        expect(reportQueryOf({ year, month: '9' })).toEqual(errorsOf({ field: 'year', reason: 'not-allowed' }));
      });

      it.each([
        ['0'],
        ['13'],
        ['00'],
        ['9a'],
        ['009'],
        ['-1'],
        ['9.0'],
        ['9\n'],
        ['\n9'],
        [['9', '10']],
      ])('refuses the month %j as invalid-format', month => {
        expect(reportQueryOf({ year: '2026', month })).toEqual(errorsOf({ field: 'month', reason: 'invalid-format' }));
      });
    });

    describe('flags', () => {
      it('takes no flag unless the route names it: internal is then an unknown field', () => {
        expect(reportQueryOf({ year: '2026', month: '9', internal: 'true' }))
          .toEqual(errorsOf({ field: 'internal', reason: 'unknown-field' }));
        expect(reportQueryOf({ year: '2026', month: '9', internal: 'false' }, { flags: [] }))
          .toEqual(errorsOf({ field: 'internal', reason: 'unknown-field' }));
      });

      // Exactly the keys of the route: no flag the route does not have, no
      // empty error list
      it('answers only year and month, and a flag only where the route has it', () => {
        expect(reportQueryOf({ year: '2026', month: '9' })).toStrictEqual({ query: { year: 2026, month: 9 } });
        expect(reportQueryOf({ year: '2026', month: '9' }, { flags: [] }))
          .toStrictEqual({ query: { year: 2026, month: 9 } });
        expect(reportQueryOf({ year: '2026', month: '9' }, INTERNAL))
          .toStrictEqual({ query: { year: 2026, month: 9, internal: false } });
        expect(reportQueryOf({ month: '9' }, INTERNAL))
          .toStrictEqual({ validationErrors: [{ field: 'year', reason: 'required' }] });
      });

      it('reads a missing flag as false', () => {
        expect(reportQueryOf({ year: '2026', month: '9' }, INTERNAL))
          .toEqual({ query: { year: 2026, month: 9, internal: false } });
      });

      it.each([
        ['true', true],
        ['false', false],
      ])('reads the flag %j as a boolean', (internal, expected) => {
        expect(reportQueryOf({ year: '2026', month: '9', internal }, INTERNAL))
          .toEqual({ query: { year: 2026, month: 9, internal: expected } });
      });

      it.each([
        ['1'],
        ['0'],
        ['TRUE'],
        ['True'],
        ['yes'],
        [''],
        [['true', 'true']],
      ])('refuses the flag %j as not-allowed', internal => {
        expect(reportQueryOf({ year: '2026', month: '9', internal }, INTERNAL))
          .toEqual(errorsOf({ field: 'internal', reason: 'not-allowed' }));
      });
    });

    describe('delimiter', () => {
      it('takes no delimiter unless the route asks for it: it is then an unknown field', () => {
        expect(reportQueryOf({ year: '2026', month: '9', delimiter: 'comma' }))
          .toEqual(errorsOf({ field: 'delimiter', reason: 'unknown-field' }));
        expect(reportQueryOf({ year: '2026', month: '9', delimiter: 'semicolon' }, INTERNAL))
          .toEqual(errorsOf({ field: 'delimiter', reason: 'unknown-field' }));
        expect(reportQueryOf({ year: '2026', month: '9', delimiter: 'comma' }, { flags: [], withDelimiter: false }))
          .toEqual(errorsOf({ field: 'delimiter', reason: 'unknown-field' }));
      });

      it('answers no delimiter where the route has none', () => {
        expect(reportQueryOf({ year: '2026', month: '9' }, { flags: [], withDelimiter: false }))
          .toStrictEqual({ query: { year: 2026, month: 9 } });
      });

      it('reads a missing delimiter as the comma', () => {
        expect(reportQueryOf({ year: '2026', month: '9' }, AIRSTAT))
          .toStrictEqual({ query: { year: 2026, month: 9, internal: false, delimiter: ',' } });
      });

      it.each([
        ['comma', ','],
        ['semicolon', ';'],
      ])('reads the delimiter %j as the character of the file', (delimiter, expected) => {
        expect(reportQueryOf({ year: '2026', month: '9', internal: 'true', delimiter }, AIRSTAT))
          .toStrictEqual({ query: { year: 2026, month: 9, internal: true, delimiter: expected } });
      });

      it('reads the delimiter from a query object without a prototype', () => {
        const query = nullPrototypeQuery([['delimiter', 'semicolon'], ['year', '2026'], ['month', '9']]);

        expect(reportQueryOf(query, AIRSTAT))
          .toStrictEqual({ query: { year: 2026, month: 9, internal: false, delimiter: ';' } });
      });

      it.each([
        [','],
        [';'],
        ['Comma'],
        ['SEMICOLON'],
        ['tab'],
        ['\t'],
        [''],
        [' comma'],
        ['comma\n'],
        ['toString'],
        ['__proto__'],
        [['comma', 'comma']],
        [{ x: 'comma' }],
      ])('refuses the delimiter %j as not-allowed', delimiter => {
        expect(reportQueryOf({ year: '2026', month: '9', delimiter }, AIRSTAT))
          .toEqual(errorsOf({ field: 'delimiter', reason: 'not-allowed' }));
      });

      it('lists the delimiter after the unknown keys, year, month and the flag', () => {
        const query = nullPrototypeQuery([
          ['delimiter', 'tab'],
          ['internal', 'yes'],
          ['month', '0'],
          ['sep', ';'],
          ['year', '1999'],
        ]);

        expect(reportQueryOf(query, AIRSTAT)).toEqual(errorsOf(
          { field: 'sep', reason: 'unknown-field' },
          { field: 'year', reason: 'not-allowed' },
          { field: 'month', reason: 'invalid-format' },
          { field: 'internal', reason: 'not-allowed' },
          { field: 'delimiter', reason: 'not-allowed' },
        ));
      });
    });

    describe('unknown keys', () => {
      it.each([
        ['interal', 'true'],
        ['delimiter', ';'],
        ['year[x]', '1'],
        ['uid', 'a1'],
        ['fields', 'lastname,email'],
      ])('refuses %j as unknown-field', (key, value) => {
        expect(reportQueryOf({ year: '2026', month: '9', [key]: value }, INTERNAL))
          .toEqual(errorsOf({ field: key, reason: 'unknown-field' }));
      });

      it('refuses a key __proto__ of a query without a prototype', () => {
        const query = nullPrototypeQuery([['year', '2026'], ['__proto__', 'x'], ['month', '9']]);
        expect(Object.keys(query)).toContain('__proto__');

        expect(reportQueryOf(query, INTERNAL)).toEqual(errorsOf({ field: '__proto__', reason: 'unknown-field' }));
      });

      it('lists unknown keys in query order before the errors of year and month', () => {
        const query = nullPrototypeQuery([['month', '13'], ['zeta', '1'], ['delimiter', ';'], ['alpha', '2']]);

        expect(reportQueryOf(query, INTERNAL)).toEqual(errorsOf(
          { field: 'zeta', reason: 'unknown-field' },
          { field: 'delimiter', reason: 'unknown-field' },
          { field: 'alpha', reason: 'unknown-field' },
          { field: 'year', reason: 'required' },
          { field: 'month', reason: 'invalid-format' },
        ));
      });

      it('lists every error at once: unknown keys, year, month, flag', () => {
        const query = nullPrototypeQuery([
          ['internal', 'yes'],
          ['month', '0'],
          ['interal', 'true'],
          ['year', '1999'],
        ]);

        expect(reportQueryOf(query, INTERNAL)).toEqual(errorsOf(
          { field: 'interal', reason: 'unknown-field' },
          { field: 'year', reason: 'not-allowed' },
          { field: 'month', reason: 'invalid-format' },
          { field: 'internal', reason: 'not-allowed' },
        ));
      });
    });

    describe('reportMonthRange', () => {
      it('is the Zurich month of the engine, also across a change to summer time', () => {
        expect(reportMonthRange(2026, 3)).toEqual(monthRange(2026, 3));
        expect(reportMonthRange(2026, 3)).toEqual({
          startAt: '2026-02-28T23:00:00.000Z',
          endAt: '2026-03-31T21:59:59.999Z',
        });
      });

      it('is the Zurich month of the engine in winter and summer', () => {
        expect(reportMonthRange(2026, 1)).toEqual({
          startAt: '2025-12-31T23:00:00.000Z',
          endAt: '2026-01-31T22:59:59.999Z',
        });
        expect(reportMonthRange(2026, 10)).toEqual(monthRange(2026, 10));
      });

      it('throws outside the years of the engine', () => {
        expect(() => reportMonthRange(1999, 1)).toThrow(RangeError);
        expect(() => reportMonthRange(2026, 13)).toThrow(RangeError);
      });
    });
  });
});
