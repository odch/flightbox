'use strict';

const { onRequest } = require('firebase-functions/v2/https');
const { getAuth } = require('firebase-admin/auth');
const { getDatabase } = require('firebase-admin/database');
const cors = require('cors')({ origin: true });
const { generateAuthenticationOptions } = require('@simplewebauthn/server');
const {
  getRpConfig,
  persistChallenge,
  generateDecoyCredentials,
} = require('./webauthnHelpers');
const { isSharedUid } = require('./sharedSessions');

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function resolveUidByEmail(email) {
  try {
    const userRecord = await getAuth().getUserByEmail(email);
    return userRecord.uid;
  } catch (e) {
    if (e && e.code === 'auth/user-not-found') {
      return null;
    }
    throw e;
  }
}

async function loadAllowCredentials(uid) {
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

// Public, unauthenticated endpoint that writes a challenge record on every
// request. Cap concurrency so a flood cannot scale writes (and cost) without
// bound — a global throughput ceiling with no per-IP/NAT trade-off.
exports.generateWebauthnAuthenticationOptions = onRequest({ region: 'europe-west1', maxInstances: 10 }, (req, res) => {
  return cors(req, res, async () => {
    try {
      if (req.method !== 'POST') {
        return res.status(405).json({ error: 'Method not allowed' });
      }

      const rawEmail = req.body && typeof req.body.email === 'string' ? req.body.email.trim() : '';
      const email = rawEmail ? rawEmail.toLowerCase() : null;

      if (email && !EMAIL_REGEX.test(email)) {
        return res.status(400).json({ error: 'Invalid email format' });
      }

      const { rpID } = getRpConfig();

      let uid = null;
      let allowCredentials = [];

      if (email) {
        uid = await resolveUidByEmail(email);
        // The guest user can carry an address (ppr/publicRoutes.js); its
        // passkeys sign nobody in, so it is answered as an unknown address
        if (isSharedUid(uid)) {
          uid = null;
        }
        if (uid) {
          allowCredentials = await loadAllowCredentials(uid);
        }
        // Do not disclose whether the email exists or has a passkey. An unknown
        // email, or a known one without credentials, would otherwise return an
        // empty allowCredentials while an enrolled one returns a populated list,
        // letting an attacker enumerate which addresses have passkeys. Return
        // stable, unpredictable decoy credentials so both responses look alike.
        if (allowCredentials.length === 0) {
          allowCredentials = generateDecoyCredentials(email);
        }
      }

      const options = await generateAuthenticationOptions({
        rpID,
        userVerification: 'preferred',
        allowCredentials,
      });

      const challengeKey = await persistChallenge({
        type: 'authentication',
        challenge: options.challenge,
        uid,
        email,
      });

      res.status(200).json({ options, challengeKey });
    } catch (error) {
      console.error('Error generating passkey authentication options:', error);
      res.status(500).json({ error: 'Failed to generate authentication options' });
    }
  });
});
