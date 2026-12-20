'use strict';

const { isPlainObject, ownValue } = require('./normalize');

// Which movements a caller may list (GET /app/movements), as in the app:
// where access is shared (policy.personalAccess false) everyone sees all;
// otherwise admins and the logins with read access (the client's
// canSeeAllMovements, the rules' CAN_SEE_ALL_MOVEMENTS) see all, pilots only
// their own.
//
// The facts come from the repository (loadReaderFacts): the app user the
// caller is (the Firebase uid; for a caller of the central login the app
// user with the same verified e-mail, or null), that user's /admins entry
// and whether the caller's address is on the list of the logins with read
// access (/settings/readAccess, kept by the admins).

/**
 * Pure. facts: {appUid: string|null, admin: boolean,
 * onReadAccessList: boolean}. Returns {all, uid}: whether the caller may
 * list all movements, and the uid the database rules see for the caller
 * in the app (for an admin the app user's).
 */
function readAccess(actor, policy, facts) {
  if (!policy.personalAccess) {
    return { all: true, uid: actor.uid };
  }
  if (typeof facts.appUid === 'string' && facts.appUid !== '' && facts.admin === true) {
    return { all: true, uid: facts.appUid };
  }
  if (hasReadAccess(actor, facts)) {
    return { all: true, uid: actor.uid };
  }
  return { all: false, uid: actor.uid };
}

// As the rules' HAS_READ_ACCESS: a listed address counts only once proven
// (actor.emailVerified: a sign-in with an e-mail code, or the central
// login), and never for the shared guest and kiosk sessions, whose
// address may be anybody's.
function hasReadAccess(actor, facts) {
  return facts.onReadAccessList === true
    && actor.emailVerified === true
    && actor.isGuest !== true
    && actor.isKiosk !== true;
}

/**
 * Pure. Whether the caller can own movements, so that its own ones may be
 * read: a non-empty address, and where logins are personal a proven one
 * (actor.emailVerified, the rules' email_verified: an unverified address
 * may be another pilot's). Where access is shared every login may read
 * every movement, so the own scope there only narrows what is given and
 * needs no proof. Guest and kiosk are refused by the use cases before.
 */
function ownsMovements(actor, policy) {
  return typeof actor.email === 'string'
    && actor.email !== ''
    && (!policy.personalAccess || actor.emailVerified === true);
}

/**
 * Pure. Whether `movement` was created with exactly the address `email`,
 * as the rules' item read compares it (data.createdBy ===
 * auth.token.email: letter case counts, and an address that only begins
 * with the caller's is another). What gives a caller who may not see all
 * a movement, a listed row or the key of an associated movement. Only a
 * stored (own) createdBy counts, as in the web app's gate (fullView.js),
 * never one inherited through the prototype chain.
 */
function isCreatedBy(movement, email) {
  return typeof email === 'string'
    && email !== ''
    && isPlainObject(movement)
    && ownValue(movement, 'createdBy') === email;
}

module.exports = { readAccess, hasReadAccess, ownsMovements, isCreatedBy };
