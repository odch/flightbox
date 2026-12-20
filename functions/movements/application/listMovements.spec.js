'use strict';

const { listMovements } = require('./listMovements');
const { loadVariant } = require('../domain/testing/projectPolicies');
const { ACTORS } = require('../domain/testing/movementCases');

const at = iso => ({ dateTime: iso, negativeTimestamp: -Date.parse(iso) });
const FROM = Date.parse('2026-11-20T00:00:00.000Z');
const TO = Date.parse('2026-11-20T23:59:59.999Z');

// all: the reader is an admin; listed: the reader's address is on the read
// access list.
// associations: what loadMovementAssociations answers, owners what
// findMovementOwners and times what findMovementTimes answers ('type/key'
// -> stored entry / createdBy / ms).
function repositoryWith({
  all = false, listed = false, departures = [], arrivals = [], associations = {}, owners = {}, times = {}, based = [],
} = {}) {
  const lists = { departure: departures, arrival: arrivals };
  return {
    loadReaderFacts: jest.fn(async () => ({ appUid: all ? 'reader' : null, admin: all, onReadAccessList: listed })),
    listMovements: jest.fn(async (type, query) => lists[type].slice(0, query.limit)),
    loadMovementAssociations: jest.fn(async () => new Map(Object.entries(associations))),
    findMovementOwners: jest.fn(async () => new Map(Object.entries(owners))),
    findMovementTimes: jest.fn(async () => new Map(Object.entries(times))),
    loadBasedAircraft: jest.fn(async () => new Set(based)),
  };
}

describe('functions', () => {
  describe('movements/application/listMovements', () => {
    const { policy } = loadVariant('lsze');
    // Signed in with an e-mail code
    const PILOT = { ...ACTORS.pilot, emailVerified: true, isGuest: false, isKiosk: false };
    const list = (repository, props = {}) =>
      listMovements({ repository, policy, actor: PILOT, fromMs: FROM, toMs: TO, ...props });

    it('lists a pilot\'s own movements of both types, sorted by time', async () => {
      const repository = repositoryWith({
        departures: [['d1', { ...at('2026-11-20T14:30:00.000Z'), createdBy: 'pilot@example.com', firstname: 'Hans' }]],
        arrivals: [['a1', { ...at('2026-11-20T09:15:00.000Z'), createdBy: 'pilot@example.com', firstname: 'Hans' }]],
      });

      const result = await list(repository);

      expect(result.truncated).toBe(false);
      expect(result.movements.map(m => [m.type, m.key, m.own, m.firstname])).toEqual([
        ['arrival', 'a1', true, 'Hans'],
        ['departure', 'd1', true, 'Hans'],
      ]);
      expect(repository.listMovements).toHaveBeenCalledWith(
        'departure', { fromMs: FROM, toMs: TO, owner: 'pilot@example.com', limit: 201 });
    });

    it('asks for all movements for a reader who may see them, others without personal data', async () => {
      const repository = repositoryWith({
        all: true,
        arrivals: [
          ['a1', { ...at('2026-11-20T09:15:00.000Z'), createdBy: 'other@example.com', firstname: 'Erika', immatriculation: 'HBKOF' }],
          ['a2', { ...at('2026-11-20T10:00:00.000Z'), createdBy: 'pilot@example.com', firstname: 'Hans' }],
        ],
      });

      const { movements } = await list(repository, { types: ['arrival'] });

      expect(repository.listMovements).toHaveBeenCalledWith('arrival', expect.objectContaining({ owner: null }));
      expect(movements).toEqual([
        { type: 'arrival', key: 'a1', own: false, dateTime: '2026-11-20T09:15:00.000Z', immatriculation: 'HBKOF', homeBase: false, landingFeePayable: true },
        expect.objectContaining({ key: 'a2', own: true, firstname: 'Hans' }),
      ]);
    });

    it('asks for all movements for a login with read access', async () => {
      const repository = repositoryWith({
        listed: true,
        arrivals: [['a1', { ...at('2026-11-20T09:15:00.000Z'), createdBy: 'other@example.com', firstname: 'Erika' }]],
      });

      const { movements } = await list(repository, { types: ['arrival'] });

      expect(repository.listMovements).toHaveBeenCalledWith('arrival', expect.objectContaining({ owner: null }));
      expect(movements).toEqual([{ type: 'arrival', key: 'a1', own: false, dateTime: '2026-11-20T09:15:00.000Z', homeBase: false, landingFeePayable: true }]);
    });

    describe('mine', () => {
      it('gives a reader who may see all only their own movements, read by owner', async () => {
        const repository = repositoryWith({
          all: true,
          arrivals: [
            ['a1', { ...at('2026-11-20T09:15:00.000Z'), createdBy: 'other@example.com', firstname: 'Erika' }],
            ['a2', { ...at('2026-11-20T10:00:00.000Z'), createdBy: 'pilot@example.com', firstname: 'Hans' }],
          ],
        });

        const { movements } = await list(repository, { types: ['arrival'], mine: true });

        expect(repository.listMovements).toHaveBeenCalledWith(
          'arrival', { fromMs: FROM, toMs: TO, owner: 'pilot@example.com', limit: 201 });
        expect(movements).toEqual([expect.objectContaining({ key: 'a2', own: true, firstname: 'Hans' })]);
      });

      it('changes nothing for a pilot', async () => {
        const repository = repositoryWith();

        await list(repository, { types: ['departure'], mine: true });

        expect(repository.listMovements).toHaveBeenCalledWith(
          'departure', expect.objectContaining({ owner: 'pilot@example.com' }));
      });

      it('gives a reader without e-mail nothing', async () => {
        const repository = repositoryWith({ all: true });

        expect(await list(repository, { actor: { ...PILOT, email: undefined }, mine: true }))
          .toEqual({ movements: [], truncated: false });
        expect(repository.listMovements).not.toHaveBeenCalled();
      });
    });

    // Where logins are personal an unverified address owns nothing (it may
    // be another pilot's), and the database rules refuse its own query.
    it('gives a listed address that is not verified nothing, without reading', async () => {
      const repository = repositoryWith({ listed: true });

      expect(await list(repository, { actor: { ...PILOT, emailVerified: false }, types: ['arrival'] }))
        .toEqual({ movements: [], truncated: false });
      expect(repository.listMovements).not.toHaveBeenCalled();
    });

    it('gives an unverified address nothing where logins are personal, also with mine', async () => {
      const repository = repositoryWith();

      expect(await list(repository, { actor: { ...PILOT, emailVerified: false }, mine: true }))
        .toEqual({ movements: [], truncated: false });
      expect(await list(repository, { actor: { ...PILOT, emailVerified: undefined } }))
        .toEqual({ movements: [], truncated: false });
      expect(repository.listMovements).not.toHaveBeenCalled();
    });

    it('reads the own movements of an unverified address where access is shared', async () => {
      const repository = repositoryWith();
      const { policy: shared } = loadVariant('lspv');

      await list(repository, { policy: shared, actor: { ...PILOT, emailVerified: false }, types: ['arrival'], mine: true });

      expect(repository.listMovements).toHaveBeenCalledWith(
        'arrival', expect.objectContaining({ owner: 'pilot@example.com' }));
    });

    it('drops what the query should not have returned (defence in depth)', async () => {
      const repository = repositoryWith({
        departures: [
          ['d1', { ...at('2026-11-21T08:00:00.000Z'), createdBy: 'pilot@example.com' }], // outside the period
          ['d2', { ...at('2026-11-20T08:00:00.000Z'), createdBy: 'other@example.com' }], // not own
          ['d3', { dateTime: 'x', createdBy: 'pilot@example.com' }], // no timestamp
        ],
      });

      expect((await list(repository, { types: ['departure'] })).movements).toEqual([]);
    });

    it('reports truncation past the limit', async () => {
      const departures = [0, 1, 2].map(i => [`d${i}`, { ...at(`2026-11-20T1${i}:00:00.000Z`), createdBy: 'pilot@example.com' }]);
      const result = await list(repositoryWith({ departures }), { types: ['departure'], limit: 2 });

      expect(result.truncated).toBe(true);
      expect(result.movements).toHaveLength(2);
    });

    it('says of each movement whether its aircraft is based at the aerodrome, reading the list once', async () => {
      const own = (iso, immatriculation) => ({ ...at(iso), createdBy: 'pilot@example.com', immatriculation });
      const repository = repositoryWith({
        departures: [['d1', own('2026-11-20T08:00:00.000Z', 'HBKOF')], ['d2', own('2026-11-20T09:00:00.000Z', 'HBSGT')]],
        arrivals: [['a1', { ...at('2026-11-20T10:00:00.000Z'), createdBy: 'pilot@example.com' }]],
        based: ['HBKOF', 'HBPIV'],
      });

      const { movements } = await list(repository);

      expect(movements.map(m => [m.key, m.homeBase])).toEqual([['d1', true], ['d2', false], ['a1', false]]);
      expect(repository.loadBasedAircraft).toHaveBeenCalledTimes(1);
    });

    it('says of each arrival whether its pilot pays the landing fee in Flightbox', async () => {
      const own = (iso, immatriculation) => ({ ...at(iso), createdBy: 'pilot@example.com', immatriculation });
      const repository = () => repositoryWith({
        departures: [['d1', own('2026-11-20T08:00:00.000Z', 'HBETX')]],
        arrivals: [['a1', own('2026-11-20T09:00:00.000Z', 'HBETX')], ['a2', own('2026-11-20T10:00:00.000Z', 'HBSGT')]],
        based: ['HBETX'],
      });
      const payable = movements => movements.map(m => [m.key, m.landingFeePayable]);

      // lsze: based aircraft pay there too (homebasePayment).
      expect(payable((await list(repository())).movements)).toEqual([['d1', undefined], ['a1', true], ['a2', true]]);
      // Elsewhere a based aircraft's fee is billed otherwise.
      const { movements } = await list(repository(), { policy: { ...policy, homebasePayment: false } });
      expect(payable(movements)).toEqual([['d1', undefined], ['a1', false], ['a2', true]]);
    });

    describe('associatedMovement', () => {
      const own = iso => ({ ...at(iso), createdBy: 'pilot@example.com' });
      const associated = movements => movements.map(m => [m.key, m.associatedMovement]);

      it('loads the stored associations of the listed movements once, read by the server', async () => {
        const repository = repositoryWith({
          departures: [['d1', own('2026-11-20T08:00:00.000Z')]],
          arrivals: [['a1', own('2026-11-20T10:00:00.000Z')]],
        });

        await list(repository);

        expect(repository.loadMovementAssociations).toHaveBeenCalledTimes(1);
        expect(repository.loadMovementAssociations.mock.calls[0]).toEqual(
          [[{ type: 'departure', key: 'd1' }, { type: 'arrival', key: 'a1' }]]);
      });

      it('is left out while not determined, says none, and ignores a stray stored field', async () => {
        const repository = repositoryWith({
          departures: [
            ['d1', { ...own('2026-11-20T08:00:00.000Z'), associatedMovement: { type: 'arrival', key: 'x' } }],
            ['d2', own('2026-11-20T09:00:00.000Z')],
            ['d3', own('2026-11-20T10:00:00.000Z')],
          ],
          associations: { 'departure/d2': { type: 'none' }, 'departure/d3': { type: 'glider', key: 'k' } },
        });

        const { movements } = await list(repository);

        expect(associated(movements)).toEqual([['d1', undefined], ['d2', { type: 'none' }], ['d3', undefined]]);
        expect(movements[0]).not.toHaveProperty('associatedMovement');
        expect(repository.findMovementOwners).not.toHaveBeenCalled();
      });

      it('names a pilot\'s own associated movement found in the list, without a read', async () => {
        const repository = repositoryWith({
          departures: [['d1', own('2026-11-20T08:00:00.000Z')]],
          arrivals: [['a1', own('2026-11-20T10:00:00.000Z')]],
          associations: { 'departure/d1': { key: 'a1', type: 'arrival' }, 'arrival/a1': { key: 'd1', type: 'departure' } },
        });

        const { movements } = await list(repository);

        expect(associated(movements)).toEqual([
          ['d1', { type: 'arrival', key: 'a1', position: 'after' }],
          ['a1', { type: 'departure', key: 'd1', position: 'before' }],
        ]);
        expect(repository.findMovementOwners).not.toHaveBeenCalled();
        expect(repository.findMovementTimes).not.toHaveBeenCalled();
      });

      it('says whether an associated movement outside the list lies before or after, also another pilot\'s', async () => {
        // A visiting aircraft: Flightbox pairs its departure with the arrival before it.
        const repository = repositoryWith({
          departures: [
            ['d1', own('2026-11-20T08:00:00.000Z')],
            ['d2', own('2026-11-20T09:00:00.000Z')],
            ['d3', own('2026-11-20T10:00:00.000Z')],
          ],
          associations: {
            'departure/d1': { key: 'a-before', type: 'arrival' },
            'departure/d2': { key: 'a-after', type: 'arrival' },
            'departure/d3': { key: 'a-gone', type: 'arrival' },
          },
          owners: { 'arrival/a-before': 'other@example.com', 'arrival/a-after': 'pilot@example.com' },
          times: {
            'arrival/a-before': Date.parse('2026-11-19T15:00:00.000Z'),
            'arrival/a-after': Date.parse('2026-11-21T08:30:00.000Z'),
          },
        });

        const { movements } = await list(repository, { types: ['departure'] });

        expect(associated(movements)).toEqual([
          ['d1', { type: 'arrival', position: 'before' }],
          ['d2', { type: 'arrival', key: 'a-after', position: 'after' }],
          ['d3', { type: 'arrival' }],
        ]);
        expect(repository.findMovementTimes).toHaveBeenCalledTimes(1);
        expect(repository.findMovementTimes).toHaveBeenCalledWith(
          [{ type: 'arrival', key: 'a-before' }, { type: 'arrival', key: 'a-after' }, { type: 'arrival', key: 'a-gone' }]);
      });

      it('reads the owners of the others once each, and names only the own', async () => {
        const repository = repositoryWith({
          departures: [
            ['d1', own('2026-11-20T08:00:00.000Z')],
            ['d2', own('2026-11-20T09:00:00.000Z')],
            ['d3', own('2026-11-20T10:00:00.000Z')],
            ['d4', own('2026-11-20T11:00:00.000Z')],
          ],
          associations: {
            'departure/d1': { key: 'a-out', type: 'arrival' },
            'departure/d2': { key: 'a-other', type: 'arrival' },
            'departure/d3': { key: 'a-other', type: 'arrival' },
            'departure/d4': { key: 'a-denied', type: 'arrival' },
          },
          owners: { 'arrival/a-out': 'pilot@example.com', 'arrival/a-other': 'other@example.com' },
        });

        const { movements } = await list(repository, { types: ['departure'] });

        expect(associated(movements)).toEqual([
          ['d1', { type: 'arrival', key: 'a-out' }],
          ['d2', { type: 'arrival' }],
          ['d3', { type: 'arrival' }],
          ['d4', { type: 'arrival' }],
        ]);
        expect(repository.findMovementOwners).toHaveBeenCalledTimes(1);
        expect(repository.findMovementOwners).toHaveBeenCalledWith(
          [{ type: 'arrival', key: 'a-out' }, { type: 'arrival', key: 'a-other' }, { type: 'arrival', key: 'a-denied' }]);
      });

      it('names every associated movement to a reader who may see all, without owner reads', async () => {
        const repository = repositoryWith({
          all: true,
          departures: [['d1', { ...at('2026-11-20T08:00:00.000Z'), createdBy: 'other@example.com' }]],
          associations: { 'departure/d1': { key: 'a1', type: 'arrival' } },
        });

        const { movements } = await list(repository);

        expect(associated(movements)).toEqual([['d1', { type: 'arrival', key: 'a1' }]]);
        expect(repository.findMovementOwners).not.toHaveBeenCalled();
        expect(repository.findMovementTimes).toHaveBeenCalledWith([{ type: 'arrival', key: 'a1' }]);
      });

      it('reads no associations for an empty list', async () => {
        const repository = repositoryWith();

        await list(repository);

        expect(repository.loadMovementAssociations).not.toHaveBeenCalled();
        expect(repository.findMovementTimes).not.toHaveBeenCalled();
        expect(repository.loadBasedAircraft).not.toHaveBeenCalled();
      });
    });

    it('gives a caller without e-mail and without the right to see all nothing', async () => {
      const repository = repositoryWith();

      const withoutEmail = { uid: 'nomail-uid', email: null, emailVerified: false, isAdmin: false, isGuest: false, isKiosk: false };

      expect(await list(repository, { actor: withoutEmail })).toEqual({ movements: [], truncated: false });
      expect(repository.listMovements).not.toHaveBeenCalled();
    });

    describe('shared sessions', () => {
      const shared = loadVariant('lspv').policy;
      const SESSIONS = [
        ['guest by flag', { uid: 'guest-session', email: null, isAdmin: false, isGuest: true, isKiosk: false }],
        ['kiosk by flag', { uid: 'kiosk-session', email: null, isAdmin: false, isGuest: false, isKiosk: true }],
        ['guest by uid', { ...ACTORS.guest }],
        ['kiosk by uid', { ...ACTORS.kiosk }],
      ];

      it.each([['personal', policy], ['shared', shared]])(
        'refuses guest and kiosk as the web app\'s list does, without reading anything (%s access)', async (label, access) => {
          expect(access.personalAccess).toBe(label === 'personal');
          for (const [name, actor] of SESSIONS) {
            const repository = repositoryWith({
              all: true,
              departures: [['d1', { ...at('2026-11-20T09:00:00.000Z'), createdBy: 'pilot@example.com' }]],
            });

            const result = await listMovements({ repository, policy: access, actor, fromMs: FROM, toMs: TO });

            expect([name, result]).toEqual([name, { ok: false, code: 'permission-denied', reason: 'shared-session' }]);
            Object.entries(repository).forEach(([method, fn]) => expect([name, method, fn.mock.calls.length]).toEqual([name, method, 0]));
          }
        });

      it('keeps listing everything to a static login where access is shared, in the same shape', async () => {
        const staticLogin = { uid: 'foo', email: null, isAdmin: false, isGuest: false, isKiosk: false };
        const repository = repositoryWith({
          departures: [['d1', { ...at('2026-11-20T09:00:00.000Z'), createdBy: 'pilot@example.com' }]],
        });

        const result = await listMovements({ repository, policy: shared, actor: staticLogin, fromMs: FROM, toMs: TO });

        expect(Object.keys(result).sort()).toEqual(['movements', 'truncated']);
        expect(result.movements.map(m => m.key)).toEqual(['d1']);
      });
    });
  });
});

// Once the database rules no longer filter these reads (I3b-2: the
// repository reads with the Admin SDK, everything it is asked for), the
// use case is the only gate: it gives each reader exactly what the rules
// let it read while the API read as the caller, never more.
describe('functions', () => {
  describe('movements/application/listMovements with a repository that reads everything', () => {
    const {
      ALL, OWN, NONE, REFUSED, FROM: PERIOD_FROM, TO: PERIOD_TO, PILOT, PILOT_UPPER, PREFIX, ROWS,
      ASSOCIATIONS, PATHS, API_SCOPES, apiReaders, expectedListKeys, createdByOf, everythingRepository, accessOf,
    } = require('./testing/apiReadCases');
    const { ACTORS: READERS } = require('../domain/testing/readCases');
    const { toOrderKey } = require('../domain/orderKey');
    const POLICIES = [loadVariant('lsze').policy, loadVariant('lspv').policy];
    const keysOf = movements => movements.map(m => `${m.type}/${m.key}`).sort();
    const callsOf = (calls, method) => calls.filter(([name]) => name === method).map(([, ...args]) => args);

    it('has a scope for every reader of the read cases, on both accesses', () => {
      expect(Object.keys(API_SCOPES.personal).sort()).toEqual(Object.keys(READERS).sort());
      expect(Object.keys(API_SCOPES.shared).sort()).toEqual(Object.keys(READERS).sort());
      expect(POLICIES.map(accessOf)).toEqual(['personal', 'shared']);
    });

    it('stores a row of a prefix-sharing address inside the pilot\'s own range', () => {
      const [, , dateTime] = ROWS.find(([, key]) => key === 'prefixArr');
      const orderKey = toOrderKey(PREFIX, -Date.parse(dateTime));

      expect(orderKey > toOrderKey(PILOT, -PERIOD_TO)).toBe(true);
      expect(orderKey < toOrderKey(PILOT, -PERIOD_FROM)).toBe(true);
      expect(PREFIX).not.toBe(PILOT);
    });

    POLICIES.forEach(access => {
      apiReaders(access).forEach(({ name, actor, facts, scope }) => {
        [false, true].forEach(mine => {
          const expectedScope = scope[mine ? 1 : 0];
          const seesAll = scope[0] === ALL;

          it(`${accessOf(access)} access, ${name}${mine ? ', mine' : ''}: ${expectedScope}`, async () => {
            const { repository, calls } = everythingRepository(access, facts);

            const result = await listMovements({
              repository, policy: access, actor, fromMs: PERIOD_FROM, toMs: PERIOD_TO, mine,
            });

            if (expectedScope === REFUSED) {
              expect(result).toEqual({ ok: false, code: 'permission-denied', reason: 'shared-session' });
              expect(calls).toEqual([]);
              return;
            }
            if (expectedScope === NONE) {
              expect(result).toEqual({ movements: [], truncated: false });
              expect(callsOf(calls, 'listMovements')).toEqual([]);
              return;
            }
            expect(keysOf(result.movements)).toEqual(expectedListKeys(expectedScope, actor.email));
            // The key of an associated movement: to a reader who may see
            // all, else only where it was created with exactly the
            // caller's address.
            result.movements.forEach(movement => {
              const partner = movement.associatedMovement;
              if (!partner || partner.type === 'none') {
                return;
              }
              const stored = ASSOCIATIONS[PATHS[movement.type]][movement.key];
              const readable = seesAll || createdByOf(stored.type, stored.key) === actor.email;
              expect([movement.key, partner.key]).toEqual([movement.key, readable ? stored.key : undefined]);
            });
            // One query per type: by the caller's address in the own scope,
            // and no caller to read as.
            const owner = expectedScope === OWN ? actor.email : null;
            expect(callsOf(calls, 'listMovements').sort()).toEqual([
              ['arrival', { fromMs: PERIOD_FROM, toMs: PERIOD_TO, owner, limit: 201 }],
              ['departure', { fromMs: PERIOD_FROM, toMs: PERIOD_TO, owner, limit: 201 }],
            ]);
            callsOf(calls, 'findMovementOwners').forEach(args => expect(args).toHaveLength(1));
          });
        });
      });
    });

    describe('the own scope', () => {
      const personal = POLICIES[0];
      const PILOT_READER = apiReaders(personal).find(reader => reader.name === 'pilot');
      const list = (actor, facts, props = {}) => {
        const { repository, calls } = everythingRepository(personal, facts);
        return listMovements({
          repository, policy: personal, actor, fromMs: PERIOD_FROM, toMs: PERIOD_TO, ...props,
        }).then(result => ({ result, calls }));
      };

      it('drops a row of a prefix-sharing address that the owner query returns', async () => {
        const { result } = await list(PILOT_READER.actor, PILOT_READER.facts);

        expect(keysOf(result.movements)).not.toContain('arrival/prefixArr');
        expect(JSON.stringify(result.movements)).not.toContain(PREFIX);
      });

      it('drops a row whose createdBy differs from the address in letter case only', async () => {
        const { result } = await list(PILOT_READER.actor, PILOT_READER.facts);

        expect(keysOf(result.movements)).toEqual(['arrival/pArr', 'arrival/pArr2', 'departure/pDep']);
        expect(JSON.stringify(result.movements)).not.toContain(PILOT_UPPER);
      });

      it('gives the capitalised address only what it created itself', async () => {
        const upper = apiReaders(personal).find(reader => reader.name === 'pilotOtherCase');

        const { result } = await list(upper.actor, upper.facts);

        expect(keysOf(result.movements)).toEqual(['departure/upperDep']);
      });

      it('gives an admin with mine only the rows created with exactly the address', async () => {
        const admin = apiReaders(personal).find(reader => reader.name === 'admin');

        const { result } = await list({ ...admin.actor, email: 'ADMIN@example.com' }, admin.facts, { mine: true });

        expect(result.movements).toEqual([]);
      });

      it('never names a case variant\'s or a prefix-sharing address\'s associated movement to a pilot', async () => {
        const { result, calls } = await list(PILOT_READER.actor, PILOT_READER.facts);

        const partners = Object.fromEntries(result.movements.map(m => [m.key, m.associatedMovement]));
        expect(partners.pDep).toEqual({ type: 'arrival', position: 'after' });
        expect(partners.pArr).toEqual({ type: 'departure', position: 'after' });
        // Its own outside the period, with its key
        expect(partners.pArr2).toEqual({ type: 'departure', key: 'pOld', position: 'before' });
        // The owners are read without a caller
        callsOf(calls, 'findMovementOwners').forEach(args => expect(args).toHaveLength(1));
      });

      it('gives nothing to an address that is not verified, without reading', async () => {
        const { result, calls } = await list({ ...PILOT_READER.actor, emailVerified: false }, PILOT_READER.facts);

        expect(result).toEqual({ movements: [], truncated: false });
        expect(callsOf(calls, 'listMovements')).toEqual([]);
        expect(callsOf(calls, 'findMovementOwners')).toEqual([]);
      });
    });
  });
});
