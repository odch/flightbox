'use strict';

const { checkWriteAccess, ONE_DAY_MS } = require('./checkWriteAccess');
const { mayReadInFull } = require('./fullView');
const { ownValue } = require('./normalize');
const { REASONS, CODES } = require('./reasons');

// Whether a movement may be deleted (DELETE /app/movements/<type>/<key>):
// the delete branch of the `.write` rule (checkWriteAccess), plus what the
// app enforces beyond it (no delete for guest and kiosk, none of an
// anonymized or backdated locked movement), with 404 for a movement the
// caller may not see.

const ALLOWED = Object.freeze({ ok: true });

const deny = (code, reason) => Object.freeze({ ok: false, code, reason });

const NOT_FOUND = deny(CODES.NOT_FOUND, REASONS.NOT_FOUND);
const SHARED_SESSION = deny(CODES.PERMISSION_DENIED, REASONS.SHARED_SESSION);
const LOCKED = deny(CODES.FAILED_PRECONDITION, REASONS.MOVEMENT_LOCKED);

// The shared guest and kiosk sessions (appAuth sets the flags; the uids are
// those of the auth function).
const isSharedSession = actor =>
  actor.isGuest === true || actor.isKiosk === true || actor.uid === 'guest' || actor.uid === 'kiosk';

// The numeric lock of the rules (and checkWriteAccess) tests the stored
// negativeTimestamp, which the client sets: a backdated dateTime with a
// recent negativeTimestamp passes it. The app locks by the movement's date
// (src/util/movements.ts isLocked) and offers no delete for it, so the
// delete also tests dateTime wherever the numeric test applies. The ISO
// lock (lockOnDateTime with lockDateIso) tests dateTime already. Pure:
// Date.parse reads no clock.
function isLockedByDateTime(stored, policy, settings) {
  const { lockDate, lockDateIso } = settings;
  if (typeof lockDate !== 'number') {
    return false;
  }
  if (policy.lockOnDateTime && lockDateIso !== undefined && lockDateIso !== null) {
    return false;
  }
  const dateTime = ownValue(stored, 'dateTime');
  const instant = typeof dateTime === 'string' ? Date.parse(dateTime) : NaN;
  return Number.isFinite(instant) && instant <= lockDate + ONE_DAY_MS;
}

/**
 * Pure and total. Whether `actor` may delete `stored` (the stored movement,
 * or null/undefined for none). reader: readAccess(actor, policy, facts).
 * settings: {lockDate, lockDateIso}. Returns {ok: true} or {ok: false, code,
 * reason}, checked in this order:
 *  1. guest/kiosk: permission-denied/shared-session (no UI offers them a delete);
 *  2. nothing stored, or not visible to the caller (mayReadInFull):
 *     not-found/not-found, so a key tells nothing about others' movements;
 *  3. checkWriteAccess with next = null: permission-denied/not-owner
 *     (personal access: neither owner nor admin), failed-precondition/
 *     movement-locked (in the locked period, also for admins);
 *  3b. isLockedByDateTime: failed-precondition/movement-locked (a stored
 *     dateTime in the locked period, whatever negativeTimestamp says);
 *  4. anonymized: failed-precondition/movement-locked (the app shows it locked).
 */
function decideDelete({ actor, reader, stored, policy, settings }) {
  const lockSettings = settings || {};
  if (isSharedSession(actor)) {
    return SHARED_SESSION;
  }
  if (!mayReadInFull(actor, reader, stored)) {
    return NOT_FOUND;
  }
  const access = checkWriteAccess({ actor, existing: stored, next: null, policy, settings: lockSettings });
  if (!access.ok) {
    return deny(access.code, access.reason);
  }
  if (isLockedByDateTime(stored, policy, lockSettings)) {
    return LOCKED;
  }
  if (ownValue(stored, 'anonymized') === true) {
    return LOCKED;
  }
  return ALLOWED;
}

module.exports = { decideDelete, isSharedSession, isLockedByDateTime };
