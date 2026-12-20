/**
 * Emulator test: movement writes through the app API (functions/movements)
 * against the built database rules of lsze.
 *
 * Run via: npm run test:rules  (starts the RTDB emulator, then runs this).
 *
 * Since PR I3b-3 the API writes movements with the Admin SDK, as the
 * server: the movement domain and the use case decide, the database rules
 * are no longer asked (PR I3c locks .write of the movement nodes). This
 * checks, with the real RTDB adapter:
 *  - the routes store what the web client stores today, for pilots, guest,
 *    kiosk and admins, and refuse what the domain refuses (nothing
 *    changes);
 *  - the API sends no REST request as the caller (auth_variable_override);
 *  - the API does not depend on the rules: with .write of the movement
 *    nodes locked it still writes, and a write its (lax) policy accepts is
 *    stored although the rules would refuse it to the caller;
 *  - an update of a movement deleted meanwhile answers 404 and re-creates
 *    nothing.
 * Every write the rules reject is rejected by the API as well:
 * movementApiWriteParity.rules.js, on every deployed variant.
 * Only ID token verification is faked (tokens are "token-<uid>").
 */
'use strict';

const assert = require('assert');
const path = require('path');

// The same module instances the functions code uses (firebase-admin is a
// dependency of functions/ only).
const fromFunctions = name => require(require.resolve(name, { paths: [path.join(__dirname, '../../functions')] }));
const express = fromFunctions('express');
const { initializeApp, deleteApp } = fromFunctions('firebase-admin/app');
const { getDatabase } = fromFunctions('firebase-admin/database');

const { emulatorRulesFor } = require('./emulatorRules');
const { loadVariant } = require('../../functions/movements/domain/testing/projectPolicies');
const { departureInput, arrivalInput, stored } = require('../../functions/movements/domain/testing/movementCases');
const { toOrderKey } = require('../../functions/movements/domain/orderKey');
const { prepareWrite } = require('../../functions/movements/domain/prepareWrite');
const { registerMovementRoutes } = require('../../functions/movements');
const { createRtdbMovementRepository } = require('../../functions/movements/adapters/rtdbMovementRepository');
// The rules' verdict for a client: REST as the caller (callerRest.js).
const { RulesRejectedError, createCallerRestClient } = require('./callerRest');
const { authOverrideFor } = require('./authOverride');
const { listen } = require('../../functions/api/http/testing/listen');

const NAMESPACE = 'demo-movement-api';
const EMULATOR_HOST = process.env.FIREBASE_DATABASE_EMULATOR_HOST;

const EMAILS = {
  'pilot-uid': 'pilot@example.com',
  'other-uid': 'other@example.com',
  'admin-uid': 'admin@example.com',
  'stale-admin-uid': 'stale@example.com',
};
// Another account carrying the pilot's address without having proven it
const UNVERIFIED_EMAILS = { 'copy-uid': 'pilot@example.com' };
const ADMINS = { 'admin-uid': true, 'admin2-uid': true, 'stale-admin-uid': false };
// Logins with an e-mail signed in with an e-mail code: the address is
// verified, as the rules require of an owner where logins are personal.
const ACTORS = {
  pilot: { uid: 'pilot-uid', email: EMAILS['pilot-uid'], emailVerified: true, isAdmin: false },
  // Another account with the pilot's address unverified
  unverifiedPilot: { uid: 'copy-uid', email: EMAILS['pilot-uid'], emailVerified: false, isAdmin: false },
  guest: { uid: 'guest', email: null, isAdmin: false },
  kiosk: { uid: 'kiosk', email: null, isAdmin: false },
  admin: { uid: 'admin-uid', email: EMAILS['admin-uid'], emailVerified: true, isAdmin: true },
  adminWithoutEmail: { uid: 'admin2-uid', email: null, isAdmin: true },
  staleAdmin: { uid: 'stale-admin-uid', email: EMAILS['stale-admin-uid'], emailVerified: true, isAdmin: false },
};

const fakeAuth = () => ({
  verifyIdToken: async token => {
    const uid = token.replace(/^token-/, '');
    if (UNVERIFIED_EMAILS[uid]) {
      return { uid, email: UNVERIFIED_EMAILS[uid], email_verified: false };
    }
    return EMAILS[uid] ? { uid, email: EMAILS[uid], email_verified: true } : { uid };
  },
});

let failures = 0;
// A check of the API: it must send no request as the caller.
async function check(label, test) {
  await probe(label, () => withoutCallerRequests(test));
}

// A check that asks the rules as the caller itself.
async function probe(label, test) {
  try {
    await test();
    console.log(`  ✓ ${label}`);
  } catch (e) {
    failures++;
    console.error(`  ✗ ${label} — ${e.message}`);
  }
}

async function rejectedByRules(promise) {
  const error = await promise.then(() => null, e => e);
  assert.ok(error instanceof RulesRejectedError, `expected a rules rejection, got ${error ? error.stack : 'success'}`);
}

async function loadRules(rulesConfig, { lockMovementWrites = false } = {}) {
  const rules = JSON.parse(emulatorRulesFor(rulesConfig));
  if (lockMovementWrites) {
    // As PR I3c will: no client writes a movement any more.
    rules.rules.departures.$departure_id['.write'] = false;
    rules.rules.arrivals.$arrival_id['.write'] = false;
  }
  const response = await fetch(`http://${EMULATOR_HOST}/.settings/rules.json?ns=${NAMESPACE}`, {
    method: 'PUT',
    headers: { Authorization: 'Bearer owner' },
    body: JSON.stringify(rules),
  });
  assert.strictEqual(response.status, 200, `loading the rules failed: ${await response.text()}`);
}

// Every request this process sends to the emulator as a caller
// (auth_variable_override): the API under test must send none.
const callerRequests = [];
const fetchOfProcess = globalThis.fetch;
globalThis.fetch = (resource, ...rest) => {
  const url = String(resource && resource.url ? resource.url : resource);
  if (url.includes(EMULATOR_HOST) && url.includes('auth_variable_override')) {
    callerRequests.push(url.split('?')[0]);
  }
  return fetchOfProcess(resource, ...rest);
};

async function withoutCallerRequests(run) {
  const before = callerRequests.length;
  await run();
  assert.deepStrictEqual(callerRequests.slice(before), [], 'the API sent REST requests as the caller');
}

// Captures what the functions logger writes to stderr while `run` runs.
async function captureStderr(run) {
  const lines = [];
  const write = process.stderr.write;
  process.stderr.write = (chunk, ...rest) => {
    lines.push(String(chunk));
    return write.call(process.stderr, chunk, ...rest);
  };
  try {
    await run();
  } finally {
    process.stderr.write = write;
  }
  return lines.join('');
}

function client(server) {
  return (method, path, uid, body) => server.request(path, {
    method,
    headers: { Authorization: `Bearer token-${uid}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function expectStatus(response, status) {
  const body = await response.json();
  assert.strictEqual(response.status, status, `expected ${status}, got ${response.status} ${JSON.stringify(body)}`);
  return body;
}

async function main() {
  assert.ok(EMULATOR_HOST, 'FIREBASE_DATABASE_EMULATOR_HOST is not set; run via npm run test:rules');
  // A stub credential: against the emulator nothing needs a Google token.
  const credential = { getAccessToken: async () => ({ access_token: 'owner', expires_in: 3600 }) };
  const app = initializeApp({
    projectId: NAMESPACE,
    databaseURL: `https://${NAMESPACE}.firebaseio.com`,
    credential,
  }, 'movement-api');
  const db = getDatabase(app);
  const { rulesConfig, serverConfig, policy } = loadVariant('lsze');
  await loadRules(rulesConfig);

  const read = async path => (await db.ref(path).once('value')).val();
  const seed = async () => {
    await db.ref().set(null);
    await db.ref('admins').set(ADMINS);
    await db.ref('departures/pilot1').set(stored('departure', policy, { createdBy: EMAILS['pilot-uid'] }));
    await db.ref('departures/other1').set(stored('departure', policy, { createdBy: EMAILS['other-uid'] }));
    await db.ref('departures/ownerless1').set(stored('departure', policy));
    await db.ref('arrivals/pilot1').set(stored('arrival', policy, { createdBy: EMAILS['pilot-uid'] }));
  };

  const appOptions = { auth: fakeAuth, db: () => db };
  // The adapter as functions/movements/index.js builds it: no REST client.
  const repository = createRtdbMovementRepository({ db: () => db });
  // Asks the rules as the caller (not the API).
  const rest = createCallerRestClient({ namespace: NAMESPACE });
  const api = express();
  registerMovementRoutes(api, serverConfig, { ...appOptions, repository });
  const server = await listen(api);
  const send = client(server);

  console.log('movement API writes (lsze, with the Admin SDK)');
  await seed();

  await check('pilot creates a departure the rules accept, owned by the pilot', async () => {
    const { key } = await expectStatus(await send('POST', '/api/app/movements/departures', 'pilot-uid', departureInput(policy)), 201);
    const movement = await read(`departures/${key}`);
    const negativeTimestamp = -Date.parse(movement.dateTime);
    assert.deepStrictEqual(movement, {
      ...departureInput(policy),
      createdBy: EMAILS['pilot-uid'],
      negativeTimestamp,
      createdBy_orderKey: toOrderKey(EMAILS['pilot-uid'], negativeTimestamp),
    });
  });

  await check('pilot updates an own departure (merge, null removes)', async () => {
    await expectStatus(await send('PATCH', '/api/app/movements/departures/pilot1', 'pilot-uid', { remarks: 'new', phone: null }), 200);
    const movement = await read('departures/pilot1');
    assert.strictEqual(movement.remarks, 'new');
    assert.strictEqual(movement.immatriculation, 'HBABC');
    assert.strictEqual(movement.createdBy, EMAILS['pilot-uid']);
  });

  // The payment method is the server's: it is recorded by the payment
  // route only, never by a movement write.
  await check('pilot cannot set the payment method of an own arrival (400, unchanged)', async () => {
    const paymentMethod = { method: 'checkout', status: 'pending' };
    const body = await expectStatus(await send('PATCH', '/app/movements/arrivals/pilot1', 'pilot-uid', { paymentMethod }), 400);
    assert.deepStrictEqual(body.error.details.validationErrors, [{ field: 'paymentMethod', reason: 'not-allowed' }]);
    assert.strictEqual((await read('arrivals/pilot1')).paymentMethod, undefined);
  });

  await check('pilot rewrites the stored payment method unchanged', async () => {
    const paymentMethod = { method: 'checkout', status: 'pending' };
    await db.ref('arrivals/pilot1/paymentMethod').set(paymentMethod);
    await expectStatus(await send('PATCH', '/app/movements/arrivals/pilot1', 'pilot-uid', { paymentMethod, remarks: 'edited' }), 200);
    const arrival = await read('arrivals/pilot1');
    assert.deepStrictEqual(arrival.paymentMethod, paymentMethod);
    assert.strictEqual(arrival.remarks, 'edited');
    await db.ref('arrivals/pilot1/paymentMethod').set(null);
  });

  await check('pilot cannot update another pilot\'s departure (403, unchanged)', async () => {
    await expectStatus(await send('PATCH', '/api/app/movements/departures/other1', 'pilot-uid', { remarks: 'x' }), 403);
    assert.strictEqual((await read('departures/other1')).remarks, undefined);
  });

  await check('an unverified address cannot update the pilot\'s departure (403, unchanged)', async () => {
    await expectStatus(await send('PATCH', '/api/app/movements/departures/pilot1', 'copy-uid', { remarks: 'x' }), 403);
    assert.strictEqual((await read('departures/pilot1')).remarks, 'new');
  });

  await check('an unverified address cannot create in the pilot\'s name (403)', async () => {
    await expectStatus(await send('POST', '/api/app/movements/departures', 'copy-uid', departureInput(policy)), 403);
  });

  await check('guest creates an ownerless arrival', async () => {
    const { key } = await expectStatus(await send('POST', '/api/app/movements/arrivals', 'guest', arrivalInput(policy)), 201);
    const movement = await read(`arrivals/${key}`);
    assert.strictEqual(movement.createdBy, undefined);
    assert.strictEqual(movement.createdBy_orderKey, undefined);
  });

  await check('kiosk updates an ownerless departure', async () => {
    await expectStatus(await send('PATCH', '/api/app/movements/departures/ownerless1', 'kiosk', { remarks: 'kiosk' }), 200);
    assert.strictEqual((await read('departures/ownerless1')).remarks, 'kiosk');
  });

  await check('admin updates another pilot\'s departure, keeping its owner', async () => {
    await expectStatus(await send('PATCH', '/api/app/movements/departures/other1', 'admin-uid', { remarks: 'checked' }), 200);
    const movement = await read('departures/other1');
    assert.strictEqual(movement.remarks, 'checked');
    assert.strictEqual(movement.createdBy, EMAILS['other-uid']);
  });

  await check('a locked movement is refused (409)', async () => {
    await db.ref('settings/lockDate').set(Date.parse('2026-12-01T00:00:00.000Z'));
    try {
      await expectStatus(await send('PATCH', '/api/app/movements/departures/pilot1', 'pilot-uid', { remarks: 'late' }), 409);
    } finally {
      await db.ref('settings/lockDate').set(null);
    }
  });

  await check('an update of a movement deleted meanwhile answers 404 and re-creates nothing', async () => {
    // The movement is removed right before the transaction of the write
    // starts (the use case reads no movement before it).
    const racing = {
      ...repository,
      updateMovementIf: async (type, key, decide) => {
        await db.ref(`departures/${key}`).set(null);
        return repository.updateMovementIf(type, key, decide);
      },
    };
    const racingApi = express();
    registerMovementRoutes(racingApi, serverConfig, { ...appOptions, repository: racing });
    const racingServer = await listen(racingApi);
    try {
      for (const uid of ['pilot-uid', 'admin-uid']) {
        await db.ref('departures/gone1').set(stored('departure', policy, { createdBy: EMAILS['pilot-uid'] }));
        await expectStatus(await client(racingServer)('PATCH', '/api/app/movements/departures/gone1', uid, { remarks: 'late' }), 404);
        assert.strictEqual(await read('departures/gone1'), null, `re-created for ${uid}`);
      }
    } finally {
      await racingServer.close();
    }
  });

  await check('an update of a movement that got another owner meanwhile answers 403 and changes nothing', async () => {
    const otherOwned = stored('departure', policy, { createdBy: EMAILS['other-uid'] });
    const racing = {
      ...repository,
      updateMovementIf: async (type, key, decide) => {
        await db.ref(`departures/${key}`).set(otherOwned);
        return repository.updateMovementIf(type, key, decide);
      },
    };
    const racingApi = express();
    registerMovementRoutes(racingApi, serverConfig, { ...appOptions, repository: racing });
    const racingServer = await listen(racingApi);
    try {
      await db.ref('departures/taken1').set(stored('departure', policy, { createdBy: EMAILS['pilot-uid'] }));
      await expectStatus(await client(racingServer)('PATCH', '/api/app/movements/departures/taken1', 'pilot-uid', { remarks: 'mine' }), 403);
      assert.deepStrictEqual(await read('departures/taken1'), otherOwned);
    } finally {
      await racingServer.close();
    }
  });

  console.log('the API does not depend on the rules');
  await seed();
  // The API's policy allows runway 99, the rules of lsze do not.
  const laxConfig = {
    ...serverConfig,
    aerodrome: { ...serverConfig.aerodrome, runways: [...serverConfig.aerodrome.runways, { name: '99' }] },
  };
  const laxApi = express();
  registerMovementRoutes(laxApi, laxConfig, { ...appOptions, repository });
  const laxServer = await listen(laxApi);

  await check('a write the API\'s policy accepts is stored although the rules would refuse it to the caller', async () => {
    const body = departureInput(policy, { runway: '99' });
    const { key } = await expectStatus(await client(laxServer)('POST', '/api/app/movements/departures', 'pilot-uid', body), 201);
    assert.strictEqual((await read(`departures/${key}`)).runway, '99');
  });

  await probe('the rules refuse that write to the caller (probe, not the API)', async () => {
    const { movement } = prepareWrite({
      type: 'departure', actor: ACTORS.pilot, existing: null, input: departureInput(policy, { runway: '99' }),
    });
    await rejectedByRules(rest.write('POST', 'departures', movement, authOverrideFor(ACTORS.pilot)));
  });

  console.log('with .write of the movement nodes locked (as PR I3c will)');
  await loadRules(rulesConfig, { lockMovementWrites: true });
  await seed();

  await check('pilot still creates and updates through the API', async () => {
    const { key } = await expectStatus(await send('POST', '/api/app/movements/arrivals', 'pilot-uid', arrivalInput(policy)), 201);
    assert.strictEqual((await read(`arrivals/${key}`)).createdBy, EMAILS['pilot-uid']);
    await expectStatus(await send('PATCH', '/api/app/movements/departures/pilot1', 'pilot-uid', { remarks: 'locked rules' }), 200);
    assert.strictEqual((await read('departures/pilot1')).remarks, 'locked rules');
  });

  await check('guest and admin still write what the domain lets them', async () => {
    await expectStatus(await send('POST', '/api/app/movements/departures', 'guest', departureInput(policy)), 201);
    await expectStatus(await send('PATCH', '/api/app/movements/departures/ownerless1', 'kiosk', { remarks: 'kiosk' }), 200);
    await expectStatus(await send('PATCH', '/api/app/movements/departures/other1', 'admin-uid', { remarks: 'admin' }), 200);
    assert.strictEqual((await read('departures/other1')).createdBy, EMAILS['other-uid']);
  });

  await check('the domain still refuses: another pilot\'s movement (403), unchanged', async () => {
    const before = await read('departures/other1');
    await expectStatus(await send('PATCH', '/api/app/movements/departures/other1', 'pilot-uid', { remarks: 'x' }), 403);
    assert.deepStrictEqual(await read('departures/other1'), before);
  });

  await probe('a client cannot write a movement any more (probe, not the API)', async () => {
    await rejectedByRules(rest.write('PATCH', 'departures/pilot1', { remarks: 'client' }, authOverrideFor(ACTORS.pilot)));
  });

  await laxServer.close();
  await server.close();
  await deleteApp(app);
}

main().then(() => {
  if (failures > 0) {
    console.error(`\n${failures} movement API assertion(s) failed`);
    process.exit(1);
  }
  console.log('\nAll movement API write assertions passed');
  process.exit(0);
}).catch(e => {
  console.error(e);
  process.exit(1);
});
