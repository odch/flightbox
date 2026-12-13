'use strict';

const { getOrCreateVerifiedUser } = require('../../auth/verifiedUser');

/**
 * signInFor(email) → {uid, token}: the user with that (verified,
 * normalized) address, created if needed, and a Firebase custom token for
 * it: the same user and claims as the e-mail code sign-in
 * (functions/auth/verifySignInCode.js).
 */
function createFirebaseUsers({ auth }) {
  return {
    async signInFor(email) {
      const user = await getOrCreateVerifiedUser(auth(), email);
      return { uid: user.uid, token: await auth().createCustomToken(user.uid, { email }) };
    },
  };
}

module.exports = { createFirebaseUsers };
