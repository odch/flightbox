'use strict';

// The app's Firebase user of a verified e-mail, for callers of the central
// login (functions/api/http/loginTokens.js), whose token names a pilot by
// e-mail only. The app signs pilots in by e-mail code, one user per address
// (functions/auth/verifySignInCode.js).

const { isSharedUid } = require('../auth/sharedSessions');
const { AUTH_MODES, requireAuthMode } = require('./http/authMode');
const { emailUidOf } = require('./sessionIdentity');

/**
 * The uid of the app user with `email`, or null when there is none, or it
 * is disabled or its address not verified (a sign-in with an e-mail code
 * verifies it; an address set otherwise may be anybody's), or it is the
 * user of a shared session (guest or kiosk, whose sessions can set an
 * address on it: its data is everybody's who used that session). Other
 * failures of the lookup are passed on. `auth`: the Admin SDK's Auth.
 */
async function appUserUid(auth, email) {
  if (typeof email !== 'string' || email === '') {
    return null;
  }
  try {
    const user = await auth.getUserByEmail(email);
    return user.emailVerified === true && user.disabled !== true && !isSharedUid(user.uid) ? user.uid : null;
  } catch (error) {
    if (error && error.code === 'auth/user-not-found') {
      return null;
    }
    throw error;
  }
}

// Loaded on first use: only Firebase mode needs firebase-admin/auth.
const defaultAuth = () => require('firebase-admin/auth').getAuth();

/**
 * The port to the app user of a verified e-mail, chosen by the switch
 * firebaseAuth (`authMode`, required, see http/authMode.js; the route
 * modules take it from the composition): {uidOf(email)} resolves to the
 * uid whose data
 * (/admins, /logins, /profiles, ...) is the caller's, or null.
 *  - 'firebase': the app's Firebase user of the address (appUserUid);
 *  - 'session': the e-mail key of the normalized address, as the personal
 *    sessions are keyed (sessionIdentity.js), without Firebase
 *    Authentication; null for anything that is no valid address.
 * `auth`: the Admin SDK's Auth getter, used in Firebase mode only.
 */
function createAppUsers({ authMode, auth = defaultAuth } = {}) {
  requireAuthMode(authMode, 'createAppUsers');
  if (authMode === AUTH_MODES.SESSION) {
    return { uidOf: async email => emailUidOf(email) };
  }
  return { uidOf: email => appUserUid(auth(), email) };
}

module.exports = { appUserUid, createAppUsers };
