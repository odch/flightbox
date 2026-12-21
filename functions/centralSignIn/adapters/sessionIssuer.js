'use strict';

const { emailUidOf } = require('../../api/sessionIdentity');
const { SESSION_KINDS } = require('../../sessions/domain/session');
const { InvalidSessionRequest } = require('../../sessions/domain/errors');
const { loggableStoreError } = require('../../sessions/http/loggableStoreError');
const { CentralSignInRejected } = require('../domain/errors');

/**
 * The sign-in port where Firebase Authentication is off (firebaseAuth:
 * false, see application/signInAccount.js): issueFor({email, sub}) →
 * {uid, credential} issues a PERSONAL instance session (functions/
 * sessions) for the verified, normalized address, with the login's sub
 * for information. `uid` is the address's e-mail key, as the API knows
 * the session's pilot (api/sessionIdentity.js), so the profile goes to
 * /profiles/<e-mail key>; `credential` is {token, session} of
 * issueSession. No Firebase user is created or looked up.
 *
 * `issue(request)`: issue of sessions/index.js createInstanceSessions.
 * Rejects with a store error made loggable (no session key in it,
 * sessions/http/loggableStoreError.js), as every issuing path does.
 */
function createSessionIssuer({ issue }) {
  return {
    async issueFor({ email, sub }) {
      const uid = emailUidOf(email);
      if (!uid) {
        throw new CentralSignInRejected('no usable e-mail');
      }
      let credential;
      try {
        credential = await issue({ kind: SESSION_KINDS.PERSONAL, email, ...(sub === undefined ? {} : { sub }) });
      } catch (error) {
        // A store error is logged by the route (500): without session keys
        throw error instanceof InvalidSessionRequest ? error : loggableStoreError(error);
      }
      return { uid, credential };
    },
  };
}

module.exports = { createSessionIssuer };
