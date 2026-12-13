'use strict';

const crypto = require('crypto');

/**
 * Returns the Firebase Auth user for an email whose ownership was just proven
 * (a sign-in code, or the verified address of the central login), creating
 * it if needed.
 */
const getOrCreateVerifiedUser = async (auth, email) => {
  let user;
  try {
    user = await auth.getUserByEmail(email);
  } catch (e) {
    if (e.code !== 'auth/user-not-found') {
      throw e;
    }
    try {
      return await auth.createUser({ email, emailVerified: true });
    } catch (createError) {
      // Lost a race against a concurrent sign-in creating the same user.
      if (createError.code !== 'auth/email-already-exists') {
        throw createError;
      }
      user = await auth.getUserByEmail(email);
    }
  }

  if (!user.emailVerified) {
    // Nobody had proven ownership of this address before, so the account
    // may have been registered with a password through the public API key
    // (and the password possibly unlinked again). The code proves ownership
    // now: replace the password and end existing sessions so whoever
    // pre-registered the address cannot keep using it. Accounts created by
    // earlier code sign-ins are unverified too; their owner is signed out on
    // other devices once.
    user = await auth.updateUser(user.uid, {
      emailVerified: true,
      password: crypto.randomBytes(32).toString('base64url'),
    });
    await auth.revokeRefreshTokens(user.uid);
  }

  return user;
};

module.exports = { getOrCreateVerifiedUser };
