'use strict';

const {
  checkWriteAccess, isOwnerOrAdmin, mayActAsWriter, ONE_DAY_MS,
} = require('./checkWriteAccess');
const { REASONS, CODES } = require('./reasons');

const PERSONAL = { personalAccess: true, lockOnDateTime: false };
const SHARED = { personalAccess: false, lockOnDateTime: false };
const ISO_LOCK = { personalAccess: true, lockOnDateTime: true };

// A pilot signed in with an e-mail code: the address is proven.
const PILOT = { uid: 'pilot-uid', email: 'pilot@example.com', emailVerified: true, isAdmin: false };
// Another account carrying the pilot's address without having proven it
// (e.g. registered with a password through the public API key).
const UNVERIFIED_PILOT = { uid: 'copy-uid', email: 'pilot@example.com', emailVerified: false, isAdmin: false };
// The pilot's address without the flag at all: not proven either.
const UNFLAGGED_PILOT = { uid: 'copy2-uid', email: 'pilot@example.com', isAdmin: false };
const GUEST = { uid: 'guest', email: null, isAdmin: false };
// The shared guest session after its account was given the pilot's address.
const GUEST_WITH_EMAIL = { uid: 'guest', email: 'pilot@example.com', emailVerified: false, isAdmin: false };
const ADMIN = { uid: 'admin-uid', email: null, isAdmin: true };
// A verified flag next to an empty address, or next to a value that is no
// string: no address at all (the rules see no e-mail, authOverrideFor).
const VERIFIED_EMPTY = { uid: 'empty-uid', email: '', emailVerified: true, isAdmin: false };
const VERIFIED_NUMBER = { uid: 'number-uid', email: 5, emailVerified: true, isAdmin: false };

const DATE_TIME = '2026-06-16T10:00:00.000Z';

const movement = (overrides = {}) => ({
  dateTime: DATE_TIME,
  negativeTimestamp: -Date.parse(DATE_TIME),
  ...overrides,
});

const owned = (createdBy = PILOT.email, overrides) => movement({ createdBy, ...overrides });

const OK = { ok: true };
const NOT_OWNER = { ok: false, code: CODES.PERMISSION_DENIED, reason: REASONS.NOT_OWNER };
const UNAUTHENTICATED = { ok: false, code: CODES.PERMISSION_DENIED, reason: REASONS.UNAUTHENTICATED };
const LOCKED = { ok: false, code: CODES.FAILED_PRECONDITION, reason: REASONS.MOVEMENT_LOCKED };

describe('movement domain', () => {
  describe('checkWriteAccess', () => {
    it.each([
      ['null', null],
      ['undefined', undefined],
      ['without uid', { email: 'pilot@example.com' }],
      ['with an empty uid', { uid: '' }],
      ['with a numeric uid', { uid: 1 }],
    ])('denies an actor that is %s', (label, actor) => {
      expect(checkWriteAccess({ actor, existing: null, next: owned(), policy: SHARED })).toEqual(UNAUTHENTICATED);
    });

    it('reports deleting a movement that does not exist', () => {
      expect(checkWriteAccess({ actor: ADMIN, existing: null, next: null, policy: SHARED }))
        .toEqual({ ok: false, code: CODES.FAILED_PRECONDITION, reason: REASONS.NOT_FOUND });
    });

    describe('ownership (personal access)', () => {
      it.each([
        ['pilot creates own', PILOT, null, owned(), OK],
        ['pilot creates for another owner', PILOT, null, owned('other@example.com'), NOT_OWNER],
        ['pilot creates ownerless', PILOT, null, movement(), NOT_OWNER],
        ['guest creates ownerless', GUEST, null, movement(), OK],
        ['guest creates owned', GUEST, null, owned(), NOT_OWNER],
        ['pilot updates own', PILOT, owned(), owned(), OK],
        ['pilot hands own movement to another owner', PILOT, owned(), owned('other@example.com'), NOT_OWNER],
        ['pilot claims another movement', PILOT, owned('other@example.com'), owned(), NOT_OWNER],
        ['pilot claims an ownerless movement', PILOT, movement(), owned(), NOT_OWNER],
        ['guest updates ownerless', GUEST, movement(), movement(), OK],
        ['guest claims an ownerless movement', GUEST, movement(), owned(), NOT_OWNER],
        ['guest updates owned', GUEST, owned(), owned(), NOT_OWNER],
        ['pilot deletes own', PILOT, owned(), null, OK],
        ['pilot deletes another', PILOT, owned('other@example.com'), null, NOT_OWNER],
        ['guest deletes ownerless', GUEST, movement(), null, NOT_OWNER],
        ['admin does anything', ADMIN, owned('other@example.com'), owned('x@example.com'), OK],
        ['unverified address creates as the pilot', UNVERIFIED_PILOT, null, owned(), NOT_OWNER],
        ['unverified address updates the pilot movement', UNVERIFIED_PILOT, owned(), owned(), NOT_OWNER],
        ['unverified address deletes the pilot movement', UNVERIFIED_PILOT, owned(), null, NOT_OWNER],
        ['address without the verified flag creates as the pilot', UNFLAGGED_PILOT, null, owned(), NOT_OWNER],
        ['address without the verified flag deletes the pilot movement', UNFLAGGED_PILOT, owned(), null, NOT_OWNER],
        ['guest with the pilot address creates as the pilot', GUEST_WITH_EMAIL, null, owned(), NOT_OWNER],
        ['guest with the pilot address updates the pilot movement', GUEST_WITH_EMAIL, owned(), owned(), NOT_OWNER],
        ['guest with the pilot address deletes the pilot movement', GUEST_WITH_EMAIL, owned(), null, NOT_OWNER],
        ['guest with an address still creates ownerless', GUEST_WITH_EMAIL, null, movement(), OK],
        ['verified empty address creates owned by an empty address', VERIFIED_EMPTY, null, owned(''), NOT_OWNER],
        ['verified empty address creates ownerless', VERIFIED_EMPTY, null, movement(), NOT_OWNER],
        ['verified empty address updates a movement owned by an empty address', VERIFIED_EMPTY, owned(''), owned(''),
          NOT_OWNER],
        ['verified empty address deletes a movement owned by an empty address', VERIFIED_EMPTY, owned(''), null,
          NOT_OWNER],
        ['verified non-string address updates a movement owned by it', VERIFIED_NUMBER, owned(5), owned(5), NOT_OWNER],
        ['verified non-string address deletes a movement owned by it', VERIFIED_NUMBER, owned(5), null, NOT_OWNER],
      ])('%s', (label, actor, existing, next, expected) => {
        expect(checkWriteAccess({ actor, existing, next, policy: PERSONAL })).toEqual(expected);
      });

      it('requires isAdmin to be exactly true', () => {
        const actor = { ...ADMIN, isAdmin: 'true' };
        expect(checkWriteAccess({ actor, existing: owned(), next: null, policy: PERSONAL })).toEqual(NOT_OWNER);
      });

      it('never matches an ownerless movement for an actor without e-mail', () => {
        const actor = { uid: 'phone-uid' };
        expect(checkWriteAccess({ actor, existing: movement(), next: movement(), policy: PERSONAL })).toEqual(NOT_OWNER);
        expect(checkWriteAccess({ actor, existing: movement({ createdBy: null }), next: null, policy: PERSONAL }))
          .toEqual(NOT_OWNER);
      });

      it('reads createdBy as an own property only, like a stored child', () => {
        const inherited = Object.setPrototypeOf(movement(), { createdBy: PILOT.email });
        expect(checkWriteAccess({ actor: PILOT, existing: inherited, next: owned(), policy: PERSONAL }))
          .toEqual(NOT_OWNER);
        expect(checkWriteAccess({ actor: GUEST, existing: movement(), next: inherited, policy: PERSONAL })).toEqual(OK);
      });

      it('lets any authenticated actor write on shared-access projects', () => {
        const actor = { uid: 'phone-uid' };
        expect(checkWriteAccess({ actor, existing: owned(), next: owned('x@example.com'), policy: SHARED })).toEqual(OK);
        expect(checkWriteAccess({ actor, existing: owned(), next: null, policy: SHARED })).toEqual(OK);
      });

      it('lets an unverified address write on shared-access projects', () => {
        expect(checkWriteAccess({ actor: UNVERIFIED_PILOT, existing: null, next: owned(), policy: SHARED })).toEqual(OK);
        expect(checkWriteAccess({ actor: UNVERIFIED_PILOT, existing: owned(), next: null, policy: SHARED })).toEqual(OK);
      });
    });

    describe('lock', () => {
      const lockDate = Date.parse('2026-06-10T00:00:00.000Z');
      const threshold = lockDate + ONE_DAY_MS;
      const at = timestamp => owned(PILOT.email, {
        dateTime: new Date(timestamp).toISOString(),
        negativeTimestamp: -timestamp,
      });
      const check = (existing, next, settings, policy = PERSONAL) =>
        checkWriteAccess({ actor: PILOT, existing, next, policy, settings });

      it('does not lock without a lock date', () => {
        expect(check(null, at(0 + 1000), {})).toEqual(OK);
        expect(check(null, at(1000), undefined)).toEqual(OK);
        expect(check(null, at(1000), null)).toEqual(OK);
        expect(check(null, at(1000), { lockDate: null, lockDateIso: '2030-01-01T00:00:00.000Z' })).toEqual(OK);
      });

      it('locks up to and including the end of the grace day', () => {
        expect(check(null, at(threshold), { lockDate })).toEqual(LOCKED);
        expect(check(null, at(threshold + 1), { lockDate })).toEqual(OK);
      });

      it('checks the stored and the next state of an update', () => {
        expect(check(at(threshold - 1), at(threshold + 1), { lockDate })).toEqual(LOCKED);
        expect(check(at(threshold + 1), at(threshold - 1), { lockDate })).toEqual(LOCKED);
        expect(check(at(threshold + 1), at(threshold + 2), { lockDate })).toEqual(OK);
      });

      it('checks the stored state of a delete', () => {
        expect(check(at(threshold), null, { lockDate })).toEqual(LOCKED);
        expect(check(at(threshold + 1), null, { lockDate })).toEqual(OK);
      });

      it('fails closed on a lock date or timestamp that is not a number', () => {
        expect(check(null, at(threshold + 1), { lockDate: String(lockDate) })).toEqual(LOCKED);
        expect(check(null, movement({ createdBy: PILOT.email, negativeTimestamp: undefined }), { lockDate }))
          .toEqual(LOCKED);
      });

      it('reads negativeTimestamp and dateTime as own properties only', () => {
        const inherited = Object.setPrototypeOf({ createdBy: PILOT.email }, at(threshold + 1));
        expect(check(null, inherited, { lockDate })).toEqual(LOCKED);
        expect(check(null, inherited, { lockDate, lockDateIso: new Date(threshold).toISOString() }, ISO_LOCK))
          .toEqual(LOCKED);
      });

      it('applies to admins too', () => {
        expect(checkWriteAccess({ actor: ADMIN, existing: null, next: at(threshold), policy: PERSONAL, settings: { lockDate } }))
          .toEqual(LOCKED);
      });

      it('checks ownership before the lock', () => {
        const other = { uid: 'other-uid', email: 'other@example.com' };
        expect(checkWriteAccess({ actor: other, existing: at(threshold), next: null, policy: PERSONAL, settings: { lockDate } }))
          .toEqual(NOT_OWNER);
        expect(checkWriteAccess({ actor: other, existing: at(threshold), next: null, policy: SHARED, settings: { lockDate } }))
          .toEqual(LOCKED);
      });

      describe('lockOnDateTime', () => {
        const lockDateIso = new Date(threshold).toISOString();

        it('compares dateTime with lockDateIso, not the numeric timestamp', () => {
          const backdated = owned(PILOT.email, { dateTime: '2026-06-01T00:00:00.000Z', negativeTimestamp: -(threshold + 1) });
          expect(check(null, backdated, { lockDate, lockDateIso }, ISO_LOCK)).toEqual(LOCKED);
          expect(check(null, backdated, { lockDate, lockDateIso }, PERSONAL)).toEqual(OK);
          expect(check(null, at(threshold + 1), { lockDate, lockDateIso }, ISO_LOCK)).toEqual(OK);
          expect(check(null, at(threshold), { lockDate, lockDateIso }, ISO_LOCK)).toEqual(LOCKED);
        });

        it('falls back to the numeric test while lockDateIso is absent', () => {
          expect(check(null, at(threshold), { lockDate }, ISO_LOCK)).toEqual(LOCKED);
          expect(check(null, at(threshold + 1), { lockDate }, ISO_LOCK)).toEqual(OK);
        });

        it('fails closed on a lockDateIso or dateTime that is not a string', () => {
          expect(check(null, at(threshold + 1), { lockDate, lockDateIso: threshold }, ISO_LOCK)).toEqual(LOCKED);
          expect(check(null, owned(PILOT.email, { dateTime: undefined }), { lockDate, lockDateIso }, ISO_LOCK))
            .toEqual(LOCKED);
        });
      });
    });

    it('returns frozen results', () => {
      expect(Object.isFrozen(checkWriteAccess({ actor: PILOT, existing: null, next: owned(), policy: PERSONAL }))).toBe(true);
      expect(Object.isFrozen(checkWriteAccess({ actor: null, policy: PERSONAL }))).toBe(true);
    });
  });

  // Who may use a stored movement as its owner (the customs prepopulated
  // form, functions/api/customs/prepopulatedFormRoute.js).
  describe('isOwnerOrAdmin', () => {
    const ADMIN_WITH_EMAIL = { uid: 'admin-uid', email: 'admin@example.com', isAdmin: true };
    const OTHER = { uid: 'other-uid', email: 'other@example.com', emailVerified: true, isAdmin: false };
    const NO_EMAIL = { uid: 'phone-uid', email: null, isAdmin: false };

    describe('personal access', () => {
      it.each([
        ['owner, exact e-mail', PILOT, owned(), true],
        ['owner, e-mail in other letter case', { ...PILOT, email: 'Pilot@example.com' }, owned(), false],
        ['another pilot', OTHER, owned(), false],
        ['admin, another pilot\'s movement', ADMIN_WITH_EMAIL, owned(), true],
        ['admin without e-mail, ownerless movement', ADMIN, movement(), true],
        ['pilot, ownerless movement', PILOT, movement(), false],
        ['guest, ownerless movement', GUEST, movement(), false],
        ['guest, own-looking movement with createdBy null', GUEST, movement({ createdBy: null }), false],
        ['user without e-mail, ownerless movement', NO_EMAIL, movement(), false],
        ['user without e-mail property, ownerless movement', { uid: 'x-uid', isAdmin: false }, movement(), false],
        ['isAdmin not exactly true', { ...OTHER, isAdmin: 'true' }, owned(), false],
        ['owner\'s address unverified', UNVERIFIED_PILOT, owned(), false],
        ['owner\'s address without the verified flag', UNFLAGGED_PILOT, owned(), false],
        ['guest with the owner\'s address', GUEST_WITH_EMAIL, owned(), false],
        ['verified empty address, movement owned by an empty address', VERIFIED_EMPTY, owned(''), false],
        ['verified non-string address, movement owned by it', VERIFIED_NUMBER, owned(5), false],
      ])('%s', (label, actor, stored, expected) => {
        expect(isOwnerOrAdmin({ actor, movement: stored, policy: PERSONAL })).toBe(expected);
      });

      it('reads createdBy as an own property only', () => {
        const inherited = Object.assign(Object.create({ createdBy: PILOT.email }), movement());
        expect(isOwnerOrAdmin({ actor: PILOT, movement: inherited, policy: PERSONAL })).toBe(false);
      });
    });

    describe('shared access', () => {
      it.each([
        ['owner', PILOT, owned()],
        ['another pilot', OTHER, owned()],
        ['guest', GUEST, owned()],
        ['user without e-mail', NO_EMAIL, movement()],
        ['admin', ADMIN, movement()],
        ['an unverified address', UNVERIFIED_PILOT, owned('other@example.com')],
      ])('lets %s use any movement', (label, actor, stored) => {
        expect(isOwnerOrAdmin({ actor, movement: stored, policy: SHARED })).toBe(true);
      });
    });

    it.each([
      ['null', null],
      ['undefined', undefined],
      ['an array', [owned()]],
      ['a string', 'movement'],
    ])('refuses %s as movement, also to an admin and on shared access', (label, stored) => {
      expect(isOwnerOrAdmin({ actor: PILOT, movement: stored, policy: PERSONAL })).toBe(false);
      expect(isOwnerOrAdmin({ actor: ADMIN, movement: stored, policy: PERSONAL })).toBe(false);
      expect(isOwnerOrAdmin({ actor: PILOT, movement: stored, policy: SHARED })).toBe(false);
    });
  });

  // Who may act on a stored movement as the movement write rule lets them
  // write it (paying its landing fee): the ownership of checkWriteAccess
  // with the movement unchanged.
  describe('mayActAsWriter', () => {
    const KIOSK = { uid: 'kiosk', email: null, isAdmin: false };
    const OTHER = { uid: 'other-uid', email: 'other@example.com', emailVerified: true, isAdmin: false };
    const ACTORS = {
      admin: ADMIN, pilot: PILOT, other: OTHER, unverified: UNVERIFIED_PILOT, unflagged: UNFLAGGED_PILOT,
      guest: GUEST, guestWithEmail: GUEST_WITH_EMAIL, kiosk: KIOSK, verifiedEmpty: VERIFIED_EMPTY,
    };
    const MOVEMENTS = {
      own: owned(),
      foreign: owned('other@example.com'),
      ownerless: movement(),
      otherCase: owned('Pilot@Example.com'),
      emptyOwner: owned(''),
    };
    const table = Object.entries(ACTORS).flatMap(([actorName, actor]) =>
      Object.entries(MOVEMENTS).flatMap(([movementName, stored]) =>
        [['personal', PERSONAL], ['shared', SHARED]].map(([policyName, policy]) =>
          [`${actorName}, ${movementName}, ${policyName}`, actor, stored, policy])));

    it.each(table)('%s: as the write rule with the movement unchanged', (label, actor, stored, policy) => {
      const access = checkWriteAccess({ actor, existing: stored, next: stored, policy });
      expect(mayActAsWriter({ actor, movement: stored, policy })).toBe(access.ok);
    });

    it.each([
      ['admin, another pilot\'s movement', ADMIN, owned('other@example.com'), true],
      ['owner, exact e-mail', PILOT, owned(), true],
      ['owner, e-mail in other letter case', PILOT, owned('Pilot@Example.com'), false],
      ['another pilot', { uid: 'other-uid', email: 'other@example.com', emailVerified: true, isAdmin: false }, owned(), false],
      ['owner\'s address unverified', UNVERIFIED_PILOT, owned(), false],
      ['pilot, ownerless movement', PILOT, movement(), false],
      ['guest, ownerless movement', GUEST, movement(), true],
      ['kiosk, ownerless movement', { uid: 'kiosk', email: null, isAdmin: false }, movement(), true],
      ['guest, owned movement', GUEST, owned(), false],
      ['guest with the owner\'s address, owned movement', GUEST_WITH_EMAIL, owned(), false],
      ['guest with the owner\'s address, ownerless movement', GUEST_WITH_EMAIL, movement(), true],
      ['verified empty address, movement owned by an empty address', VERIFIED_EMPTY, owned(''), false],
    ])('personal access: %s', (label, actor, stored, expected) => {
      expect(mayActAsWriter({ actor, movement: stored, policy: PERSONAL })).toBe(expected);
    });

    it('lets everyone act on any movement where access is shared', () => {
      [PILOT, GUEST, UNVERIFIED_PILOT, { uid: 'kiosk', email: null, isAdmin: false }].forEach(actor => {
        expect(mayActAsWriter({ actor, movement: owned('other@example.com'), policy: SHARED })).toBe(true);
      });
    });

    it('differs from isOwnerOrAdmin only for guest and kiosk on ownerless movements', () => {
      [GUEST, { uid: 'kiosk', email: null, isAdmin: false }].forEach(actor => {
        expect(mayActAsWriter({ actor, movement: movement(), policy: PERSONAL })).toBe(true);
        expect(isOwnerOrAdmin({ actor, movement: movement(), policy: PERSONAL })).toBe(false);
        expect(mayActAsWriter({ actor, movement: owned(), policy: PERSONAL })).toBe(false);
        expect(isOwnerOrAdmin({ actor, movement: owned(), policy: PERSONAL })).toBe(false);
      });
      expect(mayActAsWriter({ actor: PILOT, movement: owned(), policy: PERSONAL })).toBe(true);
      expect(isOwnerOrAdmin({ actor: PILOT, movement: owned(), policy: PERSONAL })).toBe(true);
    });

    it('reads createdBy as an own property only', () => {
      const inherited = Object.assign(Object.create({ createdBy: PILOT.email }), movement());
      expect(mayActAsWriter({ actor: PILOT, movement: inherited, policy: PERSONAL })).toBe(false);
    });

    it.each([
      ['null', null],
      ['undefined', undefined],
      ['an array', [owned()]],
      ['a string', 'movement'],
    ])('refuses %s as movement, also to an admin and on shared access', (label, stored) => {
      expect(mayActAsWriter({ actor: PILOT, movement: stored, policy: PERSONAL })).toBe(false);
      expect(mayActAsWriter({ actor: ADMIN, movement: stored, policy: PERSONAL })).toBe(false);
      expect(mayActAsWriter({ actor: GUEST, movement: stored, policy: SHARED })).toBe(false);
    });
  });
});
