'use strict';

const { isRecordKey } = require('../domain/recordKey');
const { wantsCentralProfile } = require('../domain/profile');
const { isVerifiedPerson, mayHaveReadAccess, sessionFlagsOf } = require('../domain/sessionFlags');

// Use case: the flags of the caller's session (GET /users/me/session), which
// the web app loads at every sign-in and reload: the UI admin flag, links,
// hints and movement detections from the login record, whether the login
// has read access to all movements, and whether the web app is to ask the
// pilot app for the pilot's profile.
//
// Ports:
//   loginStore (adapters/rtdbLoginStore.js)
//     loadLogin(uid) -> the stored /logins/<uid> | null
//   readAccessList (adapters/rtdbReadAccessList.js)
//     isListed(email) -> whether the address is on the read-access list
//                        (normalizes it itself)
//   profileStore (adapters/rtdbOwnProfileStore.js)
//     load(uid) -> the stored /profiles/<uid> | null
//
// `policy` is {personalLogins, takesAppProfile}: whether the project has
// personal logins (domain/sessionFlags.js personalLoginsOf), and whether it
// takes the pilot app's profile over (centralSignIn/http/
// centralSignInConfig.js).
//
// Every session gets its flags, the shared guest and kiosk sessions
// included (e.g. links: false on a kiosk), but never read access, and their
// profile is never read. The uid and the address come from the actor
// (appAuth), never from the request.

// Of one person with an address the pilot app knows them by.
async function centralProfileWanted(actor, profileStore) {
  return isVerifiedPerson(actor) && isRecordKey(actor.uid)
    && wantsCentralProfile(await profileStore.load(actor.uid));
}

/**
 * Resolves with {ok: true, session: {admin, readAccess, links,
 * hintsDismissable, movementDetectionVisible}}, and centralProfileWanted
 * where the project takes the pilot app's profile over; rejects when a
 * store fails. Everything is read at the same time.
 */
async function getSession({ actor, policy, loginStore, readAccessList, profileStore }) {
  const [login, listed, wanted] = await Promise.all([
    isRecordKey(actor.uid) ? loginStore.loadLogin(actor.uid) : null,
    mayHaveReadAccess(actor, policy.personalLogins) ? readAccessList.isListed(actor.email) : false,
    policy.takesAppProfile ? centralProfileWanted(actor, profileStore) : null,
  ]);
  const flags = sessionFlagsOf(login, listed);
  return { ok: true, session: wanted === null ? flags : { ...flags, centralProfileWanted: wanted } };
}

module.exports = { getSession };
