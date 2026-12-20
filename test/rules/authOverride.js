'use strict';

// No imports: the root jest run (test:app) loads this through
// emulatorWrites.js, without the functions' packages.
//
// How the database rules see a caller: the `auth` a client SDK presents,
// sent as auth_variable_override by the emulator probes of test/rules
// (emulatorWrites.js, callerRest.js), which ask what the rules let a
// client do. The same as functions/movements/adapters/authOverride.js,
// with which the movement API writes movements as the caller; kept here
// so the probes do not depend on the API's adapters.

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
