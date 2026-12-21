/**
 * Emulator run (FA4): the instance sessions where Firebase Authentication
 * is off (firebaseAuth: false), issued, used, rotated, signed out and
 * cleaned up through what functions/index.js exports, on the database
 * emulator: the real modules of the functions with the real Realtime
 * Database store (/sessions). Only these are replaced, before index.js
 * loads: the project config (lspl test with firebaseAuth: false, as lspl
 * will start), Firebase Authentication (an Auth that throws on every use
 * and records it: Identity Toolkit is off on such an instance) and the
 * central login (centralSignIn/testing/fakeLogin.js behind fetch).
 *
 * Run via: npm run test:rules  (starts the RTDB emulator, then runs this).
 *
 * Checks:
 *  - index.js exports the session mode's functions: cleanupExpiredSessions,
 *    no e-mail code and no passkey functions;
 *  - the real `auth` function signs a guest and a kiosk in with sessions
 *    (a wrong token signs no one in; static is refused); the sessions are
 *    let in on a real API route;
 *  - the central sign-ins of the real api function (the silent one with
 *    the pilot app's profile, and the sign-in token of the pilot app)
 *    issue personal sessions of the verified address; the profile is
 *    taken over into /profiles/<e-mail key>;
 *  - rotating the guest token (the real trigger) ends the guest sessions;
 *    kiosk and personal sessions still work; a guest session bound to the
 *    old token that the revocation did not remove (written after it) is
 *    refused all the same;
 *  - the real sign-out route ends its session alone;
 *  - the scheduled cleanup removes an expired session, not a live one;
 *  - Firebase Authentication is never used; no answer and no log line
 *    carries a token or a session key.
 */
'use strict';

const assert = require('assert');
const Module = require('module');
const path = require('path');

const FUNCTIONS = path.join(__dirname, '../../functions');
const fromFunctions = name => require(require.resolve(name, { paths: [FUNCTIONS] }));

const NAMESPACE = 'demo-session-issuing';
const EMULATOR_HOST = process.env.FIREBASE_DATABASE_EMULATOR_HOST;
const DAY = 24 * 60 * 60 * 1000;
const GUEST_TOKEN = 'guest-access-token-1';
const KIOSK_TOKEN = 'kiosk-access-token-1';
const PILOT_EMAIL = 'pilot@example.com';
const PILOT_KEY = 'pilot@example%2Ecom';

let failures = 0;
async function check(label, test) {
  try {
    await test();
    process.stdout.write(`  ✓ ${label}\n`);
  } catch (e) {
    failures++;
    console.error(`  ✗ ${label} — ${e.message}`);
  }
}

// Every line logged while the functions ran (firebase-functions/logger
// writes to the console), to look for tokens and keys.
const logged = [];
function captureConsole() {
  ['log', 'info', 'warn', 'error', 'debug'].forEach((level) => {
    const original = console[level].bind(console);
    console[level] = (...args) => {
      logged.push(args.map(arg => (typeof arg === 'string' ? arg : JSON.stringify(arg))).join(' '));
      if (level === 'error') {
        original(...args);
      }
    };
  });
}

// Puts `exports` in the require cache under the file `filename`, so that
// every require of it gets them.
function replaceModule(filename, exports) {
  const replaced = new Module(filename);
  replaced.filename = filename;
  replaced.loaded = true;
  replaced.exports = exports;
  require.cache[filename] = replaced;
}

async function loadRules(rulesConfig) {
  const { emulatorRulesFor } = require('./emulatorRules');
  const response = await fetch(`http://${EMULATOR_HOST}/.settings/rules.json?ns=${NAMESPACE}`, {
    method: 'PUT',
    headers: { Authorization: 'Bearer owner' },
    body: emulatorRulesFor(rulesConfig),
  });
  assert.strictEqual(response.status, 200, `loading the rules failed: ${await response.text()}`);
}

async function main() {
  assert.ok(EMULATOR_HOST, 'FIREBASE_DATABASE_EMULATOR_HOST is not set; run via npm run test:rules');
  const projects = require('../../projects');
  const { buildServerConfig } = require('../../tasks/generateServerConfig');
  const { loadVariant } = require('../../functions/movements/domain/testing/projectPolicies');
  const { createFakeLogin, REQUEST, PROFILE_SCOPE } = require('../../functions/centralSignIn/testing/fakeLogin');
  const { poisonedAuth, issueTestSession, personalRequest, leaksOf } = require('../../functions/api/http/testing/sessionAuth');
  const { listen } = require('../../functions/api/http/testing/listen');
  const { createRtdbSessionStore, PATH: SESSIONS } = require('../../functions/sessions/adapters/rtdbSessionStore');
  const { verifySession } = require('../../functions/sessions/application/verifySession');
  const { sessionKeyOf } = require('../../functions/sessions/domain/sessionToken');
  const express = fromFunctions('express');

  const config = { ...buildServerConfig('lspl', projects.load('lspl'), 'test'), firebaseAuth: false };
  await loadRules(loadVariant('lsze').rulesConfig);

  // What index.js must not see as it is: the project config, Firebase
  // Authentication, the central login
  const poisoned = poisonedAuth();
  const actualConfig = require('../../functions/projectConfig');
  replaceModule(require.resolve('../../functions/projectConfig'), {
    ...actualConfig,
    loadProjectConfig: () => config,
    readDeployedFeatures: () => ({ movementDetectionEnabled: false, firebaseAuth: false }),
    runtimeProjectId: () => config.firebaseProjectId,
  });
  replaceModule(require.resolve('firebase-admin/auth', { paths: [FUNCTIONS] }), { getAuth: (...args) => poisoned.auth(...args) });
  const login = createFakeLogin({ signInConfig: config.centralSignIn, loginConfig: config.centralLogin });
  login.scope = `openid ${PROFILE_SCOPE}`;
  const realFetch = global.fetch;
  global.fetch = async (resource, init) => {
    const url = String(resource instanceof Request ? resource.url : resource);
    if (url.startsWith('http://127.0.0.1:') || url.startsWith(`http://${EMULATOR_HOST}`)) {
      return realFetch(resource, init);
    }
    const answer = await login.fetchImpl(url, init);
    if (answer === null) {
      throw new Error(`no network in this run: ${new URL(url).host}`);
    }
    return answer;
  };

  // index.js initializes the default app for this instance
  process.env.RTDB_INSTANCE = NAMESPACE;
  process.env.GCLOUD_PROJECT = config.firebaseProjectId;
  captureConsole();
  const exported = require('../../functions/index');
  const { getDatabase } = fromFunctions('firebase-admin/database');
  const db = getDatabase();
  const read = async p => (await db.ref(p).once('value')).val();
  await db.ref().set(null);
  await db.ref('settings').set({ guestAccessToken: GUEST_TOKEN, kioskAccessToken: KIOSK_TOKEN });
  await db.ref(`profiles/${PILOT_KEY}`).set({ memberNr: '42' });
  const store = createRtdbSessionStore({ db: () => db });
  const verified = token => verifySession({ store, now: Date.now, token });

  const serve = (handler) => {
    const app = express();
    app.use(express.json());
    app.use((req, res) => handler(req, res));
    return listen(app);
  };
  const apiServer = await serve(exported.api);
  const authServer = await serve(exported.auth);
  const answers = [];
  const send = async (server, method, url, { token, body } = {}) => {
    const response = await server.request(url, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(5000),
    });
    const text = await response.text();
    answers.push(text);
    let json = null;
    try {
      json = JSON.parse(text);
    } catch (e) {
      json = null;
    }
    return { status: response.status, body: json, text };
  };
  const expectStatus = (answer, status) => assert.strictEqual(answer.status, status,
    `expected ${status}, got ${answer.status} ${answer.text.slice(0, 300)}`);
  // Whether a real API route lets the session in
  const signedIn = async token => (await send(apiServer, 'GET', '/api/users/me/session', { token })).status === 200;

  const tokens = {};
  process.stdout.write('issuing instance sessions (lspl, firebaseAuth: false)\n');

  await check('index.js exports the session mode\'s functions', async () => {
    assert.strictEqual(typeof exported.cleanupExpiredSessions, 'function', 'no cleanupExpiredSessions');
    const firebaseOnly = ['generateSignInCode', 'verifySignInCode', 'cleanupExpiredSignInCodes',
      'generateWebauthnRegistrationOptions', 'verifyWebauthnRegistration', 'generateWebauthnAuthenticationOptions',
      'verifyWebauthnAuthentication', 'removeWebauthnCredential', 'cleanupExpiredWebauthnChallenges'];
    assert.deepStrictEqual(firebaseOnly.filter(name => name in exported), []);
  });

  await check('the auth function signs a guest and a kiosk in with sessions', async () => {
    const guest = await send(authServer, 'POST', '/', { body: { mode: 'guest_token', token: GUEST_TOKEN } });
    const kiosk = await send(authServer, 'POST', '/', { body: { mode: 'kiosk_token', token: KIOSK_TOKEN } });
    expectStatus(guest, 200);
    expectStatus(kiosk, 200);
    assert.strictEqual(guest.body.kind, 'guest');
    assert.strictEqual(kiosk.body.kind, 'kiosk');
    assert.ok(!('token' in guest.body), 'the answer has a token key');
    tokens.guest = guest.body.sessionToken;
    tokens.kiosk = kiosk.body.sessionToken;
    assert.ok(await read(`${SESSIONS}/${sessionKeyOf(tokens.guest)}`), 'the guest session was not stored');
    assert.strictEqual((await verified(tokens.kiosk)).kind, 'kiosk');
  });

  await check('a wrong guest token signs no one in; static is refused (400)', async () => {
    const before = Object.keys((await read(SESSIONS)) || {}).length;
    const wrong = await send(authServer, 'POST', '/', { body: { mode: 'guest_token', token: KIOSK_TOKEN } });
    assert.ok(!(wrong.body && wrong.body.sessionToken), 'a wrong token got a session');
    expectStatus(await send(authServer, 'POST', '/', { body: { mode: 'static', username: 'a', password: 'b' } }), 400);
    assert.strictEqual(Object.keys((await read(SESSIONS)) || {}).length, before);
  });

  await check('the guest and kiosk sessions are let in on a real API route', async () => {
    assert.ok(await signedIn(tokens.guest), 'guest refused');
    assert.ok(await signedIn(tokens.kiosk), 'kiosk refused');
  });

  await check('the silent central sign-in issues a personal session and takes the profile over', async () => {
    const answer = await send(apiServer, 'POST', '/api/auth/central', { body: REQUEST });
    expectStatus(answer, 200);
    assert.deepStrictEqual(Object.keys(answer.body).sort(), ['absoluteExpiresAt', 'expiresAt', 'kind', 'sessionToken']);
    tokens.pilot = answer.body.sessionToken;
    const view = await verified(tokens.pilot);
    assert.strictEqual(view.kind, 'personal');
    assert.strictEqual(view.email, PILOT_EMAIL);
    const profile = await read(`profiles/${PILOT_KEY}`);
    assert.strictEqual(profile.firstname, 'Roland');
    assert.strictEqual(profile.memberNr, '42');
    assert.ok(await signedIn(tokens.pilot), 'the personal session is refused');
  });

  await check('the sign-in token of the pilot app issues a personal session, once', async () => {
    const token = login.signInToken();
    const answer = await send(apiServer, 'POST', '/api/auth/central/token', { body: { token } });
    expectStatus(answer, 200);
    tokens.pilotApp = answer.body.sessionToken;
    assert.strictEqual((await verified(tokens.pilotApp)).email, PILOT_EMAIL);
    expectStatus(await send(apiServer, 'POST', '/api/auth/central/token', { body: { token } }), 401);
  });

  await check('rotating the guest token ends the guest sessions; kiosk and personal ones stay', async () => {
    await db.ref('settings/guestAccessToken').set('guest-access-token-2');
    await exported.revokeGuestSessionsOnTokenRotation.run({
      data: { before: { val: () => GUEST_TOKEN }, after: { val: () => 'guest-access-token-2' } },
    });
    assert.strictEqual(await signedIn(tokens.guest), false, 'the guest session still works');
    assert.ok(await signedIn(tokens.kiosk), 'the kiosk session was ended');
    assert.ok(await signedIn(tokens.pilot), 'the personal session was ended');
    const again = await send(authServer, 'POST', '/', { body: { mode: 'guest_token', token: GUEST_TOKEN } });
    assert.ok(!(again.body && again.body.sessionToken), 'the old guest token still signs in');
  });

  await check('a guest session of the old token written after the revocation is refused', async () => {
    // A sign-in that checked the old token before the rotation and wrote
    // its session after the revocation listed the guest sessions
    const { grantOf } = require('../../functions/sessions/domain/sessionToken');
    const late = (await issueTestSession({
      store, now: Date.now, request: { kind: 'guest', grant: grantOf(GUEST_TOKEN) },
    })).token;
    assert.ok(await read(`${SESSIONS}/${sessionKeyOf(late)}`), 'the late session was not stored');
    assert.strictEqual(await signedIn(late), false, 'the late guest session works');
    const current = await send(authServer, 'POST', '/', { body: { mode: 'guest_token', token: 'guest-access-token-2' } });
    expectStatus(current, 200);
    assert.ok(await signedIn(current.body.sessionToken), 'the new guest token signs no one in');
  });

  await check('the sign-out route ends its session alone', async () => {
    const answer = await send(apiServer, 'POST', '/api/auth/session/sign-out', { token: tokens.pilot });
    expectStatus(answer, 204);
    assert.strictEqual(await signedIn(tokens.pilot), false, 'the signed-out session still works');
    assert.strictEqual(await read(`${SESSIONS}/${sessionKeyOf(tokens.pilot)}`), null);
    assert.ok(await signedIn(tokens.pilotApp), 'another session of the pilot was ended');
    expectStatus(await send(apiServer, 'POST', '/api/auth/session/sign-out', { token: tokens.pilot }), 204);
  });

  await check('the scheduled cleanup removes an expired session, not a live one', async () => {
    const expired = (await issueTestSession({ store, now: () => Date.now() - 31 * DAY, request: personalRequest() })).token;
    assert.ok(await read(`${SESSIONS}/${sessionKeyOf(expired)}`), 'the expired session was not stored');
    await exported.cleanupExpiredSessions.run({ scheduleTime: new Date().toISOString() });
    assert.strictEqual(await read(`${SESSIONS}/${sessionKeyOf(expired)}`), null);
    assert.ok(await signedIn(tokens.kiosk), 'a live session was removed');
  });

  await check('Firebase Authentication was never used', async () => {
    assert.deepStrictEqual(poisoned.touched, []);
  });

  await check('no answer and no log line carries a token or a session key', async () => {
    const leaks = Object.values(tokens).filter(Boolean).flatMap(token => leaksOf(token, [
      ...logged, ...answers.filter(text => !text.includes(token) || !text.includes('sessionToken')),
    ]));
    assert.deepStrictEqual(leaks, []);
    const keysLogged = logged.filter(line => Object.values(tokens).filter(Boolean).some(token => line.includes(sessionKeyOf(token))));
    assert.deepStrictEqual(keysLogged, []);
  });

  await apiServer.close();
  await authServer.close();
  global.fetch = realFetch;
  const { getApps, deleteApp } = fromFunctions('firebase-admin/app');
  await Promise.all(getApps().map(app => deleteApp(app)));
}

// A handler that fails outside its request (e.g. today's auth function
// with an Auth that throws) is a failure, not the end of the run.
process.on('unhandledRejection', (e) => {
  failures++;
  console.error(`  ✗ unhandled rejection — ${e && e.message}`);
});

main().then(() => {
  if (failures > 0) {
    console.error(`\n${failures} session issuing assertion(s) failed`);
    process.exit(1);
  }
  console.error('\nAll session issuing assertions passed');
  process.exit(0);
}).catch((e) => {
  console.error(e);
  process.exit(1);
});
