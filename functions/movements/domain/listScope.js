'use strict';

const { hasReadAccess } = require('./readAccess');

// Which movements the web app's list holds for a caller, as the app chose
// its query until now (src/modules/movements/sagas.ts: all movements for
// the admin flag of its UI or read access, else the own ones of a login
// with an address) and the database rules allowed it until PR I3c:
//
//   personal access (loginForm 'email'):
//     read access (verified listed address)          ALL
//     admin by /admins/<uid> (with an app user):
//       with the UI flag, or without an address      ALL
//       otherwise                                    OWN (NONE if the
//                                                    address can own
//                                                    nothing)
//     a verified address that can own movements      OWN
//     otherwise                                      NONE
//   shared access:
//     with an address: with the UI flag              ALL
//                      otherwise                     OWN (NONE if it can
//                                                    own nothing)
//     without (static logins)                        ALL
//
// Where logins are personal, an unverified address owns nothing: an
// account registered with a password through the public API key, or one
// whose address was changed, may carry another pilot's address. Where
// access is shared every login may read every movement, so the own scope
// there only narrows what the list shows and needs no proof.
//
// The admin flag of the app's UI (/logins/<uid>/admin, ui.loginAdmin) only
// chooses between the own and the whole list where the caller may read
// every movement (an /admins admin, or anybody where access is
// shared); it never grants more. Guest and kiosk are refused by the use
// cases before. Pure.

const LIST_SCOPES = Object.freeze({ ALL: 'all', OWN: 'own', NONE: 'none' });

// A stored createdBy has at most 254 characters (validateMovement.js).
const MAX_OWNER_LENGTH = 254;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

/**
 * Pure. Whether an address can own movements: a string of 1 to 254
 * characters without control characters. Longer addresses own nothing.
 */
const isListOwner = email => typeof email === 'string'
  && email.length >= 1
  && email.length <= MAX_OWNER_LENGTH
  && !CONTROL_CHARACTERS.test(email);

/**
 * Pure. Whether the caller's address is proven (actor.emailVerified: a
 * sign-in with an e-mail code, or the central login) and can own
 * movements. What makes movements the caller's own where logins are
 * personal.
 */
const isVerifiedOwner = actor => actor.emailVerified === true && isListOwner(actor.email);

const isAdmin = facts => typeof facts.appUid === 'string' && facts.appUid !== '' && facts.admin === true;

const hasAddress = actor => typeof actor.email === 'string' && actor.email !== '';

// A caller who may read every movement: the whole list with the UI
// flag or without an address (the app's unbounded query), else its own.
const allOrOwn = (actor, ui) => {
  if (!hasAddress(actor) || ui.loginAdmin === true) {
    return LIST_SCOPES.ALL;
  }
  return isListOwner(actor.email) ? LIST_SCOPES.OWN : LIST_SCOPES.NONE;
};

/**
 * Pure. Whether the scope of the caller depends on the UI's admin flag
 * (ui.loginAdmin of listScopeOf), so the use case reads it only then.
 */
function scopeNeedsLoginAdmin(actor, policy, facts) {
  if (!hasAddress(actor)) {
    return false;
  }
  if (policy.personalAccess) {
    return isAdmin(facts) && !hasReadAccess(actor, facts);
  }
  return true;
}

/**
 * Pure. The list scope (LIST_SCOPES) of a caller. ui: {loginAdmin}, the
 * UI's admin flag (/logins/<uid>/admin === true); missing counts as false.
 */
function listScopeOf(actor, policy, facts, ui = {}) {
  if (policy.personalAccess) {
    if (hasReadAccess(actor, facts)) {
      return LIST_SCOPES.ALL;
    }
    if (isAdmin(facts)) {
      return allOrOwn(actor, ui);
    }
    return isVerifiedOwner(actor) ? LIST_SCOPES.OWN : LIST_SCOPES.NONE;
  }
  return allOrOwn(actor, ui);
}

module.exports = {
  LIST_SCOPES, isListOwner, isVerifiedOwner, listScopeOf, scopeNeedsLoginAdmin, isAdmin,
};
