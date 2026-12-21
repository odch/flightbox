'use strict';

// Test helper (specs and test/rules only, never required by deployed
// code): what the specs of the authentication with instance sessions
// (firebaseAuth: false, see projects/Configuration.md) share. Only Node's
// own modules and functions/ code, no jest: the emulator scripts of
// test/rules load it too.

const crypto = require('crypto');
const { issueSession } = require('../../../sessions/application/issueSession');
const { isWellFormedToken, sessionKeyOf, grantOf } = require('../../../sessions/domain/sessionToken');

const PERSONAL_EMAIL = 'pilot@example.com';
// emailKey(PERSONAL_EMAIL) (functions/settings/domain/emailKey.js)
const PERSONAL_KEY = 'pilot@example%2Ecom';
const ADMIN_EMAIL = 'admin@example.com';
const ADMIN_KEY = 'admin@example%2Ecom';
const SUB = 'b3c1d0e2-5f6a-4b7c-8d9e-0f1a2b3c4d5e';

// A Firebase ID token as the web app sends one today: a JWT. Under
// firebaseAuth: false it must be refused without asking Firebase.
const FIREBASE_ID_TOKEN = [
  'eyJhbGciOiJSUzI1NiIsImtpZCI6ImFiYzEyMyIsInR5cCI6IkpXVCJ9',
  'eyJpc3MiOiJodHRwczovL3NlY3VyZXRva2VuLmdvb2dsZS5jb20vbHNwbC10ZXN0IiwiYXVkIjoibHNwbC10ZXN0Iiwic3ViIjoidTEifQ',
  'c2lnbmF0dXJl',
].join('.');

/**
 * An Admin SDK Auth that must never be used: `auth` is the getter the
 * modules take (like getAuth); calling it, or any method of what it gives,
 * is recorded in `touched` and throws. A spec asserts `touched` is empty.
 */
function poisonedAuth() {
  const touched = [];
  const fail = (what) => {
    touched.push(what);
    throw new Error(`Firebase Authentication used under firebaseAuth: false (${what})`);
  };
  const instance = new Proxy({}, {
    get: (target, property) => {
      if (property === 'then' || typeof property === 'symbol') {
        return undefined;
      }
      return () => fail(`auth().${String(property)}`);
    },
  });
  const auth = () => {
    touched.push('getAuth');
    return instance;
  };
  return { auth, touched };
}

/**
 * Issues a real session (functions/sessions issueSession) into `store`:
 * resolves to {token, session}. `request`: {kind, email?, sub?, grant?}.
 */
function issueTestSession({ store, now, request }) {
  return issueSession({ store, now, randomBytes: size => crypto.randomBytes(size), request });
}

const personalRequest = (email = PERSONAL_EMAIL) => ({ kind: 'personal', email, sub: SUB });
// The access tokens of the guest and kiosk sign-ins: a shared session is
// live only while its kind's token is the one it was issued with (its
// grant). A store of the specs knows them: the memory store as
// accessTokens, a database as /settings (SHARED_TOKEN_SETTINGS).
const SHARED_ACCESS_TOKENS = Object.freeze({ guest: 'spec-guest-access-token', kiosk: 'spec-kiosk-access-token' });
const SHARED_TOKEN_SETTINGS = Object.freeze({
  guestAccessToken: SHARED_ACCESS_TOKENS.guest,
  kioskAccessToken: SHARED_ACCESS_TOKENS.kiosk,
});
const GUEST_REQUEST = Object.freeze({ kind: 'guest', grant: grantOf(SHARED_ACCESS_TOKENS.guest) });
const KIOSK_REQUEST = Object.freeze({ kind: 'kiosk', grant: grantOf(SHARED_ACCESS_TOKENS.kiosk) });

/**
 * The secrets of `token` as they could leak: the token and its session
 * key. `texts` (log lines, answer bodies): those that contain one.
 */
function leaksOf(token, texts) {
  const secrets = isWellFormedToken(token) ? [token, sessionKeyOf(token)] : [token];
  return texts.filter(text => secrets.some(secret => String(text).includes(secret)));
}

// Every argument of every call of the given jest mocks, as text
const loggedTexts = (...mocks) => mocks.flatMap(mock => mock.mock.calls.map(args => JSON.stringify(args)));

module.exports = {
  PERSONAL_EMAIL,
  PERSONAL_KEY,
  ADMIN_EMAIL,
  ADMIN_KEY,
  SUB,
  FIREBASE_ID_TOKEN,
  SHARED_ACCESS_TOKENS,
  SHARED_TOKEN_SETTINGS,
  GUEST_REQUEST,
  KIOSK_REQUEST,
  poisonedAuth,
  issueTestSession,
  personalRequest,
  leaksOf,
  loggedTexts,
};
