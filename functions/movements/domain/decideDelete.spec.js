'use strict';

const { decideDelete, isSharedSession, isLockedByDateTime } = require('./decideDelete');
const { readAccess } = require('./readAccess');
const { REASONS, CODES } = require('./reasons');
const { VARIANT_NAMES, loadVariant } = require('./testing/projectPolicies');
const {
  ACTORS, FOREIGN_OWNER, factsFor, anonymizedMovement, consistentAt, buildReadCases,
} = require('./testing/readCases');
const {
  DATE_TIME, LOCK_DATE, LOCK_DATE_ISO, BEFORE_LOCK, stored: storedMovement,
} = require('./testing/movementCases');

const ONE_DAY_MS = 24 * 60 * 60 * 1000;

const OK = { ok: true };
const SHARED_SESSION = { ok: false, code: 'permission-denied', reason: 'shared-session' };
const NOT_FOUND = { ok: false, code: 'not-found', reason: 'not-found' };
const NOT_OWNER = { ok: false, code: 'permission-denied', reason: 'not-owner' };
const LOCKED = { ok: false, code: 'failed-precondition', reason: 'movement-locked' };

const personal = loadVariant('lsze').policy;
const shared = loadVariant('lspv').policy;
const isoLock = loadVariant('lsze-lockOnDateTime').policy;

const decide = (actor, stored, { policy = personal, settings = {} } = {}) =>
  decideDelete({ actor, reader: readAccess(actor, policy, factsFor(actor)), stored, policy, settings });

const LOCK = { lockDate: LOCK_DATE, lockDateIso: LOCK_DATE_ISO };

// The pilot's own movement: dateTime in the locked period, negativeTimestamp
// recent (set by the client).
const backdated = (createdBy = ACTORS.pilot.email, overrides = {}) => storedMovement('departure', personal, {
  createdBy, dateTime: BEFORE_LOCK, negativeTimestamp: -Date.parse(DATE_TIME), ...overrides,
});

describe('decideDelete', () => {
  describe('reasons and codes', () => {
    it('adds shared-session and the not-found code, keeping the existing values', () => {
      expect(REASONS.SHARED_SESSION).toBe('shared-session');
      expect(CODES.NOT_FOUND).toBe('not-found');
      expect(REASONS.NOT_FOUND).toBe('not-found');
      expect(REASONS.NOT_OWNER).toBe('not-owner');
      expect(REASONS.MOVEMENT_LOCKED).toBe('movement-locked');
      expect(CODES.PERMISSION_DENIED).toBe('permission-denied');
      expect(CODES.FAILED_PRECONDITION).toBe('failed-precondition');
    });
  });

  describe.each(VARIANT_NAMES)('the delete cases of %s', variantName => {
    const { policy } = loadVariant(variantName);
    const deletes = buildReadCases(policy).filter(testCase => testCase.op === 'delete');

    it.each(deletes.map(testCase => [testCase.name, testCase]))('%s', (name, testCase) => {
      const { actor, existing, settings, expected } = testCase;
      const reader = readAccess(actor, policy, factsFor(actor));

      expect(decideDelete({ actor, reader, stored: existing, policy, settings })).toEqual(expected);
    });
  });

  describe('order of the checks', () => {
    it('refuses guest and kiosk before looking for the movement', () => {
      expect(decide(ACTORS.guest, null)).toEqual(SHARED_SESSION);
      expect(decide(ACTORS.kiosk, undefined)).toEqual(SHARED_SESSION);
      expect(decide(ACTORS.guest, null, { policy: shared })).toEqual(SHARED_SESSION);
      expect(decide(ACTORS.kiosk, storedMovement('departure', shared, {}), { policy: shared })).toEqual(SHARED_SESSION);
    });

    it('answers not-found for a locked movement the caller may not see', () => {
      const locked = consistentAt('departure', personal, BEFORE_LOCK, FOREIGN_OWNER);
      expect(decide(ACTORS.otherPilot, locked, { settings: LOCK })).toEqual(NOT_FOUND);
      expect(decide(ACTORS.userWithoutEmail, locked, { settings: LOCK })).toEqual(NOT_FOUND);
    });

    it('answers not-owner to a read-access login for another\'s locked movement', () => {
      const locked = consistentAt('departure', personal, BEFORE_LOCK, FOREIGN_OWNER);
      expect(decide(ACTORS.reader, locked, { settings: LOCK })).toEqual(NOT_OWNER);
    });

    it('refuses an anonymized movement as locked, unlocked or locked', () => {
      const anonymized = anonymizedMovement('departure', personal);
      expect(decide(ACTORS.admin, anonymized)).toEqual(LOCKED);
      expect(decide(ACTORS.admin, anonymized, { settings: LOCK })).toEqual(LOCKED);
      const anonymizedLocked = { ...anonymized, dateTime: BEFORE_LOCK, negativeTimestamp: -Date.parse(BEFORE_LOCK) };
      expect(decide(ACTORS.admin, anonymizedLocked, { settings: LOCK })).toEqual(LOCKED);
      expect(decide(ACTORS.pilot, anonymizedMovement('arrival', shared), { policy: shared })).toEqual(LOCKED);
    });

    it('reads the anonymized flag as an own property only', () => {
      const inherited = Object.assign(Object.create({ anonymized: true }), storedMovement('departure', personal, {
        createdBy: ACTORS.pilot.email,
      }));
      expect(decide(ACTORS.pilot, inherited)).toEqual(OK);
    });
  });

  describe('what is stored', () => {
    it.each([
      ['undefined', undefined],
      ['null', null],
      ['an array', [storedMovement('departure', personal, { createdBy: ACTORS.pilot.email })]],
      ['a string', 'movement'],
    ])('answers not-found for %s, also to an admin and on shared access', (label, stored) => {
      expect(decide(ACTORS.pilot, stored)).toEqual(NOT_FOUND);
      expect(decide(ACTORS.admin, stored)).toEqual(NOT_FOUND);
      expect(decide(ACTORS.otherPilot, stored, { policy: shared })).toEqual(NOT_FOUND);
    });

    it('tolerates settings null or undefined (as no lock)', () => {
      const own = backdated();
      const reader = readAccess(ACTORS.pilot, personal, factsFor(ACTORS.pilot));
      expect(decideDelete({ actor: ACTORS.pilot, reader, stored: own, policy: personal, settings: null })).toEqual(OK);
      expect(decideDelete({ actor: ACTORS.pilot, reader, stored: own, policy: personal, settings: undefined })).toEqual(OK);
      expect(decideDelete({ actor: ACTORS.pilot, reader, stored: own, policy: personal })).toEqual(OK);
    });

    it('lets a paid arrival be deleted', () => {
      const paid = storedMovement('arrival', personal, {
        createdBy: ACTORS.pilot.email, paymentMethod: { method: 'card', status: 'completed' },
      });
      expect(decide(ACTORS.pilot, paid)).toEqual(OK);
    });

    it('does not change the stored movement', () => {
      const own = storedMovement('departure', personal, { createdBy: ACTORS.pilot.email });
      const before = JSON.parse(JSON.stringify(own));
      decide(ACTORS.pilot, own);
      expect(own).toEqual(before);
    });
  });

  describe('the lock by dateTime', () => {
    it('refuses a backdated movement with a recent negativeTimestamp on the numeric lock', () => {
      expect(decide(ACTORS.pilot, backdated(), { settings: { lockDate: LOCK_DATE } })).toEqual(LOCKED);
      // A numeric policy ignores lockDateIso.
      expect(decide(ACTORS.pilot, backdated(), { settings: LOCK })).toEqual(LOCKED);
      expect(decide(ACTORS.admin, backdated(FOREIGN_OWNER), { settings: { lockDate: LOCK_DATE } })).toEqual(LOCKED);
      expect(decide(ACTORS.otherPilot, backdated(), { policy: shared, settings: { lockDate: LOCK_DATE } }))
        .toEqual(LOCKED);
    });

    it('refuses it on lockOnDateTime while lockDateIso is absent (numeric fallback)', () => {
      expect(decide(ACTORS.pilot, backdated(), { policy: isoLock, settings: { lockDate: LOCK_DATE } })).toEqual(LOCKED);
      expect(decide(ACTORS.pilot, backdated(), { policy: isoLock, settings: { lockDate: LOCK_DATE, lockDateIso: null } }))
        .toEqual(LOCKED);
    });

    it('leaves it to the ISO lock on lockOnDateTime with lockDateIso', () => {
      // lockDateIso after dateTime: locked by the ISO test (step 3).
      expect(decide(ACTORS.pilot, backdated(), { policy: isoLock, settings: LOCK })).toEqual(LOCKED);
      // lockDateIso before dateTime: outside the ISO lock, step 3b not applied.
      expect(decide(ACTORS.pilot, backdated(), {
        policy: isoLock, settings: { lockDate: LOCK_DATE, lockDateIso: '2026-05-01T00:00:00.000Z' },
      })).toEqual(OK);
    });

    it('decides a consistent movement as the numeric test', () => {
      const threshold = LOCK_DATE + ONE_DAY_MS;
      const oneMinuteAfter = consistentAt('departure', personal, new Date(threshold + 60 * 1000).toISOString(), ACTORS.pilot.email);
      const atThreshold = consistentAt('departure', personal, new Date(threshold).toISOString(), ACTORS.pilot.email);
      expect(decide(ACTORS.pilot, oneMinuteAfter, { settings: { lockDate: LOCK_DATE } })).toEqual(OK);
      expect(decide(ACTORS.pilot, atThreshold, { settings: { lockDate: LOCK_DATE } })).toEqual(LOCKED);
    });

    it.each([
      ['missing', undefined],
      ['not a string', 1781604000000],
      ['unparsable', 'yesterday'],
    ])('leaves a dateTime %s to the numeric test of negativeTimestamp', (label, dateTime) => {
      expect(decide(ACTORS.pilot, backdated(ACTORS.pilot.email, { dateTime }), { settings: { lockDate: LOCK_DATE } }))
        .toEqual(OK);
      expect(decide(ACTORS.pilot, backdated(ACTORS.pilot.email, { dateTime, negativeTimestamp: -Date.parse(BEFORE_LOCK) }),
        { settings: { lockDate: LOCK_DATE } })).toEqual(LOCKED);
    });

    it('does not lock without a lock date', () => {
      expect(decide(ACTORS.pilot, backdated(), { settings: {} })).toEqual(OK);
      expect(decide(ACTORS.pilot, backdated(), { settings: { lockDate: null } })).toEqual(OK);
      expect(decide(ACTORS.pilot, backdated(), { settings: { lockDateIso: LOCK_DATE_ISO } })).toEqual(OK);
    });

    it('keeps the order for backdated movements of others', () => {
      expect(decide(ACTORS.otherPilot, backdated(), { settings: { lockDate: LOCK_DATE } })).toEqual(NOT_FOUND);
      expect(decide(ACTORS.reader, backdated(), { settings: { lockDate: LOCK_DATE } })).toEqual(NOT_OWNER);
    });
  });

  describe('isSharedSession', () => {
    it('recognises guest and kiosk by flag and by uid', () => {
      expect(isSharedSession({ uid: 'some-uid', isGuest: true })).toBe(true);
      expect(isSharedSession({ uid: 'some-uid', isKiosk: true })).toBe(true);
      expect(isSharedSession({ uid: 'guest' })).toBe(true);
      expect(isSharedSession({ uid: 'kiosk' })).toBe(true);
      expect(isSharedSession(ACTORS.guest)).toBe(true);
      expect(isSharedSession(ACTORS.kiosk)).toBe(true);
    });

    it('takes nobody else for a shared session', () => {
      expect(isSharedSession(ACTORS.pilot)).toBe(false);
      expect(isSharedSession(ACTORS.admin)).toBe(false);
      expect(isSharedSession(ACTORS.userWithoutEmail)).toBe(false);
      expect(isSharedSession({ uid: 'Guest', isGuest: 'true', isKiosk: 1 })).toBe(false);
      expect(isSharedSession({ uid: 'login:guest' })).toBe(false);
    });
  });

  describe('isLockedByDateTime', () => {
    const numeric = { lockOnDateTime: false };
    const iso = { lockOnDateTime: true };
    const at = dateTime => ({ dateTime, negativeTimestamp: -Date.parse(DATE_TIME) });
    const threshold = new Date(LOCK_DATE + ONE_DAY_MS).toISOString();
    const justAfter = new Date(LOCK_DATE + ONE_DAY_MS + 1).toISOString();

    it('locks a dateTime at or before lockDate plus one day', () => {
      expect(isLockedByDateTime(at(BEFORE_LOCK), numeric, { lockDate: LOCK_DATE })).toBe(true);
      expect(isLockedByDateTime(at(threshold), numeric, { lockDate: LOCK_DATE })).toBe(true);
      expect(isLockedByDateTime(at(justAfter), numeric, { lockDate: LOCK_DATE })).toBe(false);
      expect(isLockedByDateTime(at(DATE_TIME), numeric, { lockDate: LOCK_DATE })).toBe(false);
    });

    it('applies on a numeric policy also with lockDateIso', () => {
      expect(isLockedByDateTime(at(BEFORE_LOCK), numeric, { lockDate: LOCK_DATE, lockDateIso: '2026-05-01T00:00:00.000Z' }))
        .toBe(true);
    });

    it('applies on lockOnDateTime only while lockDateIso is absent', () => {
      expect(isLockedByDateTime(at(BEFORE_LOCK), iso, { lockDate: LOCK_DATE })).toBe(true);
      expect(isLockedByDateTime(at(BEFORE_LOCK), iso, { lockDate: LOCK_DATE, lockDateIso: null })).toBe(true);
      expect(isLockedByDateTime(at(BEFORE_LOCK), iso, { lockDate: LOCK_DATE, lockDateIso: LOCK_DATE_ISO })).toBe(false);
      expect(isLockedByDateTime(at(BEFORE_LOCK), iso, { lockDate: LOCK_DATE, lockDateIso: '2026-05-01T00:00:00.000Z' }))
        .toBe(false);
    });

    it('does not lock without a numeric lockDate', () => {
      expect(isLockedByDateTime(at(BEFORE_LOCK), numeric, {})).toBe(false);
      expect(isLockedByDateTime(at(BEFORE_LOCK), numeric, { lockDate: null })).toBe(false);
      expect(isLockedByDateTime(at(BEFORE_LOCK), numeric, { lockDate: String(LOCK_DATE) })).toBe(false);
    });

    it('does not lock a dateTime that is missing, not a string or unparsable', () => {
      expect(isLockedByDateTime({ negativeTimestamp: -1 }, numeric, { lockDate: LOCK_DATE })).toBe(false);
      expect(isLockedByDateTime(at(Date.parse(BEFORE_LOCK)), numeric, { lockDate: LOCK_DATE })).toBe(false);
      expect(isLockedByDateTime(at('not a date'), numeric, { lockDate: LOCK_DATE })).toBe(false);
      expect(isLockedByDateTime(at(null), numeric, { lockDate: LOCK_DATE })).toBe(false);
    });

    it('reads dateTime as an own property only', () => {
      const inherited = Object.create({ dateTime: BEFORE_LOCK });
      inherited.negativeTimestamp = -Date.parse(DATE_TIME);
      expect(isLockedByDateTime(inherited, numeric, { lockDate: LOCK_DATE })).toBe(false);
    });
  });
});
