'use strict';

const { deleteMovement } = require('./deleteMovement');
const { loadVariant } = require('../domain/testing/projectPolicies');
const { LOCK_DATE, LOCK_DATE_ISO, BEFORE_LOCK } = require('../domain/testing/movementCases');

const DATE_TIME = '2026-06-16T10:00:00.000Z';

const PILOT = Object.freeze({
  uid: 'pilot-uid', email: 'pilot@example.com', emailVerified: true, isAdmin: false, isGuest: false, isKiosk: false,
});
const ADMIN = Object.freeze({ ...PILOT, uid: 'admin-uid', email: 'admin@example.com', isAdmin: true });
const READER = Object.freeze({ ...PILOT, uid: 'reader-uid', email: 'reader@example.com' });
const GUEST = Object.freeze({
  uid: 'guest', email: null, emailVerified: false, isAdmin: false, isGuest: true, isKiosk: false,
});
const KIOSK = Object.freeze({ ...GUEST, uid: 'kiosk', isGuest: false, isKiosk: true });

const OK = { ok: true };
const SHARED_SESSION = { ok: false, code: 'permission-denied', reason: 'shared-session' };
const NOT_FOUND = { ok: false, code: 'not-found', reason: 'not-found' };
const NOT_OWNER = { ok: false, code: 'permission-denied', reason: 'not-owner' };
const LOCKED = { ok: false, code: 'failed-precondition', reason: 'movement-locked' };

const at = (dateTime, createdBy) => ({
  dateTime, negativeTimestamp: -Date.parse(dateTime), immatriculation: 'HBABC', createdBy,
});

const PILOT_FACTS = { appUid: 'pilot-uid', admin: false, onReadAccessList: false };
const ADMIN_FACTS = { appUid: 'admin-uid', admin: true, onReadAccessList: false };
const READER_FACTS = { appUid: 'reader-uid', admin: false, onReadAccessList: true };
const LOCK = { lockDate: LOCK_DATE, lockDateIso: LOCK_DATE_ISO };

// deleteMovementIf answers `answer`, or by default what decide gives for
// `stored`, as the adapter does for one attempt.
function repositoryWith({ facts = PILOT_FACTS, settings = {}, stored = null, answer } = {}) {
  return {
    loadReaderFacts: jest.fn(async () => facts),
    loadWriteSettings: jest.fn(async () => settings),
    deleteMovementIf: jest.fn(async (type, key, decide) => (answer !== undefined ? answer : decide(stored))),
  };
}

describe('functions', () => {
  describe('movements/application/deleteMovement', () => {
    const { policy } = loadVariant('lsze');
    const remove = (repository, actor = PILOT) =>
      deleteMovement({ repository, policy, actor, type: 'departure', key: 'd1' });
    // The decide function the use case passed to the repository.
    const decideOf = repository => repository.deleteMovementIf.mock.calls[0][2];

    it.each([['guest', GUEST], ['kiosk', KIOSK]])('refuses a %s without touching the repository', async (label, actor) => {
      const repository = repositoryWith({ stored: at(DATE_TIME, null) });

      expect(await remove(repository, actor)).toEqual(SHARED_SESSION);
      expect(repository.loadReaderFacts).not.toHaveBeenCalled();
      expect(repository.loadWriteSettings).not.toHaveBeenCalled();
      expect(repository.deleteMovementIf).not.toHaveBeenCalled();
    });

    it('refuses a shared session by uid alone, also on shared access', async () => {
      const repository = repositoryWith();
      const result = await deleteMovement({
        repository, policy: loadVariant('lspv').policy, actor: { uid: 'kiosk', email: null }, type: 'arrival', key: 'a1',
      });

      expect(result).toEqual(SHARED_SESSION);
      expect(repository.deleteMovementIf).not.toHaveBeenCalled();
    });

    it('loads facts and settings and deletes through the repository with a decide function', async () => {
      const repository = repositoryWith({ stored: at(DATE_TIME, 'pilot@example.com') });

      expect(await remove(repository)).toEqual(OK);
      expect(repository.loadReaderFacts).toHaveBeenCalledWith(PILOT);
      expect(repository.loadWriteSettings).toHaveBeenCalledTimes(1);
      expect(repository.deleteMovementIf).toHaveBeenCalledTimes(1);
      expect(repository.deleteMovementIf).toHaveBeenCalledWith('departure', 'd1', expect.any(Function));
    });

    it('decides with the pilot\'s facts and the lock settings', async () => {
      const repository = repositoryWith({ settings: LOCK, answer: OK });
      await remove(repository);
      const decide = decideOf(repository);

      expect(decide(at(DATE_TIME, 'pilot@example.com'))).toEqual(OK);
      expect(decide(at(DATE_TIME, 'other@example.com'))).toEqual(NOT_FOUND);
      expect(decide(at(BEFORE_LOCK, 'pilot@example.com'))).toEqual(LOCKED);
      expect(decide(null)).toEqual(NOT_FOUND);
      // Pure: the same answer when called again (transaction retries).
      expect(decide(at(DATE_TIME, 'pilot@example.com'))).toEqual(OK);
    });

    it('decides with the facts of an admin and of a read-access login', async () => {
      const admin = repositoryWith({ facts: ADMIN_FACTS, settings: LOCK, answer: OK });
      await remove(admin, ADMIN);
      expect(decideOf(admin)(at(DATE_TIME, 'other@example.com'))).toEqual(OK);
      expect(decideOf(admin)(at(BEFORE_LOCK, 'other@example.com'))).toEqual(LOCKED);
      expect(decideOf(admin)({ ...at(DATE_TIME), anonymized: true })).toEqual(LOCKED);

      const reader = repositoryWith({ facts: READER_FACTS, answer: OK });
      await remove(reader, READER);
      expect(decideOf(reader)(at(DATE_TIME, 'other@example.com'))).toEqual(NOT_OWNER);
      expect(decideOf(reader)(at(DATE_TIME, 'reader@example.com'))).toEqual(OK);
    });

    it('treats a stale admin (/admins/<uid> false) as a pilot', async () => {
      const repository = repositoryWith({ facts: { appUid: 'stale-uid', admin: false, onReadAccessList: false }, answer: OK });
      await remove(repository, { ...PILOT, uid: 'stale-uid', isAdmin: false });
      expect(decideOf(repository)(at(DATE_TIME, 'other@example.com'))).toEqual(NOT_FOUND);
    });

    // The route takes no token of the central login (401); should one
    // reach this use case, it deletes nothing, not even its own movement.
    it('decides not-found for a token of the central login, even with the facts of an admin', async () => {
      const loginActor = { ...PILOT, uid: 'login:7f3c1a52', scopes: ['movements:write'] };
      const repository = repositoryWith({ facts: ADMIN_FACTS, answer: OK });
      await remove(repository, loginActor);

      expect(decideOf(repository)(at(DATE_TIME, 'pilot@example.com'))).toEqual(NOT_FOUND);
      expect(decideOf(repository)(at(DATE_TIME, 'other@example.com'))).toEqual(NOT_FOUND);
    });

    it('returns the repository\'s decision', async () => {
      expect(await remove(repositoryWith({ answer: LOCKED }))).toEqual(LOCKED);
      expect(await remove(repositoryWith({ answer: NOT_FOUND }))).toEqual(NOT_FOUND);
      expect(await remove(repositoryWith({ answer: OK }))).toEqual(OK);
    });

    it('tolerates no settings at all', async () => {
      const repository = repositoryWith({ settings: null, answer: OK });
      await remove(repository);

      expect(decideOf(repository)(at(BEFORE_LOCK, 'pilot@example.com'))).toEqual(OK);
    });

    it('passes repository errors on', async () => {
      const facts = repositoryWith();
      facts.loadReaderFacts.mockRejectedValue(new Error('facts down'));
      await expect(remove(facts)).rejects.toThrow('facts down');

      const settings = repositoryWith();
      settings.loadWriteSettings.mockRejectedValue(new Error('settings down'));
      await expect(remove(settings)).rejects.toThrow('settings down');

      const transaction = repositoryWith();
      transaction.deleteMovementIf.mockRejectedValue(new Error('transaction failed'));
      await expect(remove(transaction)).rejects.toThrow('transaction failed');
    });
  });
});
