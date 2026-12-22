'use strict';

// Who an instance session (functions/sessions) stands for, where the API
// authenticates with them (firebaseAuth: false, see http/authMode.js). The
// identity is the verified e-mail, keyed as the e-mail keys of
// functions/settings (settings/domain/emailKey.js): /admins/<uid>,
// /logins/<uid>, /profiles/<uid> and every other node keyed by uid are
// then those of the address. Such a key always contains '@', so it never
// collides with a Firebase uid, the shared 'guest' and 'kiosk' or
// 'login:<sub>' of the central login. The guest and kiosk sessions keep
// their fixed uids, as their Firebase sessions today.
//
// Pure mappings without I/O: the inbound middlewares (http/appAuth.js,
// fbAuth.js) and the app user port (appUser.js) share them.

const crypto = require('crypto');
const { emailKey } = require('../settings/domain/emailKey');
const { normalizeEmail } = require('../auth/signInEmail');
const { SESSION_KINDS } = require('../sessions/domain/session');

const SHARED_UIDS = Object.freeze({
  [SESSION_KINDS.GUEST]: 'guest',
  [SESSION_KINDS.KIOSK]: 'kiosk',
});

/**
 * The uid of an address in session mode, emailKey of the normalized
 * address, or null for anything that is no valid address.
 */
function emailUidOf(email) {
  const normalized = normalizeEmail(email);
  return normalized ? emailKey(normalized) : null;
}

/**
 * {uid, email|null, emailVerified} of a session view of verifySession.
 * Throws for a view that is neither (verifySession gives none such).
 */
function sessionIdentityOf(view) {
  if (view.kind === SESSION_KINDS.PERSONAL) {
    const email = normalizeEmail(view.email);
    if (!email) {
      throw new Error('Personal session without a valid e-mail');
    }
    return { uid: emailKey(email), email, emailVerified: true };
  }
  if (Object.prototype.hasOwnProperty.call(SHARED_UIDS, view.kind)) {
    return { uid: SHARED_UIDS[view.kind], email: null, emailVerified: false };
  }
  throw new Error('Session of an unknown kind');
}

/**
 * A uid as it may be logged. The uid of a personal session is the e-mail
 * key, i.e. the address, which the logs never name: it is logged as a
 * pseudonym, 'email:' and the first 12 hex digits of its SHA-256, the
 * same for every request of the address. Every other uid (Firebase uids,
 * 'guest', 'kiosk', 'login:<sub>'; none of them contains '@') is logged
 * unchanged, as always.
 */
function loggableUid(uid) {
  if (typeof uid !== 'string' || !uid.includes('@')) {
    return uid;
  }
  return `email:${crypto.createHash('sha256').update(uid, 'utf8').digest('hex').slice(0, 12)}`;
}

module.exports = { emailUidOf, sessionIdentityOf, loggableUid };
