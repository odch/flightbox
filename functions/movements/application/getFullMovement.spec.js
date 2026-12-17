'use strict';

const { getFullMovement } = require('./getFullMovement');
const { loadVariant } = require('../domain/testing/projectPolicies');

const DATE_TIME = '2026-11-20T09:15:00.000Z';

const PILOT = Object.freeze({
  uid: 'pilot-uid', email: 'pilot@example.com', emailVerified: true, isAdmin: false, isGuest: false, isKiosk: false,
});
const READER = Object.freeze({ ...PILOT, uid: 'reader-uid', email: 'reader@example.com' });
const ADMIN = Object.freeze({ ...PILOT, uid: 'admin-uid', email: 'admin@example.com', isAdmin: true });
const GUEST = Object.freeze({
  uid: 'guest', email: null, emailVerified: false, isAdmin: false, isGuest: true, isKiosk: false,
});

const storedBy = (createdBy, overrides = {}) => ({
  dateTime: DATE_TIME,
  negativeTimestamp: -Date.parse(DATE_TIME),
  immatriculation: 'HBABC',
  firstname: 'Hans',
  phone: '+41 79 000 00 00',
  createdBy,
  createdBy_orderKey: `${createdBy}_x`,
  ...overrides,
});

// facts as loadReaderFacts answers them; stored: what findMovement answers.
function repositoryWith({ facts = { appUid: 'pilot-uid', admin: false, onReadAccessList: false }, stored = null } = {}) {
  return {
    loadReaderFacts: jest.fn(async () => facts),
    findMovement: jest.fn(async () => stored),
    readMovement: jest.fn(async () => {
      throw new Error('readMovement must not be used');
    }),
    loadMovementAssociations: jest.fn(async () => {
      throw new Error('loadMovementAssociations must not be used');
    }),
  };
}

const deferred = () => {
  let resolve;
  const promise = new Promise(done => {
    resolve = done;
  });
  return { promise, resolve };
};

describe('functions', () => {
  describe('movements/application/getFullMovement', () => {
    const { policy } = loadVariant('lsze');
    const get = (repository, actor = PILOT, args = {}) =>
      getFullMovement({ repository, policy, actor, type: 'departure', key: 'd1', ...args });

    it('starts both reads before either resolves', async () => {
      const facts = deferred();
      const stored = deferred();
      const repository = {
        loadReaderFacts: jest.fn(() => facts.promise),
        findMovement: jest.fn(() => stored.promise),
      };

      const result = get(repository);
      await Promise.resolve();

      expect(repository.loadReaderFacts).toHaveBeenCalledWith(PILOT);
      expect(repository.findMovement).toHaveBeenCalledWith('departure', 'd1');
      stored.resolve(storedBy('pilot@example.com'));
      facts.resolve({ appUid: 'pilot-uid', admin: false, onReadAccessList: false });
      await expect(result).resolves.toEqual({
        movement: {
          type: 'departure', key: 'd1', dateTime: DATE_TIME, immatriculation: 'HBABC', firstname: 'Hans',
          phone: '+41 79 000 00 00', createdBy: 'pilot@example.com',
        },
      });
    });

    it('gives a pilot the own movement in full', async () => {
      const repository = repositoryWith({ stored: storedBy('pilot@example.com', { remarks: 'note', own: true }) });

      expect(await get(repository)).toEqual({
        movement: {
          type: 'departure', key: 'd1', dateTime: DATE_TIME, immatriculation: 'HBABC', firstname: 'Hans',
          phone: '+41 79 000 00 00', remarks: 'note', createdBy: 'pilot@example.com',
        },
      });
      expect(repository.findMovement).toHaveBeenCalledTimes(1);
      expect(repository.readMovement).not.toHaveBeenCalled();
      expect(repository.loadMovementAssociations).not.toHaveBeenCalled();
    });

    it('takes type and key from the arguments', async () => {
      const repository = repositoryWith({ stored: storedBy('pilot@example.com', { type: 'departure', key: 'x' }) });

      const { movement } = await get(repository, PILOT, { type: 'arrival', key: 'a1' });

      expect(repository.findMovement).toHaveBeenCalledWith('arrival', 'a1');
      expect(movement.type).toBe('arrival');
      expect(movement.key).toBe('a1');
    });

    it('gives a pilot none for another pilot\'s movement', async () => {
      expect(await get(repositoryWith({ stored: storedBy('other@example.com') }))).toBeNull();
      expect(await get(repositoryWith({ stored: storedBy('Pilot@example.com') }))).toBeNull();
    });

    it('gives a read-access login another\'s movement in full', async () => {
      const repository = repositoryWith({
        facts: { appUid: 'reader-uid', admin: false, onReadAccessList: true },
        stored: storedBy('other@example.com'),
      });

      expect(await get(repository, READER)).toEqual({
        movement: {
          type: 'departure', key: 'd1', dateTime: DATE_TIME, immatriculation: 'HBABC', firstname: 'Hans',
          phone: '+41 79 000 00 00', createdBy: 'other@example.com',
        },
      });
    });

    it('gives an admin another\'s movement in full', async () => {
      const repository = repositoryWith({
        facts: { appUid: 'admin-uid', admin: true, onReadAccessList: false },
        stored: storedBy('other@example.com'),
      });

      expect((await get(repository, ADMIN)).movement).toMatchObject({ firstname: 'Hans', createdBy: 'other@example.com' });
    });

    it('gives an unverified listed address none of another\'s', async () => {
      const repository = repositoryWith({
        facts: { appUid: 'reader-uid', admin: false, onReadAccessList: true },
        stored: storedBy('other@example.com'),
      });

      expect(await get(repository, { ...READER, emailVerified: false })).toBeNull();
    });

    it('gives none when nothing is stored, also to an admin', async () => {
      expect(await get(repositoryWith())).toBeNull();
      expect(await get(repositoryWith({ facts: { appUid: 'admin-uid', admin: true, onReadAccessList: false } }), ADMIN))
        .toBeNull();
    });

    it('gives a guest none on personal access and any on shared access', async () => {
      const facts = { appUid: 'guest', admin: false, onReadAccessList: false };
      expect(await get(repositoryWith({ facts, stored: storedBy('other@example.com') }), GUEST)).toBeNull();

      const shared = loadVariant('lspv').policy;
      const result = await getFullMovement({
        repository: repositoryWith({ facts, stored: storedBy('other@example.com') }),
        policy: shared,
        actor: GUEST,
        type: 'departure',
        key: 'd1',
      });
      expect(result.movement).toMatchObject({ firstname: 'Hans', createdBy: 'other@example.com' });
    });

    // The route gives tokens of the central login getMovement.js; should
    // one reach this use case, the domain still refuses: a central-login
    // token is never widened.
    it('gives a token of the central login none, even with the facts of an admin', async () => {
      const loginActor = { ...PILOT, uid: 'login:7f3c1a52', scopes: ['movements:read'] };
      const facts = { appUid: 'admin-uid', admin: true, onReadAccessList: true };

      expect(await get(repositoryWith({ facts, stored: storedBy('pilot@example.com') }), loginActor)).toBeNull();
      expect(await get(repositoryWith({ facts, stored: storedBy('other@example.com') }), loginActor)).toBeNull();
    });

    it('passes repository errors on', async () => {
      const failingFacts = repositoryWith({ stored: storedBy('pilot@example.com') });
      failingFacts.loadReaderFacts.mockRejectedValue(new Error('facts down'));
      await expect(get(failingFacts)).rejects.toThrow('facts down');

      const failingFind = repositoryWith();
      failingFind.findMovement.mockRejectedValue(new Error('database down'));
      await expect(get(failingFind)).rejects.toThrow('database down');
    });
  });
});
