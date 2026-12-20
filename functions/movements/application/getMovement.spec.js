'use strict';

const { getMovement } = require('./getMovement');
const { loadVariant } = require('../domain/testing/projectPolicies');
const { ACTORS } = require('../domain/testing/movementCases');

const DATE_TIME = '2026-11-20T09:15:00.000Z';
const at = iso => ({ dateTime: iso, negativeTimestamp: -Date.parse(iso) });

// all: the reader is an admin; listed: the reader's address is on the read
// access list. stored: what readMovement answers; associations and owners
// as in listMovements.spec.js.
function repositoryWith({ all = false, listed = false, stored = null, associations = {}, owners = {} } = {}) {
  return {
    loadReaderFacts: jest.fn(async () => ({ appUid: all ? 'reader' : null, admin: all, onReadAccessList: listed })),
    readMovement: jest.fn(async () => stored),
    loadMovementAssociations: jest.fn(async () => new Map(Object.entries(associations))),
    loadBasedAircraft: jest.fn(async () => new Set()),
    findMovementOwners: jest.fn(async () => new Map(Object.entries(owners))),
    findMovementTimes: jest.fn(async () => new Map()),
  };
}

describe('functions', () => {
  describe('movements/application/getMovement', () => {
    const { policy } = loadVariant('lsze');
    // Signed in with an e-mail code
    const PILOT = { ...ACTORS.pilot, emailVerified: true, isGuest: false, isKiosk: false };
    const get = (repository, actor = PILOT) =>
      getMovement({ repository, policy, actor, type: 'arrival', key: 'a1' });

    it('gives a pilot their own movement as the list would', async () => {
      const repository = repositoryWith({
        stored: { ...at(DATE_TIME), createdBy: 'pilot@example.com', firstname: 'Hans' },
        associations: { 'arrival/a1': { type: 'departure', key: 'd1' } },
        owners: { 'departure/d1': 'pilot@example.com' },
      });

      const result = await get(repository);

      expect(result).toEqual({
        movement: {
          type: 'arrival', key: 'a1', own: true, dateTime: DATE_TIME, createdBy: 'pilot@example.com', firstname: 'Hans',
          homeBase: false, landingFeePayable: true, associatedMovement: { type: 'departure', key: 'd1' },
        },
      });
      expect(repository.readMovement).toHaveBeenCalledWith('arrival', 'a1');
    });

    it('loads the association of the movement once, read by the server without the caller', async () => {
      const repository = repositoryWith({
        stored: { ...at(DATE_TIME), createdBy: 'pilot@example.com' },
        associations: { 'arrival/a1': { type: 'none' } },
      });

      await get(repository);

      expect(repository.loadMovementAssociations).toHaveBeenCalledTimes(1);
      expect(repository.loadMovementAssociations.mock.calls[0]).toEqual([[{ type: 'arrival', key: 'a1' }]]);
    });

    it('gives a pilot none for another pilot\'s movement or for none at all', async () => {
      const other = repositoryWith({ stored: { ...at(DATE_TIME), createdBy: 'other@example.com' } });
      expect(await get(other)).toBeNull();
      expect(other.loadMovementAssociations).not.toHaveBeenCalled();

      expect(await get(repositoryWith())).toBeNull();
    });

    it('gives an admin another\'s movement without personal data', async () => {
      const repository = repositoryWith({
        all: true, stored: { ...at(DATE_TIME), createdBy: 'other@example.com', firstname: 'Erika', immatriculation: 'HBKOF' },
      });

      const result = await get(repository);

      expect(result).toEqual({
        movement: { type: 'arrival', key: 'a1', own: false, dateTime: DATE_TIME, immatriculation: 'HBKOF', homeBase: false, landingFeePayable: true },
      });
      expect(repository.readMovement).toHaveBeenCalledWith('arrival', 'a1');
      expect(repository.findMovementOwners).not.toHaveBeenCalled();
    });

    it('gives a caller without e-mail and without the right to see all nothing, without reading', async () => {
      const repository = repositoryWith({ stored: { ...at(DATE_TIME), createdBy: 'pilot@example.com' } });

      expect(await get(repository, { ...ACTORS.guest, isGuest: true, isKiosk: false })).toBeNull();
      expect(repository.readMovement).not.toHaveBeenCalled();
    });
  });
});

// Once the database rules no longer filter the read (I3b-2: readMovement
// reads with the Admin SDK, whoever created the movement), the use case is
// the only gate: a reader gets a movement exactly where the rules let it
// read the movement while the API read as the caller (or less: guest and
// kiosk, whose sessions are shared, get none, as on the list), and the same
// answer for one it may not read as for none at all.
describe('functions', () => {
  describe('movements/application/getMovement with a repository that reads everything', () => {
    const {
      ALL, NONE, REFUSED, ROWS, apiReaders, createdByOf, everythingRepository, accessOf,
    } = require('./testing/apiReadCases');
    const POLICIES = [loadVariant('lsze').policy, loadVariant('lspv').policy];
    const TARGETS = [...ROWS.map(([type, key]) => [type, key]), ['departure', 'missing'], ['arrival', 'missing']];
    const methodsOf = calls => calls.map(([method]) => method);

    POLICIES.forEach(access => {
      apiReaders(access).forEach(({ name, actor, facts, scope }) => {
        const seesAll = scope[0] === ALL;
        // NONE: no address it may own and not all; REFUSED: guest, kiosk.
        const readsNothing = scope[0] === NONE || scope[0] === REFUSED;

        it(`${accessOf(access)} access, ${name}: ${seesAll ? 'any movement' : readsNothing ? 'none, without reading' : 'its own only'}`, async () => {
          for (const [type, key] of TARGETS) {
            const { repository, calls } = everythingRepository(access, facts);

            const result = await getMovement({ repository, policy: access, actor, type, key });

            const exists = key !== 'missing';
            const readable = exists && !readsNothing && (seesAll || createdByOf(type, key) === actor.email);
            expect([type, key, result === null ? null : `${result.movement.type}/${result.movement.key}`])
              .toEqual([type, key, readable ? `${type}/${key}` : null]);
            if (readsNothing) {
              expect([type, key, methodsOf(calls).filter(method => method !== 'loadReaderFacts')]).toEqual([type, key, []]);
            } else {
              // Read by type and key alone: no caller to read as.
              expect([type, key, calls.filter(([method]) => method === 'readMovement')])
                .toEqual([type, key, [['readMovement', type, key]]]);
            }
            calls.filter(([method]) => method === 'findMovementOwners')
              .forEach(([, ...args]) => expect(args).toHaveLength(1));
          }
        });
      });
    });

    const personal = POLICIES[0];

    it.each(['pilot', 'central pilot', 'pilotOtherCase', 'central caller with the prefix-sharing address'])(
      'answers %s the same for a movement it may not read as for none, with the same reads', async name => {
        const { actor, facts } = apiReaders(personal).find(reader => reader.name === name);
        const foreign = everythingRepository(personal, facts);
        const missing = everythingRepository(personal, facts);

        const denied = await getMovement({ repository: foreign.repository, policy: personal, actor, type: 'departure', key: 'oDep' });
        const none = await getMovement({ repository: missing.repository, policy: personal, actor, type: 'departure', key: 'missing' });

        expect(denied).toBeNull();
        expect(none).toBeNull();
        expect(methodsOf(foreign.calls)).toEqual(methodsOf(missing.calls));
      });

    it('gives the pilot\'s address in capitals none of the pilot\'s movements, nor the pilot those of the capitals', async () => {
      const upper = apiReaders(personal).find(reader => reader.name === 'central caller with the pilot\'s address in capitals');
      const pilot = apiReaders(personal).find(reader => reader.name === 'central pilot');
      const get = ({ actor, facts }, type, key) =>
        getMovement({ repository: everythingRepository(personal, facts).repository, policy: personal, actor, type, key });

      expect(await get(upper, 'departure', 'pDep')).toBeNull();
      expect(await get(pilot, 'departure', 'upperDep')).toBeNull();
      expect(await get(upper, 'departure', 'upperDep')).toEqual({ movement: expect.objectContaining({ key: 'upperDep', own: true }) });
    });

    it('gives the pilot none of a prefix-sharing address\'s movements', async () => {
      const pilot = apiReaders(personal).find(reader => reader.name === 'central pilot');

      expect(await getMovement({
        repository: everythingRepository(personal, pilot.facts).repository, policy: personal, actor: pilot.actor, type: 'arrival', key: 'prefixArr',
      })).toBeNull();
    });

    it('gives an unverified address none where logins are personal, also its own, without reading', async () => {
      const pilot = apiReaders(personal).find(reader => reader.name === 'pilot');
      const { repository, calls } = everythingRepository(personal, pilot.facts);

      expect(await getMovement({
        repository, policy: personal, actor: { ...pilot.actor, emailVerified: false }, type: 'departure', key: 'pDep',
      })).toBeNull();
      expect(methodsOf(calls).filter(method => method !== 'loadReaderFacts')).toEqual([]);
    });

    it('names an associated movement to a pilot only when it is exactly theirs', async () => {
      const pilot = apiReaders(personal).find(reader => reader.name === 'central pilot');
      const get = key => getMovement({
        repository: everythingRepository(personal, pilot.facts).repository, policy: personal, actor: pilot.actor, type: 'arrival', key,
      });

      // pArr -> upperDep (the address in capitals), pArr2 -> pOld (own)
      expect((await get('pArr')).movement.associatedMovement).toEqual({ type: 'departure', position: 'after' });
      expect((await get('pArr2')).movement.associatedMovement).toEqual({ type: 'departure', key: 'pOld', position: 'before' });
    });
  });
});
