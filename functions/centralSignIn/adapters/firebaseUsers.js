'use strict';

const { getOrCreateVerifiedUser, SharedSessionUser } = require('../../auth/verifiedUser');
const { CentralSignInRejected } = require('../domain/errors');

/**
 * signInFor(email) → {uid, token}: the user with that (verified,
 * normalized) address, created if needed, and a Firebase custom token for
 * it: the same user and claims as the e-mail code sign-in
 * (functions/auth/verifySignInCode.js). An address on the guest or kiosk
 * user (a shared session) is moved off it first; rejects with
 * CentralSignInRejected when it stays there (verifiedUser.js).
 */
function createFirebaseUsers({ auth }) {
  return {
    async signInFor(email) {
      let user;
      try {
        user = await getOrCreateVerifiedUser(auth(), email);
      } catch (error) {
        if (error instanceof SharedSessionUser) {
          throw new CentralSignInRejected('address of a shared session');
        }
        throw error;
      }
      return { uid: user.uid, token: await auth().createCustomToken(user.uid, { email }) };
    },
  };
}

module.exports = { createFirebaseUsers };
