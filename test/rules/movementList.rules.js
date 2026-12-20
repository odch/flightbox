/**
 * Emulator test: the movement list of the app API (GET /app/movements/list,
 * /version and /frequent-aerodromes, functions/movements) and the nodes it
 * locks, against the built database rules of lsze and lspv.
 *
 * Run via: npm run test:rules  (starts the RTDB emulator, then runs this).
 *
 * Checks:
 *  - /movementAssociations and /movementChanges are locked for every client
 *    (admins, pilots, logins with read access, guest, kiosk and
 *    unauthenticated callers): no read, no write, no remove;
 *  - the routes end to end on the emulator, with the real adapters (the
 *    Admin SDK) and only ID token verification faked: paging over ties
 *    across both types, paging past stored rows the list does not show
 *    (float times, rows of another creator in the pilot's order-key range,
 *    a mismatching order key), the scope and view per caller, masking,
 *    span mode with a cut, the associated movements read by the server
 *    although the node is locked, the change marker, the frequent
 *    aerodromes and the refusal of the guest session.
 */
'use strict';

const assert = require('assert');
const path = require('path');
const {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} = require('@firebase/rules-unit-testing');
const { setLogLevel } = require('firebase/app');
const {
  ref, set, get, remove, query, orderByChild, startAt, endAt, limitToFirst,
} = require('firebase/database');

const fromFunctions = name => require(require.resolve(name, { paths: [path.join(__dirname, '../../functions')] }));
const express = fromFunctions('express');
const { initializeApp, deleteApp } = fromFunctions('firebase-admin/app');
const { getDatabase } = fromFunctions('firebase-admin/database');

const { emulatorRulesFor } = require('./emulatorRules');
const { loadVariant } = require('../../functions/movements/domain/testing/projectPolicies');
const { consistentAt } = require('../../functions/movements/domain/testing/readCases');
const { toOrderKey } = require('../../functions/movements/domain/orderKey');
const { LIST_LIMITS } = require('../../functions/movements/domain/listQuery');
const { registerMovementListRoutes } = require('../../functions/movements');
const { createRtdbMovementRepository } = require('../../functions/movements/adapters/rtdbMovementRepository');
const { createRtdbMovementList } = require('../../functions/movements/adapters/rtdbMovementList');
const { createRtdbMovementChangeMarker } = require('../../functions/movements/adapters/rtdbMovementChangeMarker');
// The rules' verdict for a client: REST as the caller (callerRest.js).
const { RulesRejectedError, createCallerRestClient } = require('./callerRest');
const { listen } = require('../../functions/api/http/testing/listen');

// Denied reads and writes are expected; keep the SDK from logging each one.
setLogLevel('error');

const EMULATOR_HOST = process.env.FIREBASE_DATABASE_EMULATOR_HOST;

const PILOT = 'pilot@example.com';
const PILOT_UPPER = 'PILOT@example.com';
const OTHER = 'other@example.com';
const EMAILS = {
  'pilot-uid': PILOT,
  'other-uid': OTHER,
  'admin-uid': 'admin@example.com',
  'op-uid': 'op@example.com',
  // Another account carrying the pilot's address unverified (e.g. one
  // registered with a password through the public API key)
  'impostor-uid': PILOT,
};
const UNVERIFIED = new Set(['impostor-uid']);

const fakeAuth = () => ({
  verifyIdToken: async token => {
    const uid = token.replace(/^token-/, '');
    return EMAILS[uid] ? { uid, email: EMAILS[uid], email_verified: !UNVERIFIED.has(uid) } : { uid };
  },
  getUserByEmail: async () => {
    throw Object.assign(new Error('no user'), { code: 'auth/user-not-found' });
  },
});

let failures = 0;
async function check(label, test) {
  try {
    await test();
    console.log(`  ✓ ${label}`);
  } catch (e) {
    failures++;
    console.error(`  ✗ ${label} — ${e.message}`);
  }
}

async function expectRefused(label, promise) {
  await check(label, () => assertFails(promise));
}

// --- The locked nodes ------------------------------------------------------

const LOCKED = [
  ['movementAssociations', { departures: { d1: { type: 'arrival', key: 'a1' } } }],
  ['movementAssociations/departures', { d1: { type: 'arrival', key: 'a1' } }],
  ['movementAssociations/departures/d1', { type: 'arrival', key: 'a1' }],
  ['movementChanges', { version: 3 }],
  ['movementChanges/version', 3],
];

async function testLocks(project) {
  console.log(`the associations and the change marker are locked (${project})`);
  const env = await initializeTestEnvironment({
    projectId: `demo-list-locks-${project}`,
    database: { rules: emulatorRulesFor(loadVariant(project).rulesConfig) },
  });
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.database();
    await set(ref(db, 'admins/admin-uid'), true);
    await set(ref(db, 'settings/readAccess'), { 'operator@example%2Ecom': true });
    await set(ref(db, 'movementAssociations/departures/d1'), { type: 'arrival', key: 'a1' });
    await set(ref(db, 'movementChanges/version'), 3);
  });

  const contexts = {
    admin: env.authenticatedContext('admin-uid', { email: 'admin@example.com', email_verified: true }).database(),
    pilot: env.authenticatedContext('alice-uid', { email: 'alice@example.com', email_verified: true }).database(),
    'read-access login': env.authenticatedContext('operator-uid', {
      email: 'operator@example.com', email_verified: true,
    }).database(),
    guest: env.authenticatedContext('guest').database(),
    kiosk: env.authenticatedContext('kiosk').database(),
    unauthenticated: env.unauthenticatedContext().database(),
  };

  for (const [nodePath, value] of LOCKED) {
    for (const [name, db] of Object.entries(contexts)) {
      await expectRefused(`${name} cannot read ${nodePath}`, get(ref(db, nodePath)));
      await expectRefused(`${name} cannot write ${nodePath}`, set(ref(db, nodePath), value));
      await expectRefused(`${name} cannot remove ${nodePath}`, remove(ref(db, nodePath)));
    }
  }

  await env.cleanup();
}

// --- An unverified address owns nothing where logins are personal ----------

// An account may carry an address it does not own (registered with a
// password through the public API key, or changed afterwards): where logins
// are personal only a verified address reads its movements. Where access is
// shared every login reads every movement.
async function testUnverifiedOwner(project) {
  const variant = loadVariant(project);
  const personal = variant.policy.personalAccess === true;
  console.log(`an unverified token with a pilot's address (${project})`);
  const env = await initializeTestEnvironment({
    projectId: `demo-list-unverified-${project}`,
    database: { rules: emulatorRulesFor(variant.rulesConfig) },
  });
  const movement = consistentAt('departure', variant.policy, '2026-11-20T10:00:00.000Z', PILOT);
  await env.withSecurityRulesDisabled(async (ctx) => {
    await set(ref(ctx.database(), 'departures/d1'), movement);
  });
  const ownQuery = db => query(ref(db, 'departures'), orderByChild('createdBy_orderKey'),
    startAt(`${PILOT}_`), endAt(`${PILOT}_\uf8ff`), limitToFirst(100));
  const verified = env.authenticatedContext('pilot-uid', { email: PILOT, email_verified: true }).database();
  const unverified = env.authenticatedContext('impostor-uid', { email: PILOT, email_verified: false }).database();
  const noClaim = env.authenticatedContext('impostor-uid', { email: PILOT }).database();

  await check('the verified pilot reads the own movement and queries the own order keys', async () => {
    await assertSucceeds(get(ref(verified, 'departures/d1')));
    await assertSucceeds(get(ownQuery(verified)));
  });
  for (const [name, db] of [['an unverified token', unverified], ['a token without the claim', noClaim]]) {
    const expectation = personal ? 'is refused' : 'reads';
    await check(`${name} with the pilot's address ${expectation} the pilot's movement`, async () => {
      const read = get(ref(db, 'departures/d1'));
      await (personal ? assertFails(read) : assertSucceeds(read));
    });
    await check(`${name} with the pilot's address ${expectation} the query of the pilot's order keys`, async () => {
      const read = get(ownQuery(db));
      await (personal ? assertFails(read) : assertSucceeds(read));
    });
  }

  await env.cleanup();
}

// --- The routes end to end -------------------------------------------------

const T = Date.parse('2026-11-20T08:00:00.000Z');
const H = 60 * 60 * 1000;
const ACCEPTED_AT = '2026-01-05T08:00:00.000Z';
const PHONE = '0790000000';

async function loadRules(namespace, rulesConfig) {
  const response = await fetch(`http://${EMULATOR_HOST}/.settings/rules.json?ns=${namespace}`, {
    method: 'PUT',
    headers: { Authorization: 'Bearer owner' },
    body: emulatorRulesFor(rulesConfig),
  });
  assert.strictEqual(response.status, 200, `loading the rules failed: ${await response.text()}`);
}

async function rejectedByRules(promise) {
  const error = await promise.then(() => null, e => e);
  assert.ok(error instanceof RulesRejectedError, `expected a rules rejection, got ${error ? error.stack : 'success'}`);
}

// A database on the emulator with the built rules of `variantName`, read
// and written with the Admin SDK.
async function openDatabase(variantName) {
  const namespace = `demo-movement-list-${variantName}`;
  const variant = loadVariant(variantName);
  await loadRules(namespace, variant.rulesConfig);
  const credential = { getAccessToken: async () => ({ access_token: 'owner', expires_in: 3600 }) };
  const app = initializeApp({
    projectId: namespace,
    databaseURL: `https://${namespace}.firebaseio.com`,
    credential,
  }, namespace);
  return { ...variant, app, db: getDatabase(app) };
}

async function seed(db, { departures = {}, arrivals = {}, associations = null }) {
  await db.ref().set(null);
  await db.ref('admins').set({ 'admin-uid': true });
  // The admin carries the admin flag of the UI as well, as in the app: it
  // chooses the whole list over the admin's own movements.
  await db.ref('logins/admin-uid/admin').set(true);
  // Keyed as functions/settings/domain/emailKey.js does
  await db.ref('settings/readAccess').set({ 'op@example%2Ecom': true });
  await db.ref('departures').set(departures);
  await db.ref('arrivals').set(arrivals);
  if (associations) {
    await db.ref('movementAssociations').set(associations);
  }
}

// The routes on express, the list reading with the Admin SDK only.
async function serve({ db, app }, serverConfig, limits = LIST_LIMITS) {
  const noRest = { read: async () => { throw new Error('the list reads nothing through REST'); } };
  const changeMarker = createRtdbMovementChangeMarker({ db: () => db });
  const api = express();
  registerMovementListRoutes(api, serverConfig, {
    auth: fakeAuth,
    db: () => db,
    repository: createRtdbMovementRepository({ db: () => db, auth: fakeAuth, rest: noRest }),
    listStore: createRtdbMovementList({ db: () => db }),
    changeMarker,
    limits,
  });
  const server = await listen(api);
  return { server, changeMarker, rest: createCallerRestClient({ namespace: app.options.projectId }) };
}

async function request(server, route, uid) {
  const response = await server.request(route, {
    headers: uid ? { Authorization: `Bearer token-${uid}` } : {},
  });
  return { status: response.status, body: await response.json() };
}

async function list(server, queryString, uid) {
  const { status, body } = await request(server, `/api/app/movements/list?${queryString}`, uid);
  assert.strictEqual(status, 200, `${status} ${JSON.stringify(body)}`);
  return body;
}

// Every page of `limit` rows, following `next` until it is null.
async function allPages(server, uid, limit) {
  const pages = [];
  let before = null;
  for (let i = 0; i < 200; i += 1) {
    const body = await list(server, `limit=${limit}${before === null ? '' : `&before=${before}`}`, uid);
    pages.push(body);
    if (body.movements.length === 0) {
      assert.notStrictEqual(body.next, null, 'a page without rows has a next page');
    }
    if (body.next === null) {
      return pages;
    }
    if (before !== null) {
      assert.ok(body.next < before, `next ${body.next} is not older than before ${before}`);
    }
    before = body.next;
  }
  throw new Error('the pages do not end');
}

const ids = movements => movements.map(row => `${row.type}/${row.key}`);
const pagedIds = pages => pages.flatMap(page => ids(page.movements));

function assertNoneTwice(list) {
  assert.strictEqual(new Set(list).size, list.length, `listed twice: ${list}`);
}

// The ids of the stored rows that `keep` keeps, newest first (time desc,
// then type, then key), as the list orders them.
function expectedIds(stored, keep) {
  const rows = [];
  [['departure', stored.departures], ['arrival', stored.arrivals]].forEach(([type, movements]) => {
    Object.entries(movements).forEach(([key, movement]) => {
      if (keep(movement, type, key)) {
        rows.push({ type, key, time: -movement.negativeTimestamp });
      }
    });
  });
  const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  return rows
    .sort((a, b) => b.time - a.time || byCodeUnit(a.type, b.type) || byCodeUnit(a.key, b.key))
    .map(row => `${row.type}/${row.key}`);
}

const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

function storedRows(policy) {
  // A stored movement of `createdBy` at `ms`, with the contact data the list
  // masks and a field only the full view carries.
  const row = (type, createdBy, ms, overrides = {}) => consistentAt(type, policy, new Date(ms).toISOString(), createdBy, {
    email: createdBy, phone: PHONE, privacyPolicyAcceptedAt: ACCEPTED_AT, ...overrides,
  });
  return {
    departures: {
      d1: row('departure', PILOT, T + H, { location: 'LSZR' }),
      d2: row('departure', OTHER, T + 2 * H, { location: 'LSGG' }),
      dTie1: row('departure', PILOT, T + 3 * H, { location: 'LSZR' }),
      dTie2: row('departure', OTHER, T + 3 * H, { location: 'LSGG' }),
      // The pilot's address in other letter case: not the pilot's row.
      dUpper: row('departure', PILOT_UPPER, T + 5 * H, { location: 'LSGG' }),
    },
    arrivals: {
      a1: row('arrival', PILOT, T + H / 2, { location: 'LSZB' }),
      aTie: row('arrival', OTHER, T + 3 * H, { location: 'LSGG' }),
      // From the home aerodrome: not a frequent aerodrome.
      a2: row('arrival', PILOT, T + 4 * H, { location: 'LSZE' }),
    },
  };
}

// As functions/associatedMovements stores them: own -> own, own ->
// foreign, foreign -> own, none.
const ASSOCIATIONS = {
  departures: {
    d1: { type: 'arrival', key: 'a1' },
    dTie1: { type: 'arrival', key: 'aTie' },
    d2: { type: 'arrival', key: 'a2' },
  },
  arrivals: {
    a1: { type: 'departure', key: 'd1' },
    aTie: { type: 'departure', key: 'dTie1' },
    a2: { type: 'none' },
  },
};

const associatedOf = (movements, id) => movements.find(row => `${row.type}/${row.key}` === id).associatedMovement;

async function testPersonalAccess() {
  console.log('the movement list on personal access (lsze)');
  const database = await openDatabase('lsze');
  const { db, policy, serverConfig } = database;
  const stored = storedRows(policy);
  await seed(db, { ...stored, associations: ASSOCIATIONS });
  const { server, changeMarker, rest } = await serve(database, serverConfig);
  const masked = await serve(database, { ...serverConfig, maskContactInformation: true });
  const narrow = await serve(database, serverConfig, { ...LIST_LIMITS, MAX_WINDOW: 3 });

  const ALL_IDS = expectedIds(stored, () => true);
  const PILOT_IDS = expectedIds(stored, movement => movement.createdBy === PILOT);

  await check('the order of the seeded rows is as written', async () => {
    assert.deepStrictEqual(ALL_IDS, [
      'departure/dUpper', 'arrival/a2', 'arrival/aTie', 'departure/dTie1', 'departure/dTie2',
      'departure/d2', 'departure/d1', 'arrival/a1',
    ]);
    assert.deepStrictEqual(PILOT_IDS, ['arrival/a2', 'departure/dTie1', 'departure/d1', 'arrival/a1']);
  });

  await check('an admin pages through all rows two by two, the tie group across both types kept together', async () => {
    const pages = await allPages(server, 'admin-uid', 2);
    const listed = pagedIds(pages);
    assertNoneTwice(listed);
    assert.deepStrictEqual(listed, ALL_IDS);
    assert.deepStrictEqual(ids(pages[0].movements),
      ['departure/dUpper', 'arrival/a2']);
    assert.deepStrictEqual(ids(pages[1].movements),
      ['arrival/aTie', 'departure/dTie1', 'departure/dTie2']);
    assert.strictEqual(pages[0].next, T + 4 * H);
    assert.strictEqual(pages[1].next, T + 3 * H);
  });

  await check('an admin gets every row in the full view', async () => {
    const { movements } = await list(server, 'limit=100', 'admin-uid');
    assert.deepStrictEqual(ids(movements), ALL_IDS);
    movements.forEach(row => {
      const value = stored[`${row.type}s`][row.key];
      assert.strictEqual(row.createdBy, value.createdBy, row.key);
      assert.strictEqual(row.email, value.email, row.key);
      assert.strictEqual(row.phone, PHONE, row.key);
      assert.strictEqual(row.privacyPolicyAcceptedAt, ACCEPTED_AT, row.key);
      assert.ok(!hasOwn(row, 'negativeTimestamp') && !hasOwn(row, 'createdBy_orderKey'), row.key);
    });
  });

  await check('a pilot pages through the own rows only, in the full view', async () => {
    const pages = await allPages(server, 'pilot-uid', 2);
    const listed = pagedIds(pages);
    assertNoneTwice(listed);
    assert.deepStrictEqual(listed, PILOT_IDS);
    pages.flatMap(page => page.movements).forEach(row => {
      assert.strictEqual(row.createdBy, PILOT, row.key);
      assert.strictEqual(row.privacyPolicyAcceptedAt, ACCEPTED_AT, row.key);
    });
    assert.ok(!listed.includes('departure/dUpper'));
  });

  await check('a login with read access gets all, those of others in the list view, unmasked here', async () => {
    const { movements } = await list(server, 'limit=100', 'op-uid');
    assert.deepStrictEqual(ids(movements), ALL_IDS);
    movements.forEach(row => {
      assert.ok(!hasOwn(row, 'createdBy'), row.key);
      assert.ok(!hasOwn(row, 'privacyPolicyAcceptedAt'), row.key);
      assert.strictEqual(row.email, stored[`${row.type}s`][row.key].email, row.key);
      assert.strictEqual(row.phone, PHONE, row.key);
    });
  });

  await check('masks the contact data of others where the project masks it', async () => {
    const { movements } = await list(masked.server, 'limit=100', 'op-uid');
    const d1 = movements.find(row => row.key === 'd1');
    const d2 = movements.find(row => row.key === 'd2');
    assert.strictEqual(d1.email, 'p***t@e*****e.com');
    assert.strictEqual(d2.email, 'o***r@e*****e.com');
    assert.strictEqual(d1.phone, '********00');
    assert.ok(!JSON.stringify(movements).includes(PILOT));
    assert.ok(!JSON.stringify(movements).includes(PHONE));
  });

  await check('a span with more rows than the window is cut, the tie group kept together', async () => {
    const body = await list(narrow.server, `from=${T}&to=${T + 6 * H}`, 'admin-uid');
    assert.deepStrictEqual(ids(body.movements), ALL_IDS.slice(0, 5));
    assert.strictEqual(body.next, T + 3 * H);
    assert.strictEqual(body.truncated, true);
    const rest = await list(narrow.server, `from=${T}&to=${body.next - 1}`, 'admin-uid');
    assert.deepStrictEqual(ids(rest.movements), ALL_IDS.slice(5));
    assert.strictEqual(rest.next, null);
    assert.strictEqual(rest.truncated, false);
  });

  await check('the rules refuse the associations to a pilot', async () => {
    await rejectedByRules(rest.read('movementAssociations/departures', null,
      { uid: 'pilot-uid', token: { email: PILOT, email_verified: true } }));
  });

  await check('a pilot gets the key of an own associated movement, the type only of another pilot\'s', async () => {
    const { movements } = await list(server, 'limit=100', 'pilot-uid');
    assert.deepStrictEqual(associatedOf(movements, 'departure/d1'), { type: 'arrival', key: 'a1' });
    assert.deepStrictEqual(associatedOf(movements, 'arrival/a1'), { type: 'departure', key: 'd1' });
    assert.deepStrictEqual(associatedOf(movements, 'departure/dTie1'), { type: 'arrival' });
    assert.deepStrictEqual(associatedOf(movements, 'arrival/a2'), { type: 'none' });
    assert.ok(!JSON.stringify(movements).includes('aTie'));
  });

  await check('an admin gets every key of an associated movement, null where none is stored', async () => {
    const { movements } = await list(server, 'limit=100', 'admin-uid');
    assert.deepStrictEqual(associatedOf(movements, 'departure/dTie1'), { type: 'arrival', key: 'aTie' });
    assert.deepStrictEqual(associatedOf(movements, 'departure/d2'), { type: 'arrival', key: 'a2' });
    assert.deepStrictEqual(associatedOf(movements, 'arrival/aTie'), { type: 'departure', key: 'dTie1' });
    assert.strictEqual(associatedOf(movements, 'departure/dTie2'), null);
    assert.strictEqual(associatedOf(movements, 'departure/dUpper'), null);
  });

  await check('the list and the version answer the change marker, 0 while none is stored', async () => {
    assert.strictEqual((await list(server, 'limit=1', 'pilot-uid')).version, 0);
    assert.deepStrictEqual(await request(server, '/api/app/movements/version', 'pilot-uid'),
      { status: 200, body: { version: 0 } });
    await changeMarker.bump();
    await changeMarker.bump();
    assert.strictEqual((await list(server, 'limit=1', 'pilot-uid')).version, 2);
    assert.deepStrictEqual(await request(server, '/api/app/movements/version', 'admin-uid'),
      { status: 200, body: { version: 2 } });
    assert.strictEqual((await db.ref('movementChanges/version').once('value')).val(), 2);
  });

  await check('the frequent aerodromes come from the pilot\'s own rows, the home aerodrome left out', async () => {
    assert.deepStrictEqual(await request(server, '/api/app/movements/frequent-aerodromes', 'pilot-uid'),
      { status: 200, body: { aerodromes: ['LSZR', 'LSZB'] } });
    assert.deepStrictEqual(await request(server, '/api/app/movements/frequent-aerodromes', 'admin-uid'),
      { status: 200, body: { aerodromes: [] } });
  });

  await check('an unverified account with the pilot\'s address lists none of the pilot\'s rows', async () => {
    for (const queryString of ['limit=100', 'from=0']) {
      const body = await list(server, queryString, 'impostor-uid');
      assert.deepStrictEqual(body.movements, [], queryString);
    }
    const { status, body } = await request(server, '/api/app/movements/frequent-aerodromes', 'impostor-uid');
    assert.strictEqual(status, 200);
    assert.deepStrictEqual(body, { aerodromes: [] });
  });

  await check('a login without e-mail lists nothing', async () => {
    const body = await list(server, 'limit=100', 'static-uid');
    assert.deepStrictEqual(body.movements, []);
    assert.strictEqual(body.next, null);
  });

  await check('the guest session is refused on all three routes', async () => {
    const refusal = {
      status: 403,
      body: { error: { code: 'permission-denied', message: 'Not available to shared sessions', details: { reason: 'shared-session' } } },
    };
    assert.deepStrictEqual(await request(server, '/api/app/movements/list?limit=20', 'guest'), refusal);
    assert.deepStrictEqual(await request(server, '/api/app/movements/version', 'guest'), refusal);
    assert.deepStrictEqual(await request(server, '/api/app/movements/frequent-aerodromes', 'guest'), refusal);
    assert.deepStrictEqual(await request(server, '/api/app/movements/list?limit=20', 'kiosk'), refusal);
  });

  await testUnlistedRows(database, policy, serverConfig);

  await server.close();
  await masked.server.close();
  await narrow.server.close();
  await deleteApp(database.app);
}

// Rows the list does not show, sitting where they take the place of shown
// rows in the database's answers: pages may come back empty, but every
// shown row is reached once.
async function testUnlistedRows(database, policy, serverConfig) {
  const row = (type, createdBy, ms, overrides = {}) => consistentAt(type, policy, new Date(ms).toISOString(), createdBy, {
    email: createdBy, phone: PHONE, ...overrides,
  });
  const departures = {
    v1: row('departure', PILOT, T + H),
    v2: row('departure', PILOT, T + 2 * H),
    v3: row('departure', PILOT, T + 3 * H),
    v4: row('departure', PILOT, T + 4 * H),
    o1: row('departure', OTHER, T + 2.5 * H),
    // The order key says another time than the row: not the pilot's place.
    mismatch: row('departure', PILOT, T + 5 * H, { createdBy_orderKey: toOrderKey(PILOT, -(T + 30 * H)) }),
    // A float time just above a shown row.
    floatAtCut: row('departure', PILOT, T + 3 * H, {
      negativeTimestamp: -(T + 3 * H + 0.5), createdBy_orderKey: toOrderKey(PILOT, -(T + 3 * H + 0.5)),
    }),
  };
  for (let i = 0; i < 12; i += 1) {
    const index = String(i).padStart(2, '0');
    // Float times newer than every shown row.
    const floatMs = T + 10 * H + i * 1000;
    departures[`float${index}`] = row('departure', PILOT, floatMs, {
      negativeTimestamp: -(floatMs + 0.5), createdBy_orderKey: toOrderKey(PILOT, -(floatMs + 0.5)),
    });
    // Another creator's rows with order keys in the pilot's range, newest
    // there; their own times are old and valid.
    departures[`foreign${index}`] = row('departure', OTHER, T + H / 10 + i * 1000, {
      createdBy_orderKey: toOrderKey(PILOT, -(T + 20 * H + i * 1000)),
    });
  }
  const arrivals = {
    va1: row('arrival', PILOT, T + 1.5 * H),
    oa1: row('arrival', OTHER, T + 3.5 * H),
  };
  await seed(database.db, { departures, arrivals });
  const { server } = await serve(database, serverConfig, { ...LIST_LIMITS, MAX_REFILLS: 1 });
  const stored = { departures, arrivals };
  const isIntegerTime = movement => Number.isSafeInteger(movement.negativeTimestamp);

  await check('an admin reaches every shown row past the float times, two by two', async () => {
    const pages = await allPages(server, 'admin-uid', 2);
    const listed = pagedIds(pages);
    assertNoneTwice(listed);
    assert.deepStrictEqual(listed, expectedIds(stored, isIntegerTime));
    assert.ok(pages.some(page => page.movements.length === 0), 'the float times fill whole pages');
  });

  await check('a pilot reaches every own row past foreign rows, float times and a mismatching order key', async () => {
    const pages = await allPages(server, 'pilot-uid', 2);
    const listed = pagedIds(pages);
    assertNoneTwice(listed);
    assert.deepStrictEqual(listed, ['departure/v4', 'departure/v3', 'departure/v2', 'arrival/va1', 'departure/v1']);
    assert.ok(pages.some(page => page.movements.length === 0), 'the unlisted rows fill whole pages');
  });

  await server.close();
}

async function testSharedAccess() {
  console.log('the movement list on shared access (lspv)');
  const database = await openDatabase('lspv');
  const { db, policy, serverConfig } = database;
  const stored = storedRows(policy);
  await seed(db, { ...stored, associations: ASSOCIATIONS });
  const { server } = await serve(database, serverConfig);
  const PILOT_IDS = expectedIds(stored, movement => movement.createdBy === PILOT);

  await check('an e-mail login gets its own rows only, with the keys of every associated movement', async () => {
    const { movements } = await list(server, 'limit=100', 'pilot-uid');
    assert.deepStrictEqual(ids(movements), PILOT_IDS);
    assert.ok(movements.every(row => row.createdBy === PILOT));
    assert.deepStrictEqual(associatedOf(movements, 'departure/dTie1'), { type: 'arrival', key: 'aTie' });
  });

  await check('a static login without e-mail gets all rows in the list view, masked', async () => {
    const { movements } = await list(server, 'limit=100', 'static-uid');
    assert.deepStrictEqual(ids(movements), expectedIds(stored, () => true));
    movements.forEach(row => {
      assert.ok(!hasOwn(row, 'createdBy'), row.key);
      assert.ok(!hasOwn(row, 'privacyPolicyAcceptedAt'), row.key);
      assert.strictEqual(row.phone, '********00', row.key);
    });
    assert.strictEqual(movements.find(row => row.key === 'd1').email, 'p***t@e*****e.com');
    assert.ok(!JSON.stringify(movements).includes(PILOT));
    assert.deepStrictEqual(associatedOf(movements, 'departure/d2'), { type: 'arrival', key: 'a2' });
    assert.deepStrictEqual(associatedOf(movements, 'arrival/aTie'), { type: 'departure', key: 'dTie1' });
  });

  await check('an admin gets all rows in the full view', async () => {
    const { movements } = await list(server, 'limit=100', 'admin-uid');
    assert.deepStrictEqual(ids(movements), expectedIds(stored, () => true));
    assert.ok(movements.every(row => row.privacyPolicyAcceptedAt === ACCEPTED_AT));
  });

  await check('the guest and the kiosk are refused', async () => {
    assert.strictEqual((await request(server, '/api/app/movements/list?limit=20', 'guest')).status, 403);
    assert.strictEqual((await request(server, '/api/app/movements/version', 'kiosk')).status, 403);
    assert.strictEqual((await request(server, '/api/app/movements/frequent-aerodromes', 'guest')).status, 403);
  });

  await server.close();
  await deleteApp(database.app);
}

async function main() {
  assert.ok(EMULATOR_HOST, 'FIREBASE_DATABASE_EMULATOR_HOST is not set; run via npm run test:rules');
  await testLocks('lsze');
  await testLocks('lspv');
  await testUnverifiedOwner('lsze');
  await testUnverifiedOwner('lspv');
  await testPersonalAccess();
  await testSharedAccess();
}

main().then(() => {
  if (failures > 0) {
    console.error(`\n${failures} movement list assertion(s) failed`);
    process.exit(1);
  }
  console.log('\nAll movement list assertions passed');
  process.exit(0);
}).catch(e => {
  console.error(e);
  process.exit(1);
});
