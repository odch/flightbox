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

    it('gives a pilot their own movement as the list would, read as the pilot', async () => {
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
      expect(repository.readMovement).toHaveBeenCalledWith(
        'arrival', 'a1', { uid: 'pilot-uid', email: 'pilot@example.com', emailVerified: true });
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

    it('gives an admin another\'s movement without personal data, read as the app user', async () => {
      const repository = repositoryWith({
        all: true, stored: { ...at(DATE_TIME), createdBy: 'other@example.com', firstname: 'Erika', immatriculation: 'HBKOF' },
      });

      const result = await get(repository);

      expect(result).toEqual({
        movement: { type: 'arrival', key: 'a1', own: false, dateTime: DATE_TIME, immatriculation: 'HBKOF', homeBase: false, landingFeePayable: true },
      });
      expect(repository.readMovement).toHaveBeenCalledWith('arrival', 'a1', expect.objectContaining({ uid: 'reader' }));
      expect(repository.findMovementOwners).not.toHaveBeenCalled();
    });

    it('gives a caller without e-mail and without the right to see all nothing, without reading', async () => {
      const repository = repositoryWith({ stored: { ...at(DATE_TIME), createdBy: 'pilot@example.com' } });

      expect(await get(repository, { ...ACTORS.guest, isGuest: true, isKiosk: false })).toBeNull();
      expect(repository.readMovement).not.toHaveBeenCalled();
    });
  });
});
