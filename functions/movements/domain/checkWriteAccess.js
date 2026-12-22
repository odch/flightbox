'use strict';

const { REASONS, CODES } = require('./reasons');
const { ownValue, isPlainObject } = require('./normalize');

// Who may write which movement: an authenticated caller, outside the lock,
// and where logins are personal the owner (or an admin; guest and kiosk
// ownerless movements only). It began as a copy of the `.write` rule of
// `departures/$id` and `arrivals/$id`, which the clients wrote under until
// PR I3c; since then the API is the only writer and this is the gate.
//
// actor:    {uid, email, emailVerified, isAdmin} of the authenticated
//           caller, or null. isAdmin is `/admins/<uid> === true`, resolved
//           by the caller; emailVerified is the token's email_verified.
// existing: the stored movement, or null for a create.
// next:     the movement as it will be stored (prepareWrite), or null for a
//           delete.
// settings: {lockDate, lockDateIso} from /settings (absent = undefined/null).

const ONE_DAY_MS = 1000 * 60 * 60 * 24;

const GUEST_UIDS = Object.freeze(['guest', 'kiosk']);

const ALLOWED = Object.freeze({ ok: true });

const deny = (code, reason) => Object.freeze({ ok: false, code, reason });

const exists = value => value !== undefined && value !== null;

// Movement fields are read as own properties only, like the stored children
// of a movement.
const hasOwner = movement => exists(ownValue(movement, 'createdBy'));

// `auth.token.email` is null for tokens without an e-mail (guest, kiosk).
const isOwnedBy = (movement, email) => hasOwner(movement) && ownValue(movement, 'createdBy') === email;

// The address that owns movements where logins are personal: only a proven
// one (the token's email_verified). Any account can
// carry an address it never proved, e.g. one registered with a password
// through the public API key, or the shared guest account after its session
// set one; such an address owns nothing. Only a non-empty string is an
// address (as prepareWrite takes it: no e-mail otherwise), so a verified
// flag next to '' owns nothing
// either, not even a movement stored with an empty createdBy.
const isAddress = email => typeof email === 'string' && email !== '';

const ownerEmailOf = actor =>
  (actor.emailVerified === true && isAddress(actor.email) ? actor.email : null);

function isOwnershipAllowed({ actor, existing, next }) {
  if (actor.isAdmin === true) {
    return true;
  }
  const email = ownerEmailOf(actor);
  const isGuestOrKiosk = GUEST_UIDS.includes(actor.uid);
  if (!existing) {
    // Pilots create movements they own; guest/kiosk only ownerless ones.
    return isOwnedBy(next, email) || (isGuestOrKiosk && !hasOwner(next));
  }
  if (!next) {
    // Guest/kiosk never delete, not even ownerless movements.
    return isOwnedBy(existing, email);
  }
  return (isOwnedBy(existing, email) && isOwnedBy(next, email))
    || (isGuestOrKiosk && !hasOwner(existing) && !hasOwner(next));
}

// `negativeTimestamp * -1 > lockDate + one day`; any non-number operand fails
// the test (as an evaluation error denied the write in the former rule).
function isOutsideNumericLock(movement, settings) {
  const negativeTimestamp = ownValue(movement, 'negativeTimestamp');
  const { lockDate } = settings;
  return typeof negativeTimestamp === 'number'
    && typeof lockDate === 'number'
    && negativeTimestamp * -1 > lockDate + ONE_DAY_MS;
}

// lockOnDateTime: compare the ISO dateTime with the server-derived
// settings/lockDateIso, falling back to the numeric test while it is absent.
function isOutsideDateTimeLock(movement, settings) {
  const { lockDateIso } = settings;
  if (!exists(lockDateIso)) {
    return isOutsideNumericLock(movement, settings);
  }
  const dateTime = ownValue(movement, 'dateTime');
  return typeof dateTime === 'string'
    && typeof lockDateIso === 'string'
    && dateTime > lockDateIso;
}

function isLockAllowed({ existing, next, policy, settings }) {
  if (!exists(settings.lockDate)) {
    return true;
  }
  const isOutside = policy.lockOnDateTime ? isOutsideDateTimeLock : isOutsideNumericLock;
  return (!existing || isOutside(existing, settings)) && (!next || isOutside(next, settings));
}

const isAuthenticated = actor =>
  actor !== null && typeof actor === 'object' && typeof actor.uid === 'string' && actor.uid !== '';

/**
 * Pure. Returns {ok: true}, or {ok: false, code, reason} with code
 * 'permission-denied' (not signed in, not the owner) or 'failed-precondition'
 * (movement locked, nothing to write). Ownership is checked before the lock
 * so a caller learns nothing about movements it may not touch.
 */
function checkWriteAccess({ actor, existing = null, next = null, policy, settings = {} }) {
  if (!isAuthenticated(actor)) {
    return deny(CODES.PERMISSION_DENIED, REASONS.UNAUTHENTICATED);
  }
  if (!existing && !next) {
    // Deleting a movement that does not exist: reported so the caller can
    // answer 404.
    return deny(CODES.FAILED_PRECONDITION, REASONS.NOT_FOUND);
  }
  const args = { actor, existing, next, policy, settings: settings || {} };
  if (policy.personalAccess && !isOwnershipAllowed(args)) {
    return deny(CODES.PERMISSION_DENIED, REASONS.NOT_OWNER);
  }
  if (!isLockAllowed(args)) {
    return deny(CODES.FAILED_PRECONDITION, REASONS.MOVEMENT_LOCKED);
  }
  return ALLOWED;
}

/**
 * Pure. Whether `actor` ({uid, email, emailVerified, isAdmin}) may act on
 * the stored `movement` as its owner: anyone where access is shared,
 * otherwise an admin or the owner (createdBy === the verified e-mail, exact
 * case, as the write rule).
 */
function isOwnerOrAdmin({ actor, movement, policy }) {
  if (!isPlainObject(movement)) {
    return false;
  }
  return !policy.personalAccess
    || actor.isAdmin === true
    || isOwnedBy(movement, ownerEmailOf(actor));
}

/**
 * Pure. Whether `actor` may act on the stored `movement` as a writer would:
 * anyone where access is shared, otherwise whoever the ownership check of
 * a write allows. Unlike isOwnerOrAdmin it lets the guest and the kiosk act
 * on movements without an owner, as the write rule does.
 */
function mayActAsWriter({ actor, movement, policy }) {
  return isPlainObject(movement) && (!policy.personalAccess || isOwnershipAllowed({ actor, existing: movement, next: movement }));
}

module.exports = { checkWriteAccess, isOwnerOrAdmin, mayActAsWriter, ONE_DAY_MS };
