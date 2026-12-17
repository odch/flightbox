'use strict';

const { isRecordKey } = require('../domain/recordKey');
const { mayHaveReadAccess, sessionFlagsOf } = require('../domain/sessionFlags');

// Use case: the flags of the caller's session (GET /users/me/session), which
// the web app loads at every sign-in and reload: the UI admin flag, links,
// hints and movement detections from the login record, and whether the
// login has read access to all movements.
//
// Ports:
//   loginStore (adapters/rtdbLoginStore.js)
//     loadLogin(uid) -> the stored /logins/<uid> | null
//   readAccessList (adapters/rtdbReadAccessList.js)
//     isListed(email) -> whether the address is on the read-access list
//                        (normalizes it itself)
//
// `policy` is {personalLogins}: whether the project has personal logins
// (domain/sessionFlags.js personalLoginsOf).
//
// Every session gets its flags, the shared guest and kiosk sessions
// included (e.g. links: false on a kiosk), but never read access. The uid
// and the address come from the actor (appAuth), never from the request.

/**
 * Resolves with {ok: true, session: {admin, readAccess, links,
 * hintsDismissable, movementDetectionVisible}}; rejects when a store fails.
 * The login record and the list are read at the same time.
 */
async function getSession({ actor, policy, loginStore, readAccessList }) {
  const [login, listed] = await Promise.all([
    isRecordKey(actor.uid) ? loginStore.loadLogin(actor.uid) : null,
    mayHaveReadAccess(actor, policy.personalLogins) ? readAccessList.isListed(actor.email) : false,
  ]);
  return { ok: true, session: sessionFlagsOf(login, listed) };
}

module.exports = { getSession };
