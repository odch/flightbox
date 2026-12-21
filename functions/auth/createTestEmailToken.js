'use strict';

const { onRequest } = require('firebase-functions/v2/https');
const { getAuth } = require('firebase-admin/auth');
const cors = require('cors')({origin: true});
const { AUTH_MODES, configuredAuthMode } = require('../api/http/authMode');

const TEST_EMAIL = 'cypress-pilot@example.com';
// FA6: the admin of the session run of Cypress (static logins are
// refused in session mode). Admin only where the database says so (the
// seed of the emulator, tasks/cypressSessions/seed.js).
const ADMIN_EMAIL = 'cypress-admin@example.com';

// The test address a request asks for: no body (or an empty one) and
// {user: 'pilot'} are the pilot, {user: 'admin'} the admin in session
// mode only. Anything else is null and refused.
function requestedEmail(body, sessionMode) {
  if (body === undefined || body === null || body === '') {
    return TEST_EMAIL;
  }
  if (typeof body !== 'object' || Array.isArray(body)) {
    return null;
  }
  const keys = Object.keys(body);
  if (keys.length === 0) {
    return TEST_EMAIL;
  }
  if (keys.length !== 1 || keys[0] !== 'user') {
    return null;
  }
  if (body.user === 'pilot') {
    return TEST_EMAIL;
  }
  if (body.user === 'admin' && sessionMode) {
    return ADMIN_EMAIL;
  }
  return null;
}

// The Cypress sign-in of the fixed test pilot (exported only with
// test-config.generated.js, answering only with TESTING_ENABLED=true). By
// the project config's firebaseAuth (api/http/authMode.js), decided once
// when the module loads: with Firebase Authentication a custom token of
// the test user, {token}; with firebaseAuth: false a personal instance
// session of the test address (functions/sessions), answered as every
// session sign-in (sessions/http/sessionAnswer.js), without Firebase
// Authentication.
const authMode = configuredAuthMode();

// Session mode: issues the session, or answers 500 (logged without
// session keys)
function sessionSignIn() {
  const { createInstanceSessions } = require('../sessions');
  const { sendSessionAnswer } = require('../sessions/http/sessionAnswer');
  const { loggableStoreError } = require('../sessions/http/loggableStoreError');
  const { SESSION_KINDS } = require('../sessions/domain/session');
  const sessions = createInstanceSessions();
  return async (res, email) => {
    try {
      sendSessionAnswer(res, await sessions.issue({ kind: SESSION_KINDS.PERSONAL, email }));
    } catch (error) {
      console.error('Error creating test session:', loggableStoreError(error));
      res.status(500).json({ error: 'Failed to create test session' });
    }
  };
}

const signInSession = authMode === AUTH_MODES.SESSION ? sessionSignIn() : null;

exports.createTestEmailToken = onRequest({ region: 'europe-west1' }, (req, res) => {
  return cors(req, res, async () => {
    try {
      if (process.env.TESTING_ENABLED !== 'true') {
        return res.status(403).json({ error: 'Testing endpoints are not enabled' });
      }

      if (req.method !== 'POST') {
        return res.status(405).json({ error: 'Method not allowed' });
      }

      const email = requestedEmail(req.body, Boolean(signInSession));
      if (email === null) {
        return res.status(400).json({ error: 'Unknown test user' });
      }

      if (signInSession) {
        return signInSession(res, email);
      }

      let uid;
      try {
        const userRecord = await getAuth().getUserByEmail(email);
        uid = userRecord.uid;
      } catch (e) {
        if (e.code === 'auth/user-not-found') {
          const newUser = await getAuth().createUser({ email });
          uid = newUser.uid;
        } else {
          throw e;
        }
      }

      const customToken = await getAuth().createCustomToken(uid, { email });
      res.status(200).json({ token: customToken });
    } catch (error) {
      console.error('Error creating test email token:', error);
      res.status(500).json({ error: 'Failed to create test email token' });
    }
  });
});
