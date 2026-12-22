/**
 * Emulator run (FA3): the API's authentication with instance sessions
 * (firebaseAuth: false, functions/api/http/authMode.js) on the database
 * emulator, end to end: sessions issued with functions/sessions into the
 * real Realtime Database store (/sessions), real routes through the real
 * middlewares (appAuth of functions/movements, functions/settings,
 * functions/account; createFbAuth of functions/api/fbAuth.js for the
 * legacy routes of the API keys and of PPR), an Auth that throws on every
 * use (Identity Toolkit is off on such an instance).
 *
 * Run via: npm run test:rules  (starts the RTDB emulator, then runs this).
 *
 * Checks:
 *  - a personal session records a departure (owned by its verified
 *    e-mail) and reads it back; it cannot change another pilot's;
 *  - an admin by /admins/<emailKey> passes the admin checks of appAuth
 *    (settings) and fbAdminAuth (API keys, PPR settings); a pilot does
 *    not; the pilot lists its own PPR requests, guest and kiosk may not;
 *  - the guest and kiosk sessions get their session flags, and are kept
 *    off the routes closed to shared sessions;
 *  - a revoked or expired session and a Firebase ID token are refused
 *    (401); an expired session is removed; a use writes the last use;
 *  - Firebase Authentication is never used; no answer and no log line
 *    carries a token, a session key, an address or its e-mail key.
 */
'use strict';

const assert = require('assert');
const path = require('path');

const fromFunctions = name => require(require.resolve(name, { paths: [path.join(__dirname, '../../functions')] }));
const express = fromFunctions('express');
const { initializeApp, deleteApp } = fromFunctions('firebase-admin/app');
const { getDatabase } = fromFunctions('firebase-admin/database');

const { emulatorRulesFor } = require('./emulatorRules');
const { loadVariant } = require('../../functions/movements/domain/testing/projectPolicies');
const { departureInput, stored } = require('../../functions/movements/domain/testing/movementCases');
const { registerMovementRoutes } = require('../../functions/movements');
const { registerSettingsRoutes } = require('../../functions/settings');
const { registerAccountRoutes } = require('../../functions/account');
const { registerApiKeyRoutes } = require('../../functions/api/apiKeys');
const { createFbAuth } = require('../../functions/api/fbAuth');
const { AUTH_MODES } = require('../../functions/api/http/authMode');
const { createPprRouter } = require('../../functions/ppr/routes');
const { createRtdbSessionStore, PATH: SESSIONS } = require('../../functions/sessions/adapters/rtdbSessionStore');
const { revokeSession } = require('../../functions/sessions/application/revokeSession');
const { sessionKeyOf } = require('../../functions/sessions/domain/sessionToken');
const { listen } = require('../../functions/api/http/testing/listen');
const {
  PERSONAL_EMAIL, ADMIN_EMAIL, ADMIN_KEY, FIREBASE_ID_TOKEN, GUEST_REQUEST, KIOSK_REQUEST,
  SHARED_TOKEN_SETTINGS, poisonedAuth, issueTestSession, personalRequest, leaksOf,
} = require('../../functions/api/http/testing/sessionAuth');

const NAMESPACE = 'demo-session-auth';
const EMULATOR_HOST = process.env.FIREBASE_DATABASE_EMULATOR_HOST;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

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

async function loadRules(rulesConfig) {
  const response = await fetch(`http://${EMULATOR_HOST}/.settings/rules.json?ns=${NAMESPACE}`, {
    method: 'PUT',
    headers: { Authorization: 'Bearer owner' },
    body: emulatorRulesFor(rulesConfig),
  });
  assert.strictEqual(response.status, 200, `loading the rules failed: ${await response.text()}`);
}

// Every line logged while the API ran (firebase-functions/logger writes
// to the console as well), to look for tokens and keys.
const logged = [];
function captureConsole() {
  ['log', 'info', 'warn', 'error', 'debug'].forEach((level) => {
    const original = console[level].bind(console);
    console[level] = (...args) => {
      logged.push(args.map(arg => (typeof arg === 'string' ? arg : JSON.stringify(arg))).join(' '));
      if (level === 'error' || level === 'warn') {
        original(...args);
      }
    };
  });
}

async function main() {
  assert.ok(EMULATOR_HOST, 'FIREBASE_DATABASE_EMULATOR_HOST is not set; run via npm run test:rules');
  const credential = { getAccessToken: async () => ({ access_token: 'owner', expires_in: 3600 }) };
  // The default app: the PPR adapters read the database with getDatabase()
  const app = initializeApp({
    projectId: NAMESPACE,
    databaseURL: `https://${NAMESPACE}.firebaseio.com`,
    credential,
  });
  const db = getDatabase(app);
  const { rulesConfig, serverConfig, policy } = loadVariant('lsze');
  const config = { ...serverConfig, firebaseAuth: false };
  await loadRules(rulesConfig);

  const read = async p => (await db.ref(p).once('value')).val();
  await db.ref().set(null);
  await db.ref('admins').set({ [ADMIN_KEY]: true });
  // The access tokens the guest and kiosk sessions are bound to
  await db.ref('settings').set(SHARED_TOKEN_SETTINGS);
  await db.ref('departures/other1').set(stored('departure', policy, { createdBy: 'other@example.com' }));

  const store = createRtdbSessionStore({ db: () => db });
  const issue = (request, now = Date.now) => issueTestSession({ store, now, request });
  const tokens = {
    pilot: (await issue(personalRequest(PERSONAL_EMAIL))).token,
    admin: (await issue(personalRequest(ADMIN_EMAIL))).token,
    guest: (await issue(GUEST_REQUEST)).token,
    kiosk: (await issue(KIOSK_REQUEST)).token,
  };

  const poisoned = poisonedAuth();
  const options = { auth: poisoned.auth, db: () => db, authMode: AUTH_MODES.SESSION, sessions: store, now: Date.now };
  const legacyAuth = createFbAuth(options);
  const api = express();
  api.use(express.json());
  registerMovementRoutes(api, config, options);
  registerSettingsRoutes(api, options);
  registerAccountRoutes(api, config, options);
  registerApiKeyRoutes(api, { availableScopes: ['reports:airstat'], auth: legacyAuth.fbAdminAuth, db: () => db });
  api.use('/ppr', createPprRouter(legacyAuth));
  const server = await listen(api);
  const answers = [];
  const send = async (method, url, token, body) => {
    const response = await server.request(url, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    answers.push(text);
    let json;
    try {
      json = JSON.parse(text);
    } catch (e) {
      json = text;
    }
    return { status: response.status, body: json };
  };
  const expectStatus = (answer, status) => assert.strictEqual(answer.status, status,
    `expected ${status}, got ${answer.status} ${JSON.stringify(answer.body).slice(0, 300)}`);

  captureConsole();
  process.stdout.write('authentication with instance sessions (lsze, firebaseAuth: false)\n');

  await check('a personal session records a departure, owned by its e-mail, and reads it back', async () => {
    const created = await send('POST', '/api/app/movements/departures', tokens.pilot, departureInput(policy));
    expectStatus(created, 201);
    const { key } = created.body;
    assert.strictEqual((await read(`departures/${key}`)).createdBy, PERSONAL_EMAIL);
    const readBack = await send('GET', `/api/app/movements/departures/${key}`, tokens.pilot);
    expectStatus(readBack, 200);
    assert.strictEqual(readBack.body.movement.immatriculation, 'HBABC');
  });

  await check('a personal session cannot change another pilot\'s departure (403, unchanged)', async () => {
    expectStatus(await send('PATCH', '/api/app/movements/departures/other1', tokens.pilot, { remarks: 'x' }), 403);
    assert.strictEqual((await read('departures/other1')).remarks, undefined);
  });

  await check('an admin by /admins/<emailKey> passes appAuth\'s admin check, a pilot does not', async () => {
    expectStatus(await send('GET', '/settings/read-access', tokens.admin), 200);
    const pilot = await send('GET', '/settings/read-access', tokens.pilot);
    expectStatus(pilot, 403);
    assert.strictEqual(pilot.body.error.details.reason, 'admin-required');
  });

  await check('an admin writes an admin-only setting', async () => {
    expectStatus(await send('PUT', '/settings/read-access/flugleiter%40example.com', tokens.admin), 200);
    assert.strictEqual(await read('settings/readAccess/flugleiter@example%2Ecom'), true);
  });

  await check('the session flags of a personal session come from its e-mail key', async () => {
    await db.ref(`logins/${ADMIN_KEY}`).set({ admin: true });
    const answer = await send('GET', '/users/me/session', tokens.admin);
    expectStatus(answer, 200);
    assert.strictEqual(answer.body.session.admin, true);
  });

  await check('fbAdminAuth lets the admin by the e-mail key list the API keys, not the pilot', async () => {
    const admin = await send('GET', '/v1/api-keys', tokens.admin);
    expectStatus(admin, 200);
    assert.ok(Array.isArray(admin.body.keys), `no list of keys: ${JSON.stringify(admin.body).slice(0, 200)}`);
    expectStatus(await send('GET', '/v1/api-keys', tokens.pilot), 403);
  });

  await check('fbAdminAuth lets the admin read the PPR settings, not the pilot', async () => {
    expectStatus(await send('GET', '/ppr/settings', tokens.admin), 200);
    expectStatus(await send('GET', '/ppr/settings', tokens.pilot), 403);
  });

  await check('fbAuthExcludingShared: the pilot lists its PPR requests, guest and kiosk do not', async () => {
    await db.ref('pprRequests/-Nx1').set({ email: PERSONAL_EMAIL, createdBy: PERSONAL_EMAIL, status: 'pending' });
    await db.ref('pprRequests/-Nx2').set({ email: 'other@example.com', createdBy: 'other@example.com', status: 'pending' });
    const pilot = await send('GET', '/ppr/requests', tokens.pilot);
    expectStatus(pilot, 200);
    const emails = JSON.stringify(pilot.body);
    assert.ok(emails.includes(PERSONAL_EMAIL) && !emails.includes('other@example.com'), `not the pilot's own: ${emails.slice(0, 300)}`);
    expectStatus(await send('GET', '/ppr/requests', tokens.guest), 403);
    expectStatus(await send('GET', '/ppr/requests', tokens.kiosk), 403);
  });

  await check('the guest and kiosk sessions get their session flags, not a profile', async () => {
    for (const who of ['guest', 'kiosk']) {
      expectStatus(await send('GET', '/users/me/session', tokens[who]), 200);
      const profile = await send('GET', '/users/me/profile', tokens[who]);
      expectStatus(profile, 403);
      assert.strictEqual(profile.body.error.details.reason, 'shared-session');
    }
  });

  await check('the session tells the web app its identity from the store (FA5)', async () => {
    const admin = await send('GET', '/users/me/session', tokens.admin);
    expectStatus(admin, 200);
    const { identity } = admin.body;
    assert.deepStrictEqual(
      { uid: identity.uid, email: identity.email, emailVerified: identity.emailVerified, kind: identity.kind },
      { uid: ADMIN_KEY, email: ADMIN_EMAIL, emailVerified: true, kind: 'personal' },
    );
    assert.ok(identity.expiresAt > Date.now() && identity.absoluteExpiresAt >= identity.expiresAt,
      `not the session's times: ${identity.expiresAt}, ${identity.absoluteExpiresAt}`);
    for (const who of ['guest', 'kiosk']) {
      const shared = await send('GET', '/users/me/session', tokens[who]);
      expectStatus(shared, 200);
      assert.deepStrictEqual(
        [shared.body.identity.uid, shared.body.identity.email, shared.body.identity.kind],
        [who, null, who],
      );
    }
  });

  await check('a revoked session is refused (401)', async () => {
    const { token } = await issue(personalRequest(ADMIN_EMAIL));
    expectStatus(await send('GET', '/users/me/session', token), 200);
    await revokeSession({ store, token });
    expectStatus(await send('GET', '/users/me/session', token), 401);
    expectStatus(await send('GET', '/v1/api-keys', token), 401);
  });

  await check('an expired session is refused (401) and removed', async () => {
    const { token } = await issue(personalRequest(ADMIN_EMAIL), () => Date.now() - 31 * DAY);
    assert.ok(await read(`${SESSIONS}/${sessionKeyOf(token)}`), 'the session was not stored');
    expectStatus(await send('GET', '/settings/read-access', token), 401);
    assert.strictEqual(await read(`${SESSIONS}/${sessionKeyOf(token)}`), null);
  });

  await check('a session idle for two hours is let in and its last use written', async () => {
    const { token } = await issue(personalRequest(PERSONAL_EMAIL), () => Date.now() - 2 * HOUR);
    const before = await read(`${SESSIONS}/${sessionKeyOf(token)}`);
    expectStatus(await send('GET', '/users/me/session', token), 200);
    const after = await read(`${SESSIONS}/${sessionKeyOf(token)}`);
    assert.ok(after.lastUsedAt > before.lastUsedAt, 'the last use was not written');
  });

  await check('a Firebase ID token is refused (401)', async () => {
    expectStatus(await send('GET', '/users/me/session', FIREBASE_ID_TOKEN), 401);
    expectStatus(await send('POST', '/api/app/movements/departures', FIREBASE_ID_TOKEN, departureInput(policy)), 401);
    expectStatus(await send('GET', '/v1/api-keys', FIREBASE_ID_TOKEN), 401);
    expectStatus(await send('GET', '/ppr/requests', FIREBASE_ID_TOKEN), 401);
  });

  await check('Firebase Authentication was never used', async () => {
    assert.deepStrictEqual(poisoned.touched, []);
  });

  await check('no answer and no log line carries a token or a session key', async () => {
    const leaks = Object.values(tokens).flatMap(token => leaksOf(token, [...answers, ...logged]));
    assert.deepStrictEqual(leaks, []);
  });

  await check('no log line names a session\'s address or its e-mail key', async () => {
    const named = logged.filter(line => [PERSONAL_EMAIL, ADMIN_EMAIL].some(email => (
      line.includes(email) || line.includes(email.replace(/\./g, '%2E'))
    )));
    assert.deepStrictEqual(named, []);
  });

  await server.close();
  await deleteApp(app);
}

main().then(() => {
  if (failures > 0) {
    console.error(`\n${failures} session authentication assertion(s) failed`);
    process.exit(1);
  }
  console.error('\nAll session authentication assertions passed');
  process.exit(0);
}).catch((e) => {
  console.error(e);
  process.exit(1);
});
