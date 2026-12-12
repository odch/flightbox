'use strict';

// The app's Firebase user of a verified e-mail, for callers of the central
// login (functions/api/http/loginTokens.js), whose token names a pilot by
// e-mail only. The app signs pilots in by e-mail code, one user per address
// (functions/auth/verifySignInCode.js).

/**
 * The uid of the app user with `email`, or null when there is none, or it
 * is disabled or its address not verified (a sign-in with an e-mail code
 * verifies it; an address set otherwise may be anybody's). Other failures
 * of the lookup are passed on. `auth`: the Admin SDK's Auth.
 */
async function appUserUid(auth, email) {
  if (typeof email !== 'string' || email === '') {
    return null;
  }
  try {
    const user = await auth.getUserByEmail(email);
    return user.emailVerified === true && user.disabled !== true ? user.uid : null;
  } catch (error) {
    if (error && error.code === 'auth/user-not-found') {
      return null;
    }
    throw error;
  }
}

module.exports = { appUserUid };
