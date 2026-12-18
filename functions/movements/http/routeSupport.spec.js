/** @jest-environment node */
'use strict';

const {
  lazyPolicy, movementKeyOf, inputOf, isNestedDeeperThan, MOVEMENT_KEY, BODY_LIMIT_BYTES, MAX_BODY_FIELDS, MAX_BODY_DEPTH,
} = require('./routeSupport');
const { loadVariant } = require('../domain/testing/projectPolicies');

// {a: {a: ... 1}}, `depth` levels deep.
function nested(depth) {
  let value = 1;
  for (let i = 0; i < depth; i += 1) {
    value = { a: value };
  }
  return value;
}

describe('functions', () => {
  describe('movements/http/routeSupport', () => {
    it('keeps the limits of the movement routes', () => {
      expect(BODY_LIMIT_BYTES).toBe(64 * 1024);
      expect(MAX_BODY_FIELDS).toBe(100);
      expect(MAX_BODY_DEPTH).toBe(8);
      expect(MOVEMENT_KEY.test('-Nabc123_XYZ-def4567')).toBe(true);
      expect(MOVEMENT_KEY.test('k'.repeat(128))).toBe(true);
      expect(MOVEMENT_KEY.test('k'.repeat(129))).toBe(false);
    });

    describe('movementKeyOf', () => {
      it('gives a push key', () => {
        expect(movementKeyOf({ params: { key: '-Nabc123_XYZ-def4567' } })).toBe('-Nabc123_XYZ-def4567');
      });

      it.each([['a.b'], ['a/b'], [''], ['k'.repeat(129)], ['$x']])('throws 404 Movement not found for %p', key => {
        expect(() => movementKeyOf({ params: { key } })).toThrow(expect.objectContaining({
          code: 'not-found', status: 404, message: 'Movement not found', details: { reason: 'not-found' },
        }));
      });
    });

    describe('inputOf', () => {
      it('gives a JSON object body', () => {
        expect(inputOf({ body: { method: 'cash' } })).toEqual({ method: 'cash' });
      });

      it.each([
        ['an array', ['cash']],
        ['a string', 'cash'],
        ['null', null],
        ['too many fields', Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`f${i}`, i]))],
        ['too deep a body', nested(9)],
      ])('refuses %s with 400', (label, body) => {
        expect(() => inputOf({ body })).toThrow(expect.objectContaining({ code: 'invalid-argument', status: 400 }));
      });

      it('accepts 100 fields and 8 levels', () => {
        expect(() => inputOf({ body: Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`f${i}`, i])) })).not.toThrow();
        expect(() => inputOf({ body: nested(8) })).not.toThrow();
      });
    });

    it('measures nesting level by level', () => {
      expect(isNestedDeeperThan({ a: 1 }, 1)).toBe(false);
      expect(isNestedDeeperThan({ a: { b: 1 } }, 1)).toBe(true);
    });

    it('builds the policy on first use only, once', () => {
      const { serverConfig, policy } = loadVariant('lsze');
      const get = lazyPolicy(serverConfig);
      expect(get()).toEqual(policy);
      expect(get()).toBe(get());
      expect(() => lazyPolicy({})).not.toThrow();
      expect(() => lazyPolicy({})()).toThrow();
    });
  });
});
