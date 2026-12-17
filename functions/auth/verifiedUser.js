'use strict';

const crypto = require('crypto');
const { isSharedUid } = require('./sharedSessions');

/**
 * The address is on the user of a shared session (guest or kiosk,
 * sharedSessions.js) and could not be moved off it, or is on a shared user
 * again after a lost creation race (getOrCreateVerifiedUser). Proving the
 * address must not sign in as that session; the refusal revokes nothing.
 * The message names no address.
 */
class SharedSessionUser extends Error {
  constructor(uid) {
    super('The address belongs to a shared session');
    this.name = 'SharedSessionUser';
    this.uid = uid;
  }
}

// The address a shared user gets in place of one its sessions set: in the
// reserved domain .invalid (RFC 2606), never verified, and with a random
// part, so that nobody can register it beforehand (a password sign-up with
// the public API key) and make the release fail. The Admin SDK cannot
// remove an address, only replace it.
const placeholderAddress = uid =>
  `${uid}.${crypto.randomBytes(8).toString('hex')}@shared-session.invalid`;

// Moves the address off the shared user: its sessions set it (updateEmail
// with the public API key), so it was never proven there, and whoever
// proves it now owns it. The release does not delete the shared user or
// revoke its tokens itself, either of which would end every guest or kiosk
// session at once; Firebase may end its sessions as for any change of
// address. The shared user keeps the placeholder, and its sessions own the
// movements they record under it (Configuration.md: the maintainer deletes
// the user after the warning). Fails closed: when the address cannot be
// moved, the sign-in is refused. Logs the shared uid (and the error code),
// never an address.
const releaseAddress = async (auth, uid) => {
  try {
    await auth.updateUser(uid, { email: placeholderAddress(uid), emailVerified: false });
  } catch (error) {
    console.warn('Could not move an address off a shared session', { uid, code: error && error.code });
    throw new SharedSessionUser(uid);
  }
  console.warn('Moved an address off a shared session for a sign-in', { uid });
};

const findUser = async (auth, email) => {
  try {
    return await auth.getUserByEmail(email);
  } catch (e) {
    if (e.code !== 'auth/user-not-found') {
      throw e;
    }
    return null;
  }
};

/**
 * Returns the Firebase Auth user for an email whose ownership was just proven
 * (a sign-in code, or the verified address of the central login), creating
 * it if needed. An address on the guest or kiosk user (their sessions can
 * set one) is moved off it first, and the pilot gets an own user. Rejects
 * with SharedSessionUser, without signing in, when that move fails or a
 * shared user has the address again after a lost creation race.
 */
const getOrCreateVerifiedUser = async (auth, email) => {
  let user = await findUser(auth, email);
  if (user && isSharedUid(user.uid)) {
    await releaseAddress(auth, user.uid);
    user = null;
  }

  if (!user) {
    try {
      return await auth.createUser({ email, emailVerified: true });
    } catch (createError) {
      // Lost a race against a concurrent sign-in creating the same user.
      if (createError.code !== 'auth/email-already-exists') {
        throw createError;
      }
      user = await auth.getUserByEmail(email);
    }
    if (isSharedUid(user.uid)) {
      throw new SharedSessionUser(user.uid);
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

module.exports = { getOrCreateVerifiedUser, SharedSessionUser };
