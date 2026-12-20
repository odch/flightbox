'use strict';

// No imports: the rules harness in test/rules loads this from the root
// jest run, where the functions' packages (firebase-admin) are not
// installed.

/**
 * The `auth` the database rules see for the caller, as the client SDK would
 * present it: the uid (admins are recognised by /admins/<uid>, guest and
 * kiosk by their fixed uids) and the token's e-mail, if any, with whether
 * it is verified (the read access list counts only verified addresses).
 */
function authOverrideFor(actor) {
  const token = typeof actor.email === 'string' && actor.email !== ''
    ? { email: actor.email, email_verified: actor.emailVerified === true }
    : {};
  return { uid: actor.uid, token };
}

module.exports = { authOverrideFor };
