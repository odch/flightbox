/** @jest-environment node */
'use strict';

const { LIST_LIMITS, LIST_REASONS, parseListQuery, parseNoQuery } = require('./listQuery');
const domain = require('./index');
const { toOrderKey } = require('./orderKey');

const MAX = 8999999999999;

// Express 5's simple query parser gives an object without prototype.
const query = values => Object.assign(Object.create(null), values);

const errorsOf = values => {
  const result = parseListQuery(query(values));
  expect(result).not.toHaveProperty('value');
  return result.validationErrors;
};

const sorted = errors => [...errors].sort((a, b) =>
  `${a.field}/${a.reason}`.localeCompare(`${b.field}/${b.reason}`));

describe('functions', () => {
  describe('movements/domain/listQuery', () => {
    describe('LIST_LIMITS', () => {
      it('holds the limits of the list, frozen', () => {
        expect(LIST_LIMITS).toEqual({
          MAX_PAGE_SIZE: 100,
          MAX_WINDOW: 1000,
          MAX_TIME_MS: MAX,
          MAX_TIE: 1000,
          MAX_REFILLS: 3,
          FREQUENT_FETCH: 50,
          MAX_FREQUENT: 5,
        });
        expect(Object.isFrozen(LIST_LIMITS)).toBe(true);
      });

      it('keeps the order key of the latest time at 13 digits', () => {
        expect(toOrderKey('p', -LIST_LIMITS.MAX_TIME_MS)).toBe('p_1000000000000');
        expect(toOrderKey('p', 0)).toBe('p_9999999999999');
      });
    });

    describe('LIST_REASONS', () => {
      it('names the reasons of the validation errors, frozen', () => {
        expect(Object.values(LIST_REASONS).sort()).toEqual([
          'before-from', 'invalid-format', 'not-allowed', 'out-of-range', 'required', 'unknown-parameter',
        ]);
        expect(Object.isFrozen(LIST_REASONS)).toBe(true);
      });
    });

    describe('parseListQuery, page mode', () => {
      it('takes a limit from 1 to 100 without before', () => {
        expect(parseListQuery(query({ limit: '1' }))).toEqual({ value: { mode: 'page', limit: 1, beforeMs: null } });
        expect(parseListQuery(query({ limit: '20' }))).toEqual({ value: { mode: 'page', limit: 20, beforeMs: null } });
        expect(parseListQuery(query({ limit: '100' }))).toEqual({ value: { mode: 'page', limit: 100, beforeMs: null } });
      });

      it('takes a query object with a prototype as well', () => {
        expect(parseListQuery({ limit: '5', before: '7' })).toEqual({ value: { mode: 'page', limit: 5, beforeMs: 7 } });
      });

      it('requires the limit', () => {
        expect(errorsOf({})).toEqual([{ field: 'limit', reason: 'required' }]);
        expect(errorsOf({ before: '5' })).toEqual([{ field: 'limit', reason: 'required' }]);
      });

      it.each([
        ['0'], ['01'], ['1.5'], ['-1'], ['abc'], [''], [' 5'], ['5 '], ['1e2'], ['1000'], ['+5'],
      ])('refuses the limit %j as invalid-format', limit => {
        expect(errorsOf({ limit })).toEqual([{ field: 'limit', reason: 'invalid-format' }]);
      });

      it('refuses a repeated or non-string limit as invalid-format', () => {
        expect(errorsOf({ limit: ['1', '2'] })).toEqual([{ field: 'limit', reason: 'invalid-format' }]);
        expect(errorsOf({ limit: 5 })).toEqual([{ field: 'limit', reason: 'invalid-format' }]);
        expect(errorsOf({ limit: { a: '1' } })).toEqual([{ field: 'limit', reason: 'invalid-format' }]);
      });

      it('refuses a limit above 100 as out-of-range', () => {
        expect(errorsOf({ limit: '101' })).toEqual([{ field: 'limit', reason: 'out-of-range' }]);
        expect(errorsOf({ limit: '999' })).toEqual([{ field: 'limit', reason: 'out-of-range' }]);
      });

      it('takes before from 0 to the latest time', () => {
        expect(parseListQuery(query({ limit: '20', before: '0' })))
          .toEqual({ value: { mode: 'page', limit: 20, beforeMs: 0 } });
        expect(parseListQuery(query({ limit: '20', before: String(MAX) })))
          .toEqual({ value: { mode: 'page', limit: 20, beforeMs: MAX } });
        expect(parseListQuery(query({ limit: '20', before: '1734426000000' })))
          .toEqual({ value: { mode: 'page', limit: 20, beforeMs: 1734426000000 } });
      });

      it('refuses a time after the latest one as out-of-range', () => {
        expect(errorsOf({ limit: '20', before: String(MAX + 1) })).toEqual([{ field: 'before', reason: 'out-of-range' }]);
        expect(errorsOf({ limit: '20', before: '9999999999999' })).toEqual([{ field: 'before', reason: 'out-of-range' }]);
      });

      it.each([
        ['12345678901234'], ['01'], ['00'], ['-5'], ['1.5'], [''], ['abc'], ['1e3'],
      ])('refuses before %j as invalid-format', before => {
        expect(errorsOf({ limit: '20', before })).toEqual([{ field: 'before', reason: 'invalid-format' }]);
      });

      it('refuses a repeated before', () => {
        expect(errorsOf({ limit: '20', before: ['1', '2'] })).toEqual([{ field: 'before', reason: 'invalid-format' }]);
      });

      it('refuses to without from', () => {
        expect(errorsOf({ limit: '20', to: '5' })).toEqual([{ field: 'to', reason: 'not-allowed' }]);
        expect(sorted(errorsOf({ to: '5' }))).toEqual([
          { field: 'limit', reason: 'required' },
          { field: 'to', reason: 'not-allowed' },
        ]);
      });

      it('reports every faulty field', () => {
        expect(sorted(errorsOf({ limit: '0', before: 'x' }))).toEqual([
          { field: 'before', reason: 'invalid-format' },
          { field: 'limit', reason: 'invalid-format' },
        ]);
      });
    });

    describe('parseListQuery, span mode', () => {
      it('takes from alone, up to the newest', () => {
        expect(parseListQuery(query({ from: '0' }))).toEqual({ value: { mode: 'span', fromMs: 0, toMs: null } });
        expect(parseListQuery(query({ from: '1734426000000' })))
          .toEqual({ value: { mode: 'span', fromMs: 1734426000000, toMs: null } });
      });

      it('takes from and to, both inclusive, also equal', () => {
        expect(parseListQuery(query({ from: '1000', to: '2000' })))
          .toEqual({ value: { mode: 'span', fromMs: 1000, toMs: 2000 } });
        expect(parseListQuery(query({ from: '5', to: '5' }))).toEqual({ value: { mode: 'span', fromMs: 5, toMs: 5 } });
        expect(parseListQuery(query({ from: '0', to: String(MAX) })))
          .toEqual({ value: { mode: 'span', fromMs: 0, toMs: MAX } });
      });

      it('refuses to before from', () => {
        expect(errorsOf({ from: '2000', to: '1999' })).toEqual([{ field: 'to', reason: 'before-from' }]);
      });

      it('refuses limit and before with from', () => {
        expect(errorsOf({ from: '1', limit: '20' })).toEqual([{ field: 'limit', reason: 'not-allowed' }]);
        expect(errorsOf({ from: '1', before: '5' })).toEqual([{ field: 'before', reason: 'not-allowed' }]);
        expect(sorted(errorsOf({ from: '1', limit: '20', before: '5' }))).toEqual([
          { field: 'before', reason: 'not-allowed' },
          { field: 'limit', reason: 'not-allowed' },
        ]);
      });

      it('refuses malformed and out-of-range times', () => {
        expect(errorsOf({ from: 'x' })).toEqual([{ field: 'from', reason: 'invalid-format' }]);
        expect(errorsOf({ from: '' })).toEqual([{ field: 'from', reason: 'invalid-format' }]);
        expect(errorsOf({ from: '012' })).toEqual([{ field: 'from', reason: 'invalid-format' }]);
        expect(errorsOf({ from: ['1', '2'] })).toEqual([{ field: 'from', reason: 'invalid-format' }]);
        expect(errorsOf({ from: String(MAX + 1) })).toEqual([{ field: 'from', reason: 'out-of-range' }]);
        expect(errorsOf({ from: '1', to: '2.5' })).toEqual([{ field: 'to', reason: 'invalid-format' }]);
        expect(errorsOf({ from: '1', to: String(MAX + 1) })).toEqual([{ field: 'to', reason: 'out-of-range' }]);
        expect(errorsOf({ from: '1', to: '12345678901234' })).toEqual([{ field: 'to', reason: 'invalid-format' }]);
      });

      it('does not compare to with a faulty from', () => {
        expect(errorsOf({ from: 'x', to: '1' })).toEqual([{ field: 'from', reason: 'invalid-format' }]);
      });
    });

    describe('parseListQuery, unknown parameters', () => {
      it('refuses any other parameter once, without echoing its name', () => {
        const errors = errorsOf({ limit: '20', foo: '1', bar: '2' });

        expect(errors).toEqual([{ field: 'query', reason: 'unknown-parameter' }]);
        expect(JSON.stringify(errors)).not.toContain('foo');
        expect(JSON.stringify(errors)).not.toContain('bar');
      });

      it('refuses parameters named like Object.prototype members', () => {
        expect(errorsOf({ limit: '20', constructor: '1' })).toEqual([{ field: 'query', reason: 'unknown-parameter' }]);
        expect(errorsOf({ limit: '20', toString: '1' })).toEqual([{ field: 'query', reason: 'unknown-parameter' }]);
        const withProto = query({ limit: '20' });
        Object.defineProperty(withProto, '__proto__', { value: '1', enumerable: true });
        expect(errorsOf(withProto)).toEqual([{ field: 'query', reason: 'unknown-parameter' }]);
      });

      it('reports the unknown parameter next to the other errors', () => {
        expect(sorted(errorsOf({ limit: '0', mine: 'true' }))).toEqual([
          { field: 'limit', reason: 'invalid-format' },
          { field: 'query', reason: 'unknown-parameter' },
        ]);
      });
    });

    describe('parseNoQuery', () => {
      it('accepts no parameter', () => {
        const result = parseNoQuery(query({}));

        expect(result).not.toHaveProperty('validationErrors');
        expect(result).toHaveProperty('value');
        expect(parseNoQuery({})).not.toHaveProperty('validationErrors');
      });

      it('refuses any parameter once, without echoing its name', () => {
        expect(parseNoQuery(query({ limit: '20' })))
          .toEqual({ validationErrors: [{ field: 'query', reason: 'unknown-parameter' }] });
        const result = parseNoQuery(query({ secretName: 'x', other: ['1', '2'] }));
        expect(result).toEqual({ validationErrors: [{ field: 'query', reason: 'unknown-parameter' }] });
        expect(JSON.stringify(result)).not.toContain('secretName');
      });
    });

    it('is re-exported by the domain', () => {
      expect(domain.LIST_LIMITS).toBe(LIST_LIMITS);
      expect(domain.LIST_REASONS).toBe(LIST_REASONS);
      expect(domain.parseListQuery).toBe(parseListQuery);
      expect(domain.parseNoQuery).toBe(parseNoQuery);
    });
  });
});
