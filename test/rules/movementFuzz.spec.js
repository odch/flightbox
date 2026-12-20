/**
 * @jest-environment node
 */
'use strict';

const {
  createRandom, seedOf, fuzzCases, accessFuzzCases, GENERATED_ACTORS, describe: describeValue, caseSource,
} = require('./movementFuzz');
const { settingsOf, inPool, loadRules, rulesPause, request, laneNamespaces } = require('./emulatorWrites');
const { loadVariant } = require('../../functions/movements/domain/testing/projectPolicies');
const {
  ACTORS, IMPOSTORS, ADMIN_SEED, LOCK_DATE, LOCK_DATE_ISO,
} = require('../../functions/movements/domain/testing/movementCases');
const { decide } = require('../../functions/movements/domain/testing/decide');

const { policy } = loadVariant('lsze');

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
      const withProto = many.find(c => Object.prototype.hasOwnProperty.call(c.input, '__proto__'));
      expect(withProto).toBeDefined();
      expect(Object.getPrototypeOf(withProto.input)).toBe(Object.prototype);
      // A create starts from the whole valid movement (a field may be mutated, also to null).
      many.filter(c => c.op === 'create').forEach(c =>
        ['aircraftType', 'dateTime', 'immatriculation', 'mtow']
          .forEach(field => expect(Object.prototype.hasOwnProperty.call(c.input, field)).toBe(true)));
    });

    it('sends values of every kind', () => {
      const values = fuzzCases(policy, { seed: 11, count: 1000 }).flatMap(c => Object.values(c.input));
      const kinds = new Set(values.map(v => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v)));
      expect([...kinds].sort()).toEqual(['array', 'boolean', 'null', 'number', 'object', 'string']);
      expect(values.some(v => typeof v === 'string' && v.length > 2000)).toBe(true);
      expect(values.some(v => typeof v === 'string' && /[\u0000-\u001f]/.test(v))).toBe(true);
    });

    it('gives cases the domain can decide', () => {
      cases.forEach(c => expect(() => decide(policy, c)).not.toThrow());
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
      expect(GENERATED_ACTORS.some(a => a.email === '' && a.emailVerified === true)).toBe(true);
      expect(GENERATED_ACTORS.some(a => a.email === 'PILOT@example.com')).toBe(true);
      expect(GENERATED_ACTORS.some(a => ['guest', 'kiosk'].includes(a.uid) && a.email)).toBe(true);
      // /admins holds only the table's seed: no generated actor is an admin.
      GENERATED_ACTORS.forEach(a => expect([a.uid, a.isAdmin, ADMIN_SEED[a.uid] === true]).toEqual([a.uid, false, false]));
    });

    it('stores movements of the actor, of others, of nobody, of an empty and a numeric owner', () => {
      const stored = cases.filter(c => c.existing);
      const owners = stored.map(c => c.existing.createdBy);
      expect(owners).toEqual(expect.arrayContaining([undefined, '', 5, 'pilot@example.com', 'other@example.com',
        'PILOT@example.com']));
      expect(stored.some(c => c.actor && c.actor.email && c.existing.createdBy === c.actor.email
        && c.actor.email !== 'pilot@example.com')).toBe(true);
      // Some stored negativeTimestamp does not match the stored dateTime.
      expect(stored.some(c => Number.isFinite(Date.parse(c.existing.dateTime))
        && c.existing.negativeTimestamp !== -Date.parse(c.existing.dateTime))).toBe(true);
    });

    it('writes under no lock, the numeric lock, the ISO lock and malformed lock settings', () => {
      const settings = new Set(cases.map(c => JSON.stringify(c.settings)));
      expect([...settings]).toEqual(expect.arrayContaining([
        '{}', JSON.stringify({ lockDate: LOCK_DATE }), JSON.stringify({ lockDate: LOCK_DATE, lockDateIso: LOCK_DATE_ISO }),
        JSON.stringify({ lockDateIso: LOCK_DATE_ISO }), JSON.stringify({ lockDate: '2026-05-31' }),
      ]));
    });

    it('gives cases the domain can decide, some accepted and some rejected for access or the lock', () => {
      const decisions = cases.map(c => decide(policy, c));
      expect(decisions.filter(d => d.ok).length).toBeGreaterThan(30);
      expect(decisions.filter(d => !d.access.ok && d.access.reason === 'not-owner').length).toBeGreaterThan(30);
      expect(decisions.filter(d => !d.access.ok && d.access.reason === 'movement-locked').length).toBeGreaterThan(10);
      expect(decisions.filter(d => !d.access.ok && d.access.reason === 'unauthenticated').length).toBeGreaterThan(0);
    });
  });

  it('describes values briefly and printably', () => {
    expect(describeValue('a\u0000b')).toBe('"a\\u0000b"');
    expect(describeValue('x'.repeat(100))).toBe(`"${'x'.repeat(29)}…(102)`);
    expect(describeValue(undefined)).toBe('undefined');
  });
});

describe('emulatorWrites', () => {
  it('seeds the settings a case needs, or none', () => {
    expect(settingsOf({ settings: {} })).toBeNull();
    expect(settingsOf({ settings: { lockDate: 1, lockDateIso: 'x' }, customsBaseUrl: 'https://c/' }))
      .toEqual({ lockDate: 1, lockDateIso: 'x', customsDeclarationApp: { baseUrl: 'https://c/' } });
  });

  describe('loadRules', () => {
    const realFetch = global.fetch;
    const realHost = process.env.FIREBASE_DATABASE_EMULATOR_HOST;
    const answers = statuses => {
      const calls = [];
      global.fetch = jest.fn(async (url, options) => {
        calls.push([url, options.method]);
        const status = statuses[Math.min(calls.length, statuses.length) - 1];
        return { status, text: async () => `status ${status}` };
      });
      return calls;
    };
    let retries;
    let quiet;
    beforeEach(() => {
      process.env.FIREBASE_DATABASE_EMULATOR_HOST = '127.0.0.1:1';
      retries = [];
      quiet = { pause: () => 0, onRetry: (...retry) => retries.push(retry) };
    });
    afterEach(() => {
      global.fetch = realFetch;
      if (realHost === undefined) {
        delete process.env.FIREBASE_DATABASE_EMULATOR_HOST;
      } else {
        process.env.FIREBASE_DATABASE_EMULATOR_HOST = realHost;
      }
    });

    it('puts the rules into the namespace', async () => {
      const calls = answers([200]);
      await loadRules('ns-1', { rules: {} }, quiet);
      expect(calls).toEqual([['http://127.0.0.1:1/.settings/rules.json?ns=ns-1', 'PUT']]);
    });

    it('tries a new namespace again while the emulator answers 404', async () => {
      const calls = answers([404, 404, 200]);
      await loadRules('ns-1', { rules: {} }, quiet);
      expect(calls).toHaveLength(3);
      expect(retries).toEqual([['ns-1', 404, 1], ['ns-1', 404, 2]]);
    });

    it('tries again while the emulator answers 503 (instance inactive)', async () => {
      const calls = answers([503, 404, 503, 200]);
      await loadRules('ns-1', { rules: {} }, quiet);
      expect(calls).toHaveLength(4);
    });

    it('gives up after eight 503 answers', async () => {
      const calls = answers([503]);
      await expect(loadRules('ns-1', { rules: {} }, quiet))
        .rejects.toThrow('Loading rules into ns-1 failed: 503 status 503');
      expect(calls).toHaveLength(8);
      expect(retries).toHaveLength(7);
    });

    it('gives up after eight 404 answers', async () => {
      const calls = answers([404]);
      await expect(loadRules('ns-1', { rules: {} }, quiet))
        .rejects.toThrow('Loading rules into ns-1 failed: 404 status 404');
      expect(calls).toHaveLength(8);
    });

    it('waits longer after each answer, at most 5 s, about 16 s in all', async () => {
      answers([503]);
      const pauses = [];
      await expect(loadRules('ns-1', { rules: {} }, {
        onRetry: () => {},
        pause: attempt => {
          const ms = rulesPause(attempt);
          pauses.push(ms);
          return 0;
        },
      })).rejects.toThrow('503');
      expect(pauses).toEqual([200, 400, 800, 1600, 3200, 5000, 5000]);
    });

    it('fails at once on any other answer, e.g. rules the emulator refuses', async () => {
      const calls = answers([400, 200]);
      await expect(loadRules('ns-1', { rules: {} }, quiet))
        .rejects.toThrow('Loading rules into ns-1 failed: 400 status 400');
      expect(calls).toHaveLength(1);
      expect(retries).toEqual([]);
    });

    it('fails at once on another server error', async () => {
      const calls = answers([500, 200]);
      await expect(loadRules('ns-1', { rules: {} }, quiet))
        .rejects.toThrow('Loading rules into ns-1 failed: 500 status 500');
      expect(calls).toHaveLength(1);
    });
  });

  describe('an emulator that does not answer', () => {
    const realFetch = global.fetch;
    const realHost = process.env.FIREBASE_DATABASE_EMULATOR_HOST;
    let calls;
    beforeEach(() => {
      process.env.FIREBASE_DATABASE_EMULATOR_HOST = '127.0.0.1:1';
      calls = 0;
      // Answers only when the request is aborted, with the abort reason.
      global.fetch = jest.fn((url, options) => new Promise((resolve, reject) => {
        calls++;
        options.signal.addEventListener('abort', () => reject(options.signal.reason));
      }));
    });
    afterEach(() => {
      global.fetch = realFetch;
      if (realHost === undefined) {
        delete process.env.FIREBASE_DATABASE_EMULATOR_HOST;
      } else {
        process.env.FIREBASE_DATABASE_EMULATOR_HOST = realHost;
      }
    });

    it('fails a rules load after the timeout, without trying again', async () => {
      await expect(loadRules('ns-1', { rules: {} }, { pause: () => 0, onRetry: () => {}, timeoutMs: 20 }))
        .rejects.toThrow('Loading rules into ns-1: no answer from the emulator within 0.02 s');
      expect(calls).toBe(1);
    });

    it('fails a write after the timeout', async () => {
      await expect(request('ns-1', 'PUT', 'departures/a', { a: 1 }, undefined, { timeoutMs: 20 }))
        .rejects.toThrow('PUT departures/a in ns-1: no answer from the emulator within 0.02 s');
    });
  });

  it('gives the runs a fixed set of lane namespaces, the same for every variant', () => {
    expect(laneNamespaces('mut', 3)).toEqual(['mut-0', 'mut-1', 'mut-2']);
  });

  it('runs a pool with at most the limit at once, results in order', async () => {
    let running = 0;
    let most = 0;
    const results = await inPool([1, 2, 3, 4, 5, 6, 7], 3, async (item, lane) => {
      running++;
      most = Math.max(most, running);
      await new Promise(resolve => setTimeout(resolve, 5 * (8 - item)));
      running--;
      expect(lane).toBeLessThan(3);
      return item * 2;
    });
    expect(results).toEqual([2, 4, 6, 8, 10, 12, 14]);
    expect(most).toBe(3);
  });
});
