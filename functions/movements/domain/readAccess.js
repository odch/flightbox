'use strict';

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
 * list all movements, and the uid to read as (for an admin the app user's,
 * so the database rules see the same uid as for the app).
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

module.exports = { readAccess, hasReadAccess };
