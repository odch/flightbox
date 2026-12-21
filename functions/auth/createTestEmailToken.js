'use strict';

const { onRequest } = require('firebase-functions/v2/https');
const { getAuth } = require('firebase-admin/auth');
const cors = require('cors')({origin: true});
const { AUTH_MODES, configuredAuthMode } = require('../api/http/authMode');

const TEST_EMAIL = 'cypress-pilot@example.com';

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
  return async (res) => {
    try {
      sendSessionAnswer(res, await sessions.issue({ kind: SESSION_KINDS.PERSONAL, email: TEST_EMAIL }));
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

      if (signInSession) {
        return signInSession(res);
      }

      let uid;
      try {
        const userRecord = await getAuth().getUserByEmail(TEST_EMAIL);
        uid = userRecord.uid;
      } catch (e) {
        if (e.code === 'auth/user-not-found') {
          const newUser = await getAuth().createUser({ email: TEST_EMAIL });
          uid = newUser.uid;
        } else {
          throw e;
        }
      }

      const customToken = await getAuth().createCustomToken(uid, { email: TEST_EMAIL });
      res.status(200).json({ token: customToken });
    } catch (error) {
      console.error('Error creating test email token:', error);
      res.status(500).json({ error: 'Failed to create test email token' });
    }
  });
});
