'use strict';

const {
  createRandom, seedOf, fuzzCases, accessFuzzCases, GENERATED_ACTORS, PROTO_KEYS, describe: describeValue,
  caseSource,
} = require('./testing/movementFuzz');
const { deployedVariantNames, loadVariant } = require('./testing/projectPolicies');
const {
  ACTORS, IMPOSTORS, ADMIN_SEED, LOCK_DATE, LOCK_DATE_ISO,
} = require('./testing/movementCases');
const { decide } = require('./testing/decide');
const { movementFieldNames } = require('./validateMovement');
const { REASONS } = require('./reasons');

const { policy } = loadVariant('lsze');
const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

// Realtime Database keys (as validateMovement.js documents them): non-empty,
// at most 768 UTF-8 bytes, none of . $ # [ ] / and no ASCII control
// characters. Checked here independently of the domain's own helper.
const isDatabaseKey = key => key !== ''
  && !/[.$#[\]/\u0000-\u001f\u007f]/.test(key)
  && Buffer.byteLength(key, 'utf8') <= 768;

// Every problem of a value the Admin SDK would store: keys that are no
// database key or "__proto__" (at any depth), values JSON cannot carry
// unchanged (undefined, functions, NaN, Infinity) and objects that are not
// plain.
function storageProblems(value, at = '') {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return [];
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? [] : [`${at}: ${value}`];
  }
  if (typeof value !== 'object') {
    return [`${at}: ${typeof value}`];
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== Array.prototype) {
    return [`${at}: not a plain object`];
  }
  return Object.keys(value).flatMap(key => [
    ...(isDatabaseKey(key) && key !== '__proto__' ? [] : [`${at}/${JSON.stringify(key)}: no database key`]),
    ...storageProblems(value[key], `${at}/${key}`),
  ]);
}

describe('movementFuzz', () => {
  describe('createRandom', () => {
    it('gives the same numbers for the same seed, in [0, 1)', () => {
      const a = createRandom(42);
      const b = createRandom(42);
      const numbers = Array.from({ length: 1000 }, () => a.next());
      expect(Array.from({ length: 1000 }, () => b.next())).toEqual(numbers);
      expect(numbers.every(n => n >= 0 && n < 1)).toBe(true);
      expect(new Set(numbers).size).toBeGreaterThan(990);
    });

    it('picks from a list and draws integers below a bound', () => {
      const random = createRandom(1);
      const picks = new Set(Array.from({ length: 200 }, () => random.pick(['a', 'b', 'c'])));
      expect([...picks].sort()).toEqual(['a', 'b', 'c']);
      const ints = Array.from({ length: 200 }, () => random.int(3));
      expect(ints.every(n => Number.isInteger(n) && n >= 0 && n < 3)).toBe(true);
    });
  });

  it('derives a different seed per variant name', () => {
    expect(seedOf('lsze', 1)).toBe(seedOf('lsze', 1));
    expect(seedOf('lsze', 1)).not.toBe(seedOf('lszt', 1));
    expect(seedOf('lsze', 1)).not.toBe(seedOf('lsze', 2));
  });

  describe('fuzzCases', () => {
    const cases = fuzzCases(policy, { seed: 7, count: 100 });

    it('is deterministic for a seed', () => {
      expect(caseSource(fuzzCases(policy, { seed: 7, count: 100 })[37])).toBe(caseSource(cases[37]));
      expect(fuzzCases(policy, { seed: 8, count: 100 }).map(caseSource)).not.toEqual(cases.map(caseSource));
    });

    it('gives count creates and updates per type, by the owner and an admin, with unique names', () => {
      expect(cases).toHaveLength(200);
      expect(new Set(cases.map(c => c.name)).size).toBe(200);
      ['departure', 'arrival'].forEach(type => {
        const ofType = cases.filter(c => c.type === type);
        expect(ofType.filter(c => c.op === 'create')).toHaveLength(50);
        expect(ofType.filter(c => c.op === 'update')).toHaveLength(50);
        expect(new Set(ofType.map(c => c.actor))).toEqual(new Set([ACTORS.pilot, ACTORS.admin]));
      });
    });

    it('updates a movement the pilot owns with a patch of one to three fields', () => {
      cases.filter(c => c.op === 'update').forEach(c => {
        expect(c.existing.createdBy).toBe(ACTORS.pilot.email);
        expect(Object.keys(c.input).length).toBeGreaterThanOrEqual(1);
        expect(Object.keys(c.input).length).toBeLessThanOrEqual(3);
      });
    });

    it('creates from a whole movement and keeps a "__proto__" key as an own field', () => {
      const many = fuzzCases(policy, { seed: 3, count: 2000 });
      const withProto = many.find(c => hasOwn(c.input, '__proto__'));
      expect(withProto).toBeDefined();
      expect(Object.getPrototypeOf(withProto.input)).toBe(Object.prototype);
      many.filter(c => c.op === 'create').forEach(c =>
        ['aircraftType', 'dateTime', 'immatriculation', 'mtow']
          .forEach(field => expect(hasOwn(c.input, field)).toBe(true)));
    });

    it('sends values of every kind, also long strings and control characters', () => {
      const values = fuzzCases(policy, { seed: 11, count: 1000 }).flatMap(c => Object.values(c.input));
      const kinds = new Set(values.map(v => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v)));
      expect([...kinds].sort()).toEqual(['array', 'boolean', 'null', 'number', 'object', 'string']);
      expect(values.some(v => typeof v === 'string' && v.length > 2000)).toBe(true);
      expect(values.some(v => typeof v === 'string' && /[\u0000-\u001f]/.test(v))).toBe(true);
      expect(values.some(v => v !== null && typeof v === 'object' && hasOwn(v, ''))).toBe(true);
    });

    it('sends prototype-like keys, keys of the other movement type and keys that are no database key', () => {
      const many = fuzzCases(policy, { seed: 11, count: 1000 });
      const keys = new Set(many.flatMap(c => Object.keys(c.input)));
      PROTO_KEYS.forEach(key => expect([key, keys.has(key)]).toEqual([key, true]));
      expect(keys.has('landingCount') && keys.has('departureRoute')).toBe(true);
      // Also as a removal (null) in an update, where no field check runs.
      expect(many.some(c => c.op === 'update' && Object.keys(c.input)
        .some(key => !isDatabaseKey(key) && c.input[key] === null))).toBe(true);
    });
  });

  describe('accessFuzzCases', () => {
    const cases = accessFuzzCases(policy, { seed: 7, count: 600 });
    const count = test => cases.filter(test).length;

    it('is deterministic for a seed, with unique names', () => {
      expect(accessFuzzCases(policy, { seed: 7, count: 600 }).map(caseSource)).toEqual(cases.map(caseSource));
      expect(accessFuzzCases(policy, { seed: 8, count: 600 }).map(caseSource)).not.toEqual(cases.map(caseSource));
      expect(cases).toHaveLength(600);
      expect(new Set(cases.map(c => c.name)).size).toBe(600);
    });

    it('creates, updates and deletes movements of both types', () => {
      ['departure', 'arrival'].forEach(type => ['create', 'update', 'delete'].forEach(op =>
        expect([type, op, count(c => c.type === type && c.op === op) > 20]).toEqual([type, op, true])));
      cases.filter(c => c.op === 'create').forEach(c => expect(c.existing).toBeNull());
      cases.filter(c => c.op !== 'create').forEach(c => expect(c.existing).not.toBeNull());
      cases.filter(c => c.op === 'delete').forEach(c => expect(c.input).toBeUndefined());
    });

    it('writes as every actor of the table, every impostor, generated actors and signed out', () => {
      const actors = new Set(cases.map(c => c.actor));
      [...Object.values(ACTORS), ...Object.values(IMPOSTORS), ...GENERATED_ACTORS, null]
        .forEach(actor => expect([actor, actors.has(actor)]).toEqual([actor, true]));
      // /admins holds only the table's seed: no generated actor is an admin.
      GENERATED_ACTORS.forEach(a =>
        expect([a.uid, a.isAdmin, ADMIN_SEED[a.uid] === true]).toEqual([a.uid, false, false]));
    });

    it('stores movements of the actor, of others, of nobody, of an empty and a numeric owner', () => {
      const owners = cases.filter(c => c.existing).map(c => c.existing.createdBy);
      expect(owners).toEqual(expect.arrayContaining([undefined, '', 5, 'pilot@example.com', 'other@example.com',
        'PILOT@example.com']));
    });

    it('writes under no lock, the numeric lock, the ISO lock and malformed lock settings', () => {
      const settings = new Set(cases.map(c => JSON.stringify(c.settings)));
      expect([...settings]).toEqual(expect.arrayContaining([
        '{}', JSON.stringify({ lockDate: LOCK_DATE }), JSON.stringify({ lockDate: LOCK_DATE, lockDateIso: LOCK_DATE_ISO }),
        JSON.stringify({ lockDateIso: LOCK_DATE_ISO }), JSON.stringify({ lockDate: '2026-05-31' }),
      ]));
    });
  });

  it('describes values briefly and printably', () => {
    expect(describeValue('a\u0000b')).toBe('"a\\u0000b"');
    expect(describeValue('x'.repeat(100))).toBe(`"${'x'.repeat(29)}…(102)`);
    expect(describeValue(undefined)).toBe('undefined');
  });
});

// Since PR I3c the domain is the only gate before the Admin SDK writes a
// movement: no database rule checks a field. Whatever a careless or hostile
// client sends, the domain must decide without throwing, and what it lets
// through must be a movement the database stores unchanged, with only the
// fields of its type. The same cases also run through the API with the
// real adapter on the emulator (test/rules/movementApiWriteCases.rules.js).
describe('movement domain on hostile input', () => {
  describe.each(deployedVariantNames())('%s', variantName => {
    const { policy: variantPolicy } = loadVariant(variantName);
    const cases = [
      ...fuzzCases(variantPolicy, { seed: seedOf(`${variantName}/domain`, 20261220), count: 300 }),
      ...accessFuzzCases(variantPolicy, { seed: seedOf(`${variantName}/domain-access`, 20261220), count: 300 }),
    ];
    const decided = cases.map(testCase => {
      try {
        return { testCase, decision: decide(variantPolicy, testCase) };
      } catch (error) {
        return { testCase, error };
      }
    });
    const writes = decided.filter(({ testCase, decision }) => decision && testCase.op !== 'delete');
    const allowed = writes.filter(({ decision }) => decision.ok);

    it('decides every case without throwing', () => {
      expect(decided.filter(({ error }) => error)
        .map(({ testCase, error }) => `${testCase.name}: ${error.message}`)).toEqual([]);
    });

    it('allows some hostile writes and refuses others for unknown fields and bad keys', () => {
      expect(allowed.length).toBeGreaterThan(50);
      const reasons = new Set(writes.flatMap(({ decision }) => decision.errors.map(error => error.reason)));
      expect(reasons.has(REASONS.UNKNOWN_FIELD)).toBe(true);
      expect(reasons.has(REASONS.INVALID_KEY)).toBe(true);
    });

    // A patch may remove (null) a field the type does not have: RTDB
    // update() of a missing child changes nothing. It may set no other.
    it('lets through only the fields of the movement type', () => {
      expect(allowed.flatMap(({ testCase, decision }) => {
        const fields = movementFieldNames(testCase.type);
        const { movement, patch } = decision.prepared;
        return [...Object.keys(movement), ...Object.keys(patch).filter(field => patch[field] !== null)]
          .filter(field => !fields.includes(field))
          .map(field => `${testCase.name}: ${JSON.stringify(field)}`);
      })).toEqual([]);
    });

    it('lets through only values the database stores unchanged, with database keys', () => {
      expect(allowed.flatMap(({ testCase, decision }) => [
        ...storageProblems(decision.prepared.movement),
        ...storageProblems(decision.prepared.patch),
      ].map(problem => `${testCase.name}: ${problem}`))).toEqual([]);
    });
  });
});
