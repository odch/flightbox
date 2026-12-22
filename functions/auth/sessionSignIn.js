'use strict';

const requestHelper = require('./util/requestHelper');
const errors = require('./util/errors');
const { sendSessionAnswer } = require('../sessions/http/sessionAnswer');
const { loggableStoreError } = require('../sessions/http/loggableStoreError');
const { SESSION_KINDS } = require('../sessions/domain/session');
const { grantOf } = require('../sessions/domain/sessionToken');

// The `auth` function (index.js) where Firebase Authentication is off
// (firebaseAuth: false): the guest and kiosk sign-ins issue instance
// sessions (functions/sessions) instead of Firebase custom tokens.
//
// - guest_token, kiosk_token: the same check of the token as with
//   Firebase (modes/), then a GUEST or KIOSK session bound to that token
//   (its grant: a rotation ends it, see functions/sessions/README.md);
//   a missing token is answered 400; the answer is
//   {sessionToken, expiresAt, absoluteExpiresAt, kind}
//   (sessions/http/sessionAnswer.js). A token that is not the stored one
//   gets 401 {error} and no session.
// - static (AUTH_STATIC_CREDENTIALS, operator logins with a Firebase uid
//   of the username): not available, as it has no identity an instance
//   session could stand for. Refused with 400 before the credentials are
//   looked at, the same answer whatever they are (no throttle read, no
//   oracle).
// - Every answer is not cacheable. A store that cannot be written is
//   answered 500 and logged without session keys.

const STATIC_MODE = 'static';
const STATIC_REFUSAL = 'Mode "static" is not available without Firebase Authentication.';

// The fixed uids the token modes resolve to, and their session kinds
const KIND_OF_UID = Object.freeze({ guest: SESSION_KINDS.GUEST, kiosk: SESSION_KINDS.KIOSK });

const kindOf = uid => (typeof uid === 'string' && Object.prototype.hasOwnProperty.call(KIND_OF_UID, uid)
  ? KIND_OF_UID[uid]
  : null);

// A ClientError (e.g. a mode's missing token) is answered 400, anything
// else 500, logged without session keys.
function answerFailure(res, error) {
  if (error instanceof errors.ClientError) {
    errors.sendClientError(res, error.message);
  } else {
    errors.sendServerError(res, 'Failed to execute authentication', loggableStoreError(error));
  }
}

/**
 * The request handler of the `auth` function in session mode. Ports:
 * `modes` ({guest_token, kiosk_token, ...}: req → Promise of the fixed uid
 * or null, see modes/), `issue(request)` (sessions/index.js
 * createInstanceSessions().issue).
 */
function createSessionAuthHandler({ modes, issue }) {
  const tokenModes = Object.keys(modes).filter(mode => mode !== STATIC_MODE);

  const signIn = async (req, res, handler) => {
    const kind = kindOf(await handler(req, res));
    // The mode found the token equal to the stored one: the session is
    // bound to it (its grant), so a rotation ends it, also when the
    // rotation came between that check and this issue.
    const accessToken = req.body.token;
    if (!kind || typeof accessToken !== 'string') {
      res.status(401).send({ error: 'Invalid token' });
      return;
    }
    sendSessionAnswer(res, await issue({ kind, grant: grantOf(accessToken) }));
  };

  return (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const mode = requestHelper.requireBodyProperty(req, 'mode');
      if (mode === STATIC_MODE) {
        throw new errors.ClientError(STATIC_REFUSAL);
      }
      if (!tokenModes.includes(mode)) {
        throw new errors.ClientError(`Invalid mode "${mode}" given. Available modes: ${tokenModes.join(', ')}.`);
      }
      return signIn(req, res, modes[mode]).catch(error => answerFailure(res, error));
    } catch (err) {
      answerFailure(res, err);
    }
    return undefined;
  };
}

module.exports = { createSessionAuthHandler, STATIC_REFUSAL };
