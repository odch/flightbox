/** @jest-environment node */
'use strict';

const { listMovementWindow } = require('./listMovementWindow');
const { createMemoryListStore } = require('./testing/memoryListStore');
const { LIST_LIMITS } = require('../domain/listQuery');
const { loadVariant } = require('../domain/testing/projectPolicies');
const { ACTORS, factsFor, consistentAt } = require('../domain/testing/readCases');
const { toOrderKey } = require('../domain/orderKey');

const OWNER = ACTORS.pilot.email;
const PERSONAL_VIEW = Object.freeze({ maskContactInformation: false, memberManagement: false, sharedAccess: false });
const SHARED_VIEW = Object.freeze({ maskContactInformation: true, memberManagement: true, sharedAccess: true });

const page = (limit, beforeMs = null) => ({ mode: 'page', limit, beforeMs });
const span = (fromMs, toMs = null) => ({ mode: 'span', fromMs, toMs });

const refId = ({ type, key }) => `${type}/${key}`;
const idsOf = movements => movements.map(refId);
const byId = (a, b) => refId(a).localeCompare(refId(b));
const flush = () => new Promise(resolve => setImmediate(resolve));

// A stored movement at `ms` (ms since the epoch) with its negativeTimestamp
// and order key consistent with it, as the app and the API write it.
function at(type, ms, createdBy, overrides = {}) {
  const { policy } = loadVariant('lsze');
  return consistentAt(type, policy, new Date(ms).toISOString(), createdBy, overrides);
}

function setup({
  variant = 'lsze', viewPolicy, departures = {}, arrivals = {}, version = 7, associations = {}, limits,
  failOwners = [],
} = {}) {
  const { policy } = loadVariant(variant);
  const listStore = createMemoryListStore({ departures, arrivals }, { failOwners });
  const changeMarker = { read: jest.fn(async () => version), bump: jest.fn(async () => undefined) };
  const repository = {
    loadReaderFacts: jest.fn(async actor => factsFor(actor)),
    // Admins carry the UI's admin flag too, as in the app
    loadLoginAdmin: jest.fn(async actor => factsFor(actor).admin),
    loadMovementAssociations: jest.fn(async refs => new Map(refs
      .filter(ref => Object.prototype.hasOwnProperty.call(associations, refId(ref)))
      .map(ref => [refId(ref), associations[refId(ref)]]))),
  };
  const deps = {
    repository,
    listStore,
    changeMarker,
    policy,
    viewPolicy: viewPolicy || (variant === 'lspv' ? SHARED_VIEW : PERSONAL_VIEW),
    limits,
  };
  return {
    deps,
    listStore,
    changeMarker,
    repository,
    run: (actor, query) => listMovementWindow(deps, { actor, query }),
  };
}

const queriesOf = (listStore, type) => listStore.calls
  .filter(call => call.type === type)
  .map(({ method, args }) => [method, args]);

describe('functions', () => {
  describe('movements/application/listMovementWindow', () => {
    describe('shared sessions', () => {
      it.each([
        ['lsze', 'guest'], ['lsze', 'kiosk'], ['lspv', 'guest'], ['lspv', 'kiosk'],
      ])('refuses the %s %s before reading anything', async (variant, name) => {
        const { run, listStore, changeMarker, repository } = setup({
          variant, departures: { d1: at('departure', 1000, null) },
        });

        expect(await run(ACTORS[name], page(20))).toEqual({
          ok: false, code: 'permission-denied', reason: 'shared-session',
        });
        expect(changeMarker.read).not.toHaveBeenCalled();
        expect(repository.loadReaderFacts).not.toHaveBeenCalled();
        expect(repository.loadMovementAssociations).not.toHaveBeenCalled();
        expect(listStore.calls).toEqual([]);
      });
    });

    describe('the version', () => {
      it('is read, together with the reader facts, before any movement query', async () => {
        const { deps, listStore, changeMarker, repository } = setup({
          departures: { d1: at('departure', 1000, OWNER) },
        });
        let resolveVersion;
        let resolveFacts;
        changeMarker.read.mockImplementation(() => new Promise(resolve => { resolveVersion = resolve; }));
        repository.loadReaderFacts.mockImplementation(() => new Promise(resolve => { resolveFacts = resolve; }));

        const pending = listMovementWindow(deps, { actor: ACTORS.admin, query: page(20) });
        await flush();

        expect(changeMarker.read).toHaveBeenCalledTimes(1);
        expect(repository.loadReaderFacts).toHaveBeenCalledTimes(1);
        expect(repository.loadReaderFacts).toHaveBeenCalledWith(ACTORS.admin);
        expect(listStore.calls).toEqual([]);

        resolveFacts(factsFor(ACTORS.admin));
        await flush();
        expect(listStore.calls).toEqual([]);

        resolveVersion(42);
        const result = await pending;

        expect(result.ok).toBe(true);
        expect(result.version).toBe(42);
        expect(idsOf(result.movements)).toEqual(['departure/d1']);
      });

      it('is also read when the facts come first and the version last', async () => {
        const { deps, listStore, changeMarker } = setup();
        let resolveVersion;
        changeMarker.read.mockImplementation(() => new Promise(resolve => { resolveVersion = resolve; }));

        const pending = listMovementWindow(deps, { actor: ACTORS.pilot, query: page(20) });
        await flush();
        expect(listStore.calls).toEqual([]);

        resolveVersion(0);
        expect((await pending).version).toBe(0);
      });

      it('fails the request when it cannot be read', async () => {
        const { run, changeMarker, listStore } = setup();
        changeMarker.read.mockRejectedValue(new Error('down'));

        await expect(run(ACTORS.admin, page(20))).rejects.toThrow('down');
        expect(listStore.calls).toEqual([]);
      });

      it('fails the request, without a movement query, when the reader facts cannot be read', async () => {
        const { run, repository, listStore } = setup({ departures: { d1: at('departure', 1000, OWNER) } });
        repository.loadReaderFacts.mockRejectedValue(new Error('facts down'));

        await expect(run(ACTORS.pilot, page(20))).rejects.toThrow('facts down');
        expect(listStore.calls).toEqual([]);
        expect(repository.loadMovementAssociations).not.toHaveBeenCalled();
      });
    });

    describe('nothing to list', () => {
      it.each([
        ['userWithoutEmail'], ['tooLongEmail'],
      ])('answers an empty list to %s on personal access without a query', async name => {
        const { run, listStore, repository } = setup({ departures: { d1: at('departure', 1000, null) } });

        const result = await run(ACTORS[name], page(20));

        expect(result).toMatchObject({ ok: true, version: 7, movements: [], next: null, truncated: false });
        expect(listStore.calls).toEqual([]);
        expect(repository.loadMovementAssociations).not.toHaveBeenCalled();
      });

      it('answers an empty list for an empty store', async () => {
        const { run } = setup();

        expect(await run(ACTORS.admin, page(20))).toEqual({
          ok: true, version: 7, movements: [], next: null, truncated: false, skipped: { count: 0, keys: [] }, tieCuts: [],
        });
      });
    });

    describe('the queries', () => {
      it('reads all movements of both types for an admin, cap + 1 rows each', async () => {
        const { run, listStore } = setup();

        await run(ACTORS.admin, page(20));

        expect(queriesOf(listStore, 'departure')).toEqual([['newest', { owner: null, beforeMs: null, limit: 21 }]]);
        expect(queriesOf(listStore, 'arrival')).toEqual([['newest', { owner: null, beforeMs: null, limit: 21 }]]);
      });

      it('reads older than before', async () => {
        const { run, listStore } = setup();

        await run(ACTORS.admin, page(5, 1734426000000));

        expect(queriesOf(listStore, 'departure'))
          .toEqual([['newest', { owner: null, beforeMs: 1734426000000, limit: 6 }]]);
      });

      it('reads a pilot\'s own movements by the owner', async () => {
        const { run, listStore } = setup();

        await run(ACTORS.pilot, page(20, 5000));

        expect(queriesOf(listStore, 'departure')).toEqual([['newest', { owner: OWNER, beforeMs: 5000, limit: 21 }]]);
        expect(queriesOf(listStore, 'arrival')).toEqual([['newest', { owner: OWNER, beforeMs: 5000, limit: 21 }]]);
      });

      it('reads a span with the window cap', async () => {
        const { run, listStore } = setup();

        await run(ACTORS.admin, span(1000, 2000));
        await run(ACTORS.pilot, span(1000));

        expect(queriesOf(listStore, 'departure')).toEqual([
          ['between', { owner: null, fromMs: 1000, toMs: 2000, limit: 1001 }],
          ['between', { owner: OWNER, fromMs: 1000, toMs: null, limit: 1001 }],
        ]);
      });

      it('reads by the owner for an e-mail login on shared access, also with read access', async () => {
        const { run, listStore } = setup({ variant: 'lspv' });

        await run(ACTORS.reader, page(20));

        expect(queriesOf(listStore, 'arrival')).toEqual([['newest', { owner: 'reader@example.com', beforeMs: null, limit: 21 }]]);
      });

      it('reads all movements for a static login without e-mail on shared access', async () => {
        const { run, listStore } = setup({ variant: 'lspv' });

        await run(ACTORS.userWithoutEmail, page(20));

        expect(queriesOf(listStore, 'arrival')).toEqual([['newest', { owner: null, beforeMs: null, limit: 21 }]]);
      });

      it('takes injected limits', async () => {
        const { run, listStore } = setup({ limits: { ...LIST_LIMITS, MAX_WINDOW: 3 } });

        await run(ACTORS.admin, span(0));

        expect(queriesOf(listStore, 'departure')).toEqual([['between', { owner: null, fromMs: 0, toMs: null, limit: 4 }]]);
      });
    });

    describe('refills', () => {
      // Two departures with times between two milliseconds above the rest.
      const departures = {
        f1: at('departure', 100, null, { negativeTimestamp: -100.5 }),
        f2: at('departure', 99, null, { negativeTimestamp: -99.5 }),
        k90: at('departure', 90, null),
        k80: at('departure', 80, null),
        k70: at('departure', 70, null),
        k60: at('departure', 60, null),
      };

      it('reads on after the last returned row when unlisted rows took the place of listed ones', async () => {
        const { run, listStore } = setup({ departures });

        const result = await run(ACTORS.admin, page(2));

        expect(queriesOf(listStore, 'departure')).toEqual([
          ['newest', { owner: null, beforeMs: null, limit: 3 }],
          ['newest', { owner: null, beforeMs: null, limit: 2, after: { value: -90, key: 'k90' } }],
        ]);
        expect(idsOf(result.movements)).toEqual(['departure/k90', 'departure/k80']);
        expect(result.next).toBe(80);
        expect(result.truncated).toBe(false);
        expect(result.skipped.count).toBe(2);
        expect([...result.skipped.keys].sort()).toEqual(['f1', 'f2']);
        expect(result.tieCuts).toEqual([]);
      });

      it('reads at most MAX_REFILLS more times and cuts at the frontier', async () => {
        const floats = Object.fromEntries(Array.from({ length: 20 }, (_, i) =>
          [`f${String(i).padStart(2, '0')}`, at('departure', 1000 - i, null, { negativeTimestamp: -(1000 - i + 0.5) })]));
        const { run, listStore } = setup({ departures: { ...floats, k1: at('departure', 10, null) } });

        const result = await run(ACTORS.admin, page(2));

        const queries = queriesOf(listStore, 'departure');
        expect(queries).toEqual([
          ['newest', { owner: null, beforeMs: null, limit: 3 }],
          ['newest', { owner: null, beforeMs: null, limit: 3, after: { value: -1000.5 + 2, key: 'f02' } }],
          ['newest', { owner: null, beforeMs: null, limit: 3, after: { value: -1000.5 + 5, key: 'f05' } }],
          ['newest', { owner: null, beforeMs: null, limit: 3, after: { value: -1000.5 + 8, key: 'f08' } }],
          // The frontier is the cut: its rows are read again (there are none).
          ['at', { owner: null, ms: 1000 - 11, limit: 1000 }],
        ]);
        expect(result.movements).toEqual([]);
        expect(result.next).toBe(1000 - 11);
        expect(result.truncated).toBe(false);
        expect(result.skipped.count).toBe(12);
        expect(result.skipped.keys.length).toBeLessThanOrEqual(10);
        result.skipped.keys.forEach(key => expect(floats).toHaveProperty([key]));
      });

      it('takes an injected MAX_REFILLS', async () => {
        const floats = Object.fromEntries(Array.from({ length: 20 }, (_, i) =>
          [`f${String(i).padStart(2, '0')}`, at('departure', 1000 - i, null, { negativeTimestamp: -(1000 - i + 0.5) })]));
        const { run, listStore } = setup({ departures: floats, limits: { ...LIST_LIMITS, MAX_REFILLS: 1 } });

        const result = await run(ACTORS.admin, page(2));

        expect(queriesOf(listStore, 'departure').filter(([method]) => method === 'newest')).toHaveLength(2);
        expect(result.next).toBe(1000 - 5);
      });

      it('continues a span with the same end bound', async () => {
        const { run, listStore } = setup({ departures, limits: { ...LIST_LIMITS, MAX_WINDOW: 2 } });

        await run(ACTORS.admin, span(65, 200));

        expect(queriesOf(listStore, 'departure')).toEqual([
          ['between', { owner: null, fromMs: 65, toMs: 200, limit: 3 }],
          ['between', { owner: null, fromMs: 65, toMs: 200, limit: 2, after: { value: -90, key: 'k90' } }],
        ]);
      });

      it('reads on in the owner\'s order-key range past rows of another createdBy', async () => {
        const intruder = (ms, key) => [key, at('departure', ms, 'intruder@example.com', {
          createdBy_orderKey: toOrderKey(OWNER, -ms),
        })];
        const { run, listStore } = setup({
          departures: Object.fromEntries([
            intruder(500, 'i1'), intruder(400, 'i2'), intruder(300, 'i3'),
            ['own1', at('departure', 200, OWNER)],
            ['own2', at('departure', 100, OWNER)],
          ]),
        });

        const result = await run(ACTORS.pilot, page(2));

        expect(queriesOf(listStore, 'departure')).toEqual([
          ['newest', { owner: OWNER, beforeMs: null, limit: 3 }],
          ['newest', { owner: OWNER, beforeMs: null, limit: 3, after: { value: toOrderKey(OWNER, -300), key: 'i3' } }],
        ]);
        expect(idsOf(result.movements)).toEqual(['departure/own1', 'departure/own2']);
        expect(result.next).toBeNull();
        expect(result.skipped.count).toBe(3);
        expect(JSON.stringify(result.movements)).not.toContain('intruder@example.com');
      });
    });

    describe('the cut', () => {
      it('re-reads the rows at the cut only for the types whose frontier is the cut', async () => {
        const { run, listStore } = setup({
          departures: {
            d1: at('departure', 10, null), d2: at('departure', 9, null), d3: at('departure', 9, null), d4: at('departure', 9, null),
          },
          arrivals: { a1: at('arrival', 9, null), a2: at('arrival', 5, null) },
        });

        const result = await run(ACTORS.admin, page(2));

        expect(queriesOf(listStore, 'departure')).toEqual([
          ['newest', { owner: null, beforeMs: null, limit: 3 }],
          ['at', { owner: null, ms: 9, limit: 1000 }],
        ]);
        expect(queriesOf(listStore, 'arrival')).toEqual([['newest', { owner: null, beforeMs: null, limit: 3 }]]);
        expect(idsOf(result.movements)).toEqual([
          'departure/d1', 'arrival/a1', 'departure/d2', 'departure/d3', 'departure/d4',
        ]);
        expect(result.next).toBe(9);
        expect(result.truncated).toBe(false);
      });

      it('re-reads an owner\'s rows at the cut by the order key', async () => {
        const { run, listStore } = setup({
          departures: {
            d1: at('departure', 10, OWNER), d2: at('departure', 9, OWNER), d3: at('departure', 9, OWNER),
            d4: at('departure', 9, OWNER),
          },
        });

        const result = await run(ACTORS.pilot, page(2));

        expect(queriesOf(listStore, 'departure')).toEqual([
          ['newest', { owner: OWNER, beforeMs: null, limit: 3 }],
          ['at', { owner: OWNER, ms: 9, limit: 1000 }],
        ]);
        expect(idsOf(result.movements)).toEqual(['departure/d1', 'departure/d2', 'departure/d3', 'departure/d4']);
      });

      it.each([['page', page(2)], ['span', span(0)]])('marks a tie group longer than MAX_TIE as truncated (%s)', async (mode, query) => {
        const { run, listStore } = setup({
          departures: {
            d1: at('departure', 10, null),
            ...Object.fromEntries(['t1', 't2', 't3', 't4', 't5'].map(key => [key, at('departure', 9, null)])),
          },
          limits: { ...LIST_LIMITS, MAX_TIE: 3, MAX_WINDOW: 2 },
        });

        const result = await run(ACTORS.admin, query);

        expect(queriesOf(listStore, 'departure').pop()).toEqual(['at', { owner: null, ms: 9, limit: 3 }]);
        expect(idsOf(result.movements)).toEqual(['departure/d1', 'departure/t1', 'departure/t2', 'departure/t3']);
        expect(result.truncated).toBe(true);
        expect(result.tieCuts).toEqual([{ type: 'departure', ms: 9 }]);
        expect(result.next).toBe(9);
      });

      it('marks a span cut by the window as truncated with the cut as next', async () => {
        const { run } = setup({
          departures: Object.fromEntries([50, 40, 30, 20, 10].map(ms => [`k${ms}`, at('departure', ms, null)])),
          limits: { ...LIST_LIMITS, MAX_WINDOW: 3 },
        });

        const cut = await run(ACTORS.admin, span(0));
        expect(idsOf(cut.movements)).toEqual(['departure/k50', 'departure/k40', 'departure/k30']);
        expect(cut.next).toBe(30);
        expect(cut.truncated).toBe(true);

        const whole = await run(ACTORS.admin, span(30));
        expect(idsOf(whole.movements)).toEqual(['departure/k50', 'departure/k40', 'departure/k30']);
        expect(whole.next).toBeNull();
        expect(whole.truncated).toBe(false);
      });

      it('answers the next page from the cursor of the last one', async () => {
        const { run } = setup({
          departures: Object.fromEntries([50, 40, 30, 20, 10].map(ms => [`k${ms}`, at('departure', ms, null)])),
        });

        const first = await run(ACTORS.admin, page(2));
        const second = await run(ACTORS.admin, page(2, first.next));
        const third = await run(ACTORS.admin, page(2, second.next));

        expect([idsOf(first.movements), first.next]).toEqual([['departure/k50', 'departure/k40'], 40]);
        expect([idsOf(second.movements), second.next]).toEqual([['departure/k30', 'departure/k20'], 20]);
        expect([idsOf(third.movements), third.next]).toEqual([['departure/k10'], null]);
      });
    });

    describe('the defence filter', () => {
      it('lists no unlisted row, counts them and names the valid keys among them', async () => {
        const { run } = setup({
          departures: {
            good: at('departure', 50, null),
            float: at('departure', 49, null, { negativeTimestamp: -48.5 }),
            zero: at('departure', 1, null, { negativeTimestamp: 0 }),
            half: at('departure', 1, null, { negativeTimestamp: -0.5 }),
            noDate: at('departure', 40, null, { dateTime: undefined }),
            numberDate: at('departure', 39, null, { dateTime: 39 }),
            'bad key': at('departure', 38, null),
          },
          arrivals: { other: at('arrival', 30, 'other@example.com') },
        });

        const result = await run(ACTORS.admin, page(20));

        expect(idsOf(result.movements)).toEqual(['departure/good', 'arrival/other']);
        expect(result.skipped.count).toBe(6);
        expect([...result.skipped.keys].sort()).toEqual(['float', 'half', 'noDate', 'numberDate', 'zero']);
        expect(result.next).toBeNull();
      });

      it('names at most 10 keys', async () => {
        const floats = Object.fromEntries(Array.from({ length: 14 }, (_, i) =>
          [`f${i}`, at('departure', 100 + i, null, { negativeTimestamp: -(100 + i + 0.5) })]));
        const { run } = setup({ departures: floats });

        const result = await run(ACTORS.admin, page(20));

        expect(result.skipped.count).toBe(14);
        expect(result.skipped.keys).toHaveLength(10);
      });

      it('lists for the owner only rows of exactly their address with a matching order key', async () => {
        const { run } = setup({
          departures: {
            own: at('departure', 50, OWNER),
            otherCase: at('departure', 49, 'PILOT@example.com', { createdBy_orderKey: toOrderKey(OWNER, -49) }),
            shifted: at('departure', 48, OWNER, { createdBy_orderKey: toOrderKey(OWNER, -47) }),
            foreign: at('departure', 46, 'other@example.com'),
          },
        });

        const result = await run(ACTORS.pilot, page(20));

        expect(idsOf(result.movements)).toEqual(['departure/own']);
        expect([...result.skipped.keys].sort()).toEqual(['otherCase', 'shifted']);
      });
    });

    describe('associations', () => {
      const own = (ms, overrides) => at('departure', ms, OWNER, overrides);

      it('are read for the rows of the answer only', async () => {
        const { run, repository } = setup({
          departures: { d1: own(40), d2: own(30), d3: own(20), d4: own(10) },
          arrivals: { a1: at('arrival', 35, OWNER) },
        });

        await run(ACTORS.pilot, page(2));

        expect(repository.loadMovementAssociations).toHaveBeenCalledTimes(1);
        const [refs, ...rest] = repository.loadMovementAssociations.mock.calls[0];
        expect(rest).toEqual([]);
        expect([...refs].sort(byId)).toEqual([{ type: 'arrival', key: 'a1' }, { type: 'departure', key: 'd1' }]);
      });

      it('give a pilot the key of own partners only, comparing the address exactly', async () => {
        const { run, listStore } = setup({
          departures: { d1: own(50), d2: own(40), d3: own(30), d4: own(20), d5: own(10), d6: own(5) },
          arrivals: {
            aOwn: at('arrival', 45, OWNER),
            aForeign: at('arrival', 44, 'other@example.com'),
            aCase: at('arrival', 43, 'PILOT@example.com'),
          },
          associations: {
            'departure/d1': { type: 'arrival', key: 'aOwn' },
            'departure/d2': { type: 'arrival', key: 'aForeign' },
            'departure/d3': { type: 'arrival', key: 'aCase' },
            'departure/d4': { type: 'none' },
            'departure/d6': { type: 'arrival', key: '../x' },
            'arrival/aOwn': { type: 'departure', key: 'd1' },
          },
        });

        const result = await run(ACTORS.pilot, page(20));

        const associationOf = key => result.movements.find(m => m.key === key).associatedMovement;
        expect(associationOf('d1')).toEqual({ type: 'arrival', key: 'aOwn' });
        expect(associationOf('d2')).toEqual({ type: 'arrival' });
        expect(associationOf('d3')).toEqual({ type: 'arrival' });
        expect(associationOf('d4')).toEqual({ type: 'none' });
        expect(associationOf('d5')).toBeNull();
        expect(associationOf('d6')).toBeNull();
        expect(associationOf('aOwn')).toEqual({ type: 'departure', key: 'd1' });
        result.movements.forEach(m => expect(m).toHaveProperty('associatedMovement'));
        const lookups = listStore.calls.filter(call => call.method === 'findOwners');
        expect(lookups).toHaveLength(1);
        expect([...lookups[0].refs].sort(byId)).toEqual([
          { type: 'arrival', key: 'aCase' }, { type: 'arrival', key: 'aForeign' },
        ]);
        expect(JSON.stringify(result.movements)).not.toContain('aForeign');
        expect(JSON.stringify(result.movements)).not.toContain('aCase');
      });

      it('give a pilot the key of an own partner that is not on the page', async () => {
        const { run, listStore } = setup({
          departures: { d1: own(50) },
          arrivals: { aOld: at('arrival', 10, OWNER), aNew: at('arrival', 60, OWNER) },
          associations: { 'departure/d1': { type: 'arrival', key: 'aOld' } },
        });

        const result = await run(ACTORS.pilot, page(2));

        expect(idsOf(result.movements)).toEqual(['arrival/aNew', 'departure/d1']);
        expect(result.movements[1].associatedMovement).toEqual({ type: 'arrival', key: 'aOld' });
        expect(listStore.calls.filter(call => call.method === 'findOwners').map(call => call.refs))
          .toEqual([[{ type: 'arrival', key: 'aOld' }]]);
      });

      it('give no key when the owner cannot be read', async () => {
        const { run } = setup({
          departures: { d1: own(50) },
          arrivals: { aOld: at('arrival', 10, OWNER) },
          associations: { 'departure/d1': { type: 'arrival', key: 'aOld' } },
          failOwners: ['arrival/aOld'],
        });

        const result = await run(ACTORS.pilot, page(1));

        expect(result.movements[0].associatedMovement).toEqual({ type: 'arrival' });
      });

      it.each([
        ['an admin', 'lsze', 'admin'],
        ['a login with read access', 'lsze', 'reader'],
        ['an e-mail login on shared access', 'lspv', 'pilot'],
        ['a static login on shared access', 'lspv', 'userWithoutEmail'],
      ])('give %s every partner key without owner reads', async (_, variant, name) => {
        const { run, listStore } = setup({
          variant,
          departures: { d1: own(50) },
          arrivals: { aForeign: at('arrival', 10, 'other@example.com') },
          associations: { 'departure/d1': { type: 'arrival', key: 'aForeign' } },
        });

        const result = await run(ACTORS[name], page(1));

        expect(result.movements[0]).toMatchObject({ key: 'd1', associatedMovement: { type: 'arrival', key: 'aForeign' } });
        expect(listStore.calls.filter(call => call.method === 'findOwners')).toEqual([]);
      });
    });

    describe('views', () => {
      const ownRow = at('departure', 50, OWNER, { privacyPolicyAcceptedAt: '2026-01-01T00:00:00.000Z', phone: '0790000000', email: 'test@example.com' });
      const foreignRow = at('arrival', 40, 'other@example.com', {
        privacyPolicyAcceptedAt: '2026-01-01T00:00:00.000Z', phone: '0791111111', email: 'test@example.com',
        feeVat: 3.7, paymentMethod: { method: 'invoice', invoiceRecipientName: 'Club' },
      });

      it('give an admin every row in full', async () => {
        const { run } = setup({ departures: { own: ownRow }, arrivals: { foreign: foreignRow } });

        const result = await run(ACTORS.admin, page(20));

        expect(result.movements.map(m => [m.key, m.createdBy, m.privacyPolicyAcceptedAt, m.email])).toEqual([
          ['own', OWNER, '2026-01-01T00:00:00.000Z', 'test@example.com'],
          ['foreign', 'other@example.com', '2026-01-01T00:00:00.000Z', 'test@example.com'],
        ]);
        expect(result.movements[1].paymentMethod).toEqual({ method: 'invoice', invoiceRecipientName: 'Club' });
        result.movements.forEach(m => {
          expect(m).not.toHaveProperty('negativeTimestamp');
          expect(m).not.toHaveProperty('createdBy_orderKey');
        });
      });

      it('give a login with read access its own rows in full and the others as listed', async () => {
        const { run } = setup({
          departures: { own: at('departure', 50, 'reader@example.com', { privacyPolicyAcceptedAt: '2026-01-01T00:00:00.000Z' }) },
          arrivals: { foreign: foreignRow },
        });

        const result = await run(ACTORS.reader, page(20));

        const [own, foreign] = result.movements;
        expect(own).toMatchObject({ key: 'own', createdBy: 'reader@example.com', privacyPolicyAcceptedAt: '2026-01-01T00:00:00.000Z' });
        expect(foreign.key).toBe('foreign');
        expect(foreign).not.toHaveProperty('createdBy');
        expect(foreign).not.toHaveProperty('privacyPolicyAcceptedAt');
        expect(foreign).not.toHaveProperty('feeVat');
        expect(foreign.paymentMethod).toEqual({});
        expect(foreign.email).toBe('test@example.com');
        expect(foreign.phone).toBe('0791111111');
      });

      it('mask the contact data of others where the project masks it', async () => {
        const { run } = setup({
          viewPolicy: { ...PERSONAL_VIEW, maskContactInformation: true },
          arrivals: { foreign: foreignRow },
        });

        const [foreign] = (await run(ACTORS.reader, page(20))).movements;

        expect(foreign.email).toBe('t**t@e*****e.com');
        expect(foreign.phone).toBe('********11');
      });

      it('give a pilot the own rows in full, never another\'s', async () => {
        const { run } = setup({ departures: { own: ownRow }, arrivals: { foreign: foreignRow } });

        const result = await run(ACTORS.pilot, page(20));

        expect(idsOf(result.movements)).toEqual(['departure/own']);
        expect(result.movements[0]).toMatchObject({
          type: 'departure', key: 'own', createdBy: OWNER, email: 'test@example.com', phone: '0790000000',
        });
      });

      it('give a static login on shared access every row as listed and masked', async () => {
        const { run } = setup({ variant: 'lspv', departures: { own: ownRow }, arrivals: { foreign: foreignRow } });

        const result = await run(ACTORS.userWithoutEmail, page(20));

        expect(idsOf(result.movements)).toEqual(['departure/own', 'arrival/foreign']);
        result.movements.forEach(m => {
          expect(m).not.toHaveProperty('createdBy');
          expect(m).not.toHaveProperty('privacyPolicyAcceptedAt');
          expect(m.email).toBe('t**t@e*****e.com');
        });
        expect(result.movements[0].phone).toBe('********00');
      });

      it('give an admin of the app\'s UI (the login flag) every row in full where access is shared', async () => {
        const { run, repository } = setup({ variant: 'lspv', departures: { own: ownRow }, arrivals: { foreign: foreignRow } });
        repository.loadLoginAdmin.mockResolvedValue(true);

        const result = await run(ACTORS.userWithoutEmail, page(20));

        expect(repository.loadLoginAdmin).toHaveBeenCalledWith(ACTORS.userWithoutEmail);
        expect(result.movements.map(m => [m.key, m.createdBy, m.email, m.phone])).toEqual([
          ['own', OWNER, 'test@example.com', '0790000000'],
          ['foreign', 'other@example.com', 'test@example.com', '0791111111'],
        ]);
        expect(result.movements[1].paymentMethod).toEqual({ method: 'invoice', invoiceRecipientName: 'Club' });
      });

      it('read the login flag only where it decides the scope or the view, once', async () => {
        const personal = setup({ arrivals: { foreign: foreignRow } });
        personal.repository.loadLoginAdmin.mockResolvedValue(true);
        const [foreign] = (await personal.run(ACTORS.reader, page(20))).movements;
        await personal.run(ACTORS.pilot, page(20));
        await personal.run(ACTORS.adminWithoutEmail, page(20));
        expect(personal.repository.loadLoginAdmin).not.toHaveBeenCalled();
        expect(foreign).not.toHaveProperty('createdBy');

        // Where access is shared it chooses an e-mail login's list
        const shared = setup({ variant: 'lspv', arrivals: { foreign: foreignRow } });
        await shared.run(ACTORS.admin, page(20));
        expect(shared.repository.loadLoginAdmin).toHaveBeenCalledTimes(1);
      });

      it('list an /admins admin\'s own movements when the UI does not mark it as admin', async () => {
        const { run, repository } = setup({ departures: { mine: at('departure', 2000, ACTORS.admin.email) }, arrivals: { foreign: foreignRow } });
        repository.loadLoginAdmin.mockResolvedValue(false);

        const result = await run(ACTORS.admin, page(20));

        expect(result.movements.map(m => m.key)).toEqual(['mine']);
        expect(repository.loadLoginAdmin).toHaveBeenCalledWith(ACTORS.admin);
      });

      it('list every movement for an e-mail login with the UI flag where access is shared', async () => {
        const { run, repository } = setup({ variant: 'lspv', departures: { own: ownRow }, arrivals: { foreign: foreignRow } });
        repository.loadLoginAdmin.mockResolvedValue(true);

        const result = await run(ACTORS.otherPilot, page(20));

        expect(idsOf(result.movements)).toEqual(['departure/own', 'arrival/foreign']);
        expect(repository.loadLoginAdmin).toHaveBeenCalledTimes(1);
      });

      it('fail the request when the login flag cannot be read', async () => {
        const { run, repository } = setup({ variant: 'lspv', arrivals: { foreign: foreignRow } });
        const failure = new Error('database down');
        repository.loadLoginAdmin.mockRejectedValue(failure);

        await expect(run(ACTORS.userWithoutEmail, page(20))).rejects.toBe(failure);
      });

      it('give an admin without the app user no full view', async () => {
        const { run, repository } = setup({ arrivals: { foreign: foreignRow } });
        repository.loadReaderFacts.mockResolvedValue({ appUid: null, admin: true, onReadAccessList: false });

        const result = await run(ACTORS.admin, page(20));

        expect(result.movements).toEqual([]);
      });
    });

    describe('generated stores', () => {
      // Deterministic pseudo-random numbers (mulberry32).
      function random(seed) {
        let state = seed >>> 0;
        return () => {
          state = (state + 0x6D2B79F5) >>> 0;
          let t = state;
          t = Math.imul(t ^ (t >>> 15), t | 1);
          t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
          return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
      }

      // Stored rows with what the list must do with them: listed to all
      // (`all`), listed to the owner (`own`).
      function generateStore(seed) {
        const next = random(seed);
        const pick = list => list[Math.floor(next() * list.length)];
        const store = { departures: {}, arrivals: {} };
        const expected = [];
        let counter = 0;
        const add = (type, movement, { all, own }, key = `k${String(counter += 1).padStart(4, '0')}`) => {
          store[`${type}s`][key] = movement;
          const ms = -movement.negativeTimestamp;
          expected.push({ type, key, ms, all, own });
        };
        ['departure', 'arrival'].forEach(type => {
          const count = Math.floor(next() * 25);
          for (let i = 0; i < count; i += 1) {
            const ms = 1 + Math.floor(next() * 30);
            const createdBy = pick([OWNER, OWNER, 'other@example.com', null]);
            const kind = pick(['valid', 'valid', 'valid', 'float', 'zero', 'intruder', 'shifted', 'badKey', 'noDate']);
            if (kind === 'valid') {
              add(type, at(type, ms, createdBy), { all: true, own: createdBy === OWNER });
            } else if (kind === 'float') {
              add(type, at(type, ms, OWNER, {
                negativeTimestamp: -(ms + 0.5), createdBy_orderKey: toOrderKey(OWNER, -(ms + 0.5)),
              }), { all: false, own: false });
            } else if (kind === 'zero') {
              const negativeTimestamp = pick([0, -0.5]);
              add(type, at(type, 1, OWNER, {
                negativeTimestamp, createdBy_orderKey: toOrderKey(OWNER, negativeTimestamp),
              }), { all: false, own: false });
            } else if (kind === 'intruder') {
              add(type, at(type, ms, 'intruder@example.com', { createdBy_orderKey: toOrderKey(OWNER, -ms) }),
                { all: true, own: false });
            } else if (kind === 'shifted') {
              add(type, at(type, ms, OWNER, { createdBy_orderKey: toOrderKey(OWNER, -(ms + 3)) }),
                { all: true, own: false });
            } else if (kind === 'badKey') {
              add(type, at(type, ms, OWNER), { all: false, own: false }, `bad key ${counter += 1}`);
            } else {
              add(type, at(type, ms, OWNER, { dateTime: undefined }), { all: false, own: false });
            }
          }
          // Now and then a block of unlisted rows longer than a page can
          // refill, above every listed row or in the middle.
          if (next() < 0.4) {
            const base = pick([40, 15]);
            for (let i = 0; i < 16; i += 1) {
              if (next() < 0.5) {
                add(type, at(type, base + i, OWNER, {
                  negativeTimestamp: -(base + i + 0.5), createdBy_orderKey: toOrderKey(OWNER, -(base + i + 0.5)),
                }), { all: false, own: false });
              } else {
                add(type, at(type, base + i, 'intruder@example.com', { createdBy_orderKey: toOrderKey(OWNER, -(base + i)) }),
                  { all: true, own: false });
              }
            }
          }
        });
        return { store, expected, next };
      }

      const sortedIds = rows => [...rows]
        .sort((x, y) => y.ms - x.ms || (x.type < y.type ? -1 : x.type > y.type ? 1 : 0)
          || (x.key < y.key ? -1 : x.key > y.key ? 1 : 0))
        .map(refId);

      it.each([['all movements', 'admin', 'all'], ['own movements', 'pilot', 'own']])(
        'pages through %s: every listable row once, in order, next strictly decreasing',
        async (_, name, scope) => {
          for (let seed = 1; seed <= 60; seed += 1) {
            const { store, expected, next } = generateStore(seed);
            const cap = 1 + Math.floor(next() * 4);
            const limits = { ...LIST_LIMITS, MAX_REFILLS: Math.floor(next() * 4) };
            const { run } = setup({ ...store, limits });
            const seen = [];
            let beforeMs = null;
            let pages = 0;
            for (;;) {
              pages += 1;
              expect(pages).toBeLessThan(500);
              // eslint-disable-next-line no-await-in-loop
              const result = await run(ACTORS[name], page(cap, beforeMs));
              expect(result.ok).toBe(true);
              expect(result.truncated).toBe(false);
              seen.push(...idsOf(result.movements));
              if (result.next === null) {
                break;
              }
              expect([seed, beforeMs === null || result.next < beforeMs]).toEqual([seed, true]);
              beforeMs = result.next;
            }
            expect([seed, seen]).toEqual([seed, sortedIds(expected.filter(row => row[scope]))]);
          }
        });

      it.each([['all movements', 'admin', 'all'], ['own movements', 'pilot', 'own']])(
        'follows a span of %s down to from: every listable row of the span once, in order',
        async (_, name, scope) => {
          for (let seed = 101; seed <= 160; seed += 1) {
            const { store, expected, next } = generateStore(seed);
            const fromMs = Math.floor(next() * 10);
            const toMs = next() < 0.5 ? null : fromMs + Math.floor(next() * 40);
            const limits = {
              ...LIST_LIMITS, MAX_WINDOW: 1 + Math.floor(next() * 4), MAX_REFILLS: Math.floor(next() * 4),
            };
            const { run } = setup({ ...store, limits });
            const seen = [];
            let upper = toMs;
            let requests = 0;
            for (;;) {
              requests += 1;
              expect(requests).toBeLessThan(500);
              // eslint-disable-next-line no-await-in-loop
              const result = await run(ACTORS[name], span(fromMs, upper));
              seen.push(...idsOf(result.movements));
              expect([seed, result.truncated]).toEqual([seed, result.next !== null]);
              if (result.next === null) {
                break;
              }
              expect([seed, result.next > fromMs && (upper === null || result.next <= upper)]).toEqual([seed, true]);
              upper = result.next - 1;
            }
            const inSpan = expected.filter(row => row[scope] && row.ms >= fromMs && (toMs === null || row.ms <= toMs));
            expect([seed, seen]).toEqual([seed, sortedIds(inSpan)]);
          }
        });
    });
  });
});
