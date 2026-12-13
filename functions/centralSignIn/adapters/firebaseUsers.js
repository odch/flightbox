'use strict';

const { getOrCreateVerifiedUser } = require('../../auth/verifiedUser');

/**
 * customTokenFor(email) → a Firebase custom token for the user with that
 * (verified, normalized) address, created if needed: the same user and
 * claims as the e-mail code sign-in (functions/auth/verifySignInCode.js).
 */
function createFirebaseUsers({ auth }) {
  return {
    async customTokenFor(email) {
      const user = await getOrCreateVerifiedUser(auth(), email);
      return auth().createCustomToken(user.uid, { email });
    },
  };
}

module.exports = { createFirebaseUsers };
