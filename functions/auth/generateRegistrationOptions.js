'use strict';

const { onRequest } = require('firebase-functions/v2/https');
const { getDatabase } = require('firebase-admin/database');
const cors = require('cors')({ origin: true });
const { generateRegistrationOptions } = require('@simplewebauthn/server');
const {
  AuthError,
  SUPPORTED_ALGORITHM_IDS,
  getRpConfig,
  persistChallenge,
  verifyAuthenticatedUser,
} = require('./webauthnHelpers');
const { isSharedUid } = require('./sharedSessions');

async function loadExistingCredentials(uid) {
  const snapshot = await getDatabase().ref('/webauthnCredentials').child(uid).once('value');
  if (!snapshot.exists()) {
    return [];
  }
  const value = snapshot.val() || {};
  return Object.keys(value).map(credentialID => ({
    id: credentialID,
    transports: Array.isArray(value[credentialID].transports) ? value[credentialID].transports : undefined,
  }));
}

// Writes a challenge record per request; cap concurrency to bound write/cost
// blast radius (matches generateWebauthnAuthenticationOptions).
exports.generateWebauthnRegistrationOptions = onRequest({ region: 'europe-west1', maxInstances: 10 }, (req, res) => {
  return cors(req, res, async () => {
    try {
      if (req.method !== 'POST') {
        return res.status(405).json({ error: 'Method not allowed' });
      }

      let authContext;
      try {
        authContext = await verifyAuthenticatedUser(req);
      } catch (e) {
        if (e instanceof AuthError) {
          return res.status(401).json({ error: e.message });
        }
        throw e;
      }

      const { uid, email } = authContext;
      // A passkey of a shared session would sign anybody in as it
      if (isSharedUid(uid)) {
        return res.status(403).json({ error: 'Not available to shared sessions' });
      }
      const { rpID, rpName } = getRpConfig();

      const existing = await loadExistingCredentials(uid);

      const options = await generateRegistrationOptions({
        rpName,
        rpID,
        userID: Buffer.from(uid, 'utf8'),
        userName: email || uid,
        userDisplayName: email || uid,
        attestationType: 'none',
        supportedAlgorithmIDs: SUPPORTED_ALGORITHM_IDS,
        excludeCredentials: existing,
        authenticatorSelection: {
          residentKey: 'preferred',
          userVerification: 'preferred',
        },
      });

      const challengeKey = await persistChallenge({
        type: 'registration',
        challenge: options.challenge,
        uid,
        email,
      });

      res.status(200).json({ options, challengeKey });
    } catch (error) {
      console.error('Error generating passkey registration options:', error);
      res.status(500).json({ error: 'Failed to generate registration options' });
    }
  });
});
