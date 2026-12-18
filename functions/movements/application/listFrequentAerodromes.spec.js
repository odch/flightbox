/** @jest-environment node */
'use strict';

const { listFrequentAerodromes } = require('./listFrequentAerodromes');
const { createMemoryListStore } = require('./testing/memoryListStore');
const { LIST_LIMITS } = require('../domain/listQuery');
const { loadVariant } = require('../domain/testing/projectPolicies');
const { ACTORS, consistentAt } = require('../domain/testing/readCases');
const { toOrderKey } = require('../domain/orderKey');

const OWNER = ACTORS.pilot.email;
const { policy } = loadVariant('lsze');

let counter = 0;
const key = () => `k${String(counter += 1).padStart(4, '0')}`;

// A stored movement at minute `minute` of 2026-12-17 to or from `location`.
function movement(type, minute, location, createdBy = OWNER, overrides = {}) {
  const dateTime = new Date(Date.parse('2026-12-17T00:00:00.000Z') + minute * 60000).toISOString();
  return consistentAt(type, policy, dateTime, createdBy, { location, ...overrides });
}

const entries = list => Object.fromEntries(list.map(value => [key(), value]));

function setup({ departures = [], arrivals = [], limits } = {}) {
  const listStore = createMemoryListStore({ departures: entries(departures), arrivals: entries(arrivals) });
  return {
    listStore,
    run: actor => listFrequentAerodromes({ listStore, policy, limits }, { actor }),
  };
}

describe('functions', () => {
  describe('movements/application/listFrequentAerodromes', () => {
    it('counts the owner\'s newest departures and arrivals, most frequent first', async () => {
      const { run, listStore } = setup({
        departures: [movement('departure', 1, 'LSZR'), movement('departure', 2, 'lszr'), movement('departure', 3, 'LSZB')],
        arrivals: [movement('arrival', 4, 'LSZB'), movement('arrival', 5, 'LSZR'), movement('arrival', 6, 'LSGG')],
      });

      expect(await run(ACTORS.pilot)).toEqual({ ok: true, aerodromes: ['LSZR', 'LSZB', 'LSGG'] });
      expect(listStore.calls.map(({ method, type, args }) => [method, type, args]).sort()).toEqual([
        ['newest', 'arrival', { owner: OWNER, beforeMs: null, limit: 50 }],
        ['newest', 'departure', { owner: OWNER, beforeMs: null, limit: 50 }],
      ]);
    });

    it('leaves the home aerodrome out', async () => {
      const { run } = setup({
        departures: [movement('departure', 1, 'LSZE'), movement('departure', 2, 'lsze'), movement('departure', 3, 'LSZR')],
      });

      expect((await run(ACTORS.pilot)).aerodromes).toEqual(['LSZR']);
    });

    it('does not count rows of another createdBy in the owner\'s order-key range', async () => {
      const { run } = setup({
        departures: [
          movement('departure', 1, 'LSZB'),
          ...[2, 3, 4].map(minute => movement('departure', minute, 'LSGG', 'intruder@example.com', {
            createdBy_orderKey: toOrderKey(OWNER, -Date.parse(`2026-12-17T00:0${minute}:00.000Z`)),
          })),
        ],
      });

      expect((await run(ACTORS.pilot)).aerodromes).toEqual(['LSZB']);
    });

    it('does not count own rows whose order key does not match their time', async () => {
      const { run } = setup({
        departures: [
          movement('departure', 1, 'LSZB'),
          movement('departure', 2, 'LSGG', OWNER, { createdBy_orderKey: toOrderKey(OWNER, -1) }),
          movement('departure', 3, 'LSGG', OWNER, { createdBy_orderKey: toOrderKey(OWNER, -2) }),
        ],
      });

      expect((await run(ACTORS.pilot)).aerodromes).toEqual(['LSZB']);
    });

    it('never counts other pilots\' movements, not even in other letter case', async () => {
      const { run } = setup({
        departures: [movement('departure', 1, 'LSZB'), movement('departure', 2, 'LSGG', 'other@example.com')],
        arrivals: [movement('arrival', 3, 'LSZH', 'PILOT@example.com')],
      });

      expect((await run(ACTORS.pilot)).aerodromes).toEqual(['LSZB']);
    });

    it('counts only the newest FREQUENT_FETCH of each type, without reading on', async () => {
      const { run, listStore } = setup({
        departures: [
          ...[1, 2, 3].map(minute => movement('departure', minute, 'LSGG')),
          ...[10, 11].map(minute => movement('departure', minute, 'LSZB')),
        ],
        limits: { ...LIST_LIMITS, FREQUENT_FETCH: 2 },
      });

      expect((await run(ACTORS.pilot)).aerodromes).toEqual(['LSZB']);
      expect(listStore.calls.filter(call => call.type === 'departure').map(call => call.args))
        .toEqual([{ owner: OWNER, beforeMs: null, limit: 2 }]);
    });

    it('gives at most MAX_FREQUENT', async () => {
      const locations = ['LSAA', 'LSBB', 'LSCC', 'LSDD', 'LSEE', 'LSFF'];
      const { run } = setup({
        departures: locations.flatMap((location, i) =>
          Array.from({ length: 6 - i }, (_, n) => movement('departure', i * 10 + n, location))),
      });

      expect((await run(ACTORS.pilot)).aerodromes).toEqual(['LSAA', 'LSBB', 'LSCC', 'LSDD', 'LSEE']);
    });

    it('skips rows the list would not list', async () => {
      const { run } = setup({
        departures: [
          movement('departure', 1, 'LSZB'),
          movement('departure', 2, 'LSGG', OWNER, { dateTime: undefined }),
          movement('departure', 3, 1234),
        ],
      });

      expect((await run(ACTORS.pilot)).aerodromes).toEqual(['LSZB']);
    });

    it.each([
      ['a login without e-mail', 'userWithoutEmail'],
      ['an address of 255 characters', 'tooLongEmail'],
    ])('gives %s none without reading', async (_, name) => {
      const { run, listStore } = setup({ departures: [movement('departure', 1, 'LSZB', null)] });

      expect(await run(ACTORS[name])).toEqual({ ok: true, aerodromes: [] });
      expect(listStore.calls).toEqual([]);
    });

    it('takes the owner from the actor alone, also for an admin', async () => {
      const { run, listStore } = setup({
        departures: [movement('departure', 1, 'LSZB'), movement('departure', 2, 'LSGG', 'admin@example.com')],
      });

      expect((await run(ACTORS.admin)).aerodromes).toEqual(['LSGG']);
      expect(listStore.calls.every(call => call.args.owner === 'admin@example.com')).toBe(true);
    });

    // Where logins are personal an unverified address may be another
    // pilot's; where access is shared everybody reads every movement.
    it.each(['unverifiedPilot', 'unverifiedReader'])('answers none to %s where logins are personal, without reading', async name => {
      const { run, listStore } = setup({
        departures: [movement('departure', 1, 'LSZB'), movement('departure', 2, 'LSGG', 'unverified@example.com')],
      });

      expect(await run(ACTORS[name])).toEqual({ ok: true, aerodromes: [] });
      expect(listStore.calls).toEqual([]);
    });

    it('counts the own movements of an unverified address where access is shared', async () => {
      const listStore = createMemoryListStore({ departures: entries([movement('departure', 1, 'LSZB')]), arrivals: {} });
      const { policy: sharedPolicy } = loadVariant('lspv');

      const result = await listFrequentAerodromes({ listStore, policy: sharedPolicy }, { actor: ACTORS.unverifiedPilot });

      expect(result).toEqual({ ok: true, aerodromes: ['LSZB'] });
    });

    it.each(['guest', 'kiosk'])('refuses the %s without reading', async name => {
      const { run, listStore } = setup({ departures: [movement('departure', 1, 'LSZB', null)] });

      expect(await run(ACTORS[name])).toEqual({ ok: false, code: 'permission-denied', reason: 'shared-session' });
      expect(listStore.calls).toEqual([]);
    });

    it('fails when a query fails', async () => {
      const listStore = createMemoryListStore({}, { failQueries: new Error('down') });

      await expect(listFrequentAerodromes({ listStore, policy }, { actor: ACTORS.pilot })).rejects.toThrow('down');
    });
  });
});
