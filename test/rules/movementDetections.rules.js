/**
 * Emulator test: the movement detection node is locked for every client,
 * and the operator check reads it through the app API only
 * (GET /app/movement-detections/..., functions/movementDetections).
 *
 * Run via: npm run test:rules  (starts the RTDB emulator, then runs this).
 *
 * Checks:
 *  - part 1, the locks, against the built rules of lsze test (the node is
 *    there) and lszm test (no node): admins with and without
 *    movementDetectionVisible, a disabled admin, a pilot, a login with read
 *    access, the guest and kiosk sessions and unauthenticated callers read
 *    and write nothing below /movementDetections; no client sets
 *    movementDetectionVisible or touches the service token hash;
 *  - part 2, the routes end to end on the emulator with the real adapters
 *    (the Admin SDK) and only ID token verification faked: whitelisted day
 *    and row answers, the version, pilot hints of the newest movements,
 *    link candidates of a 23-hour day, the refusals, and that a refused
 *    caller makes the server read no detection or movement data.
 */
'use strict';

const assert = require('assert');
const path = require('path');
const {
  initializeTestEnvironment,
  assertFails,
} = require('@firebase/rules-unit-testing');
const { setLogLevel } = require('firebase/app');
const { ref, set, get, update } = require('firebase/database');

const projects = require('../../projects');
const { buildRules } = require('../../tasks/processFirebaseRules');
const { buildServerConfigFor } = require('../../tasks/generateServerConfig');
const { sanitizeForEmulator } = require('./emulatorRules');

const fromFunctions = name => require(require.resolve(name, { paths: [path.join(__dirname, '../../functions')] }));

// Denied reads and writes are expected; keep the SDK from logging each one.
setLogLevel('error');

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

// The built rules of a project env, as JSON for the emulator.
function rulesOf(project, env) {
  const rules = buildRules(projects.load(project), { env, project });
  sanitizeForEmulator(rules);
  return rules;
}

// --- Part 1: the locks -----------------------------------------------------

const DATE = '2026-07-14';
const DAY = `movementDetections/days/${DATE}`;
const DETECTION_ID = 'adsb_icao_4b0001_T_29733840';

const READ_PATHS = [
  'movementDetections',
  'movementDetections/days',
  DAY,
  `${DAY}/sources`,
  `${DAY}/detections`,
  `${DAY}/match`,
  `${DAY}/match/seq`,
  `${DAY}/match/rows/d_x`,
  'movementDetections/aircraftAddresses',
  'movementDetections/ognDays',
  'movementDetections/recomputeSeq',
];
const WRITES = [
  [`${DAY}/match/summary/detected`, 2],
  [`${DAY}/detections/${DETECTION_ID}/review/status`, 'done'],
  ['movementDetections/aircraftAddresses/icao_4b0002', { registration: 'HBTST2', at: 2 }],
  ['movementDetections/recomputeSeq', 8],
];

async function seedLocks(db) {
  await set(ref(db, 'admins'), { 'admin-uid': true, 'noflag-uid': true, 'stale-uid': false, guest: true });
  await set(ref(db, 'logins'), {
    'admin-uid': { movementDetectionVisible: true },
    'stale-uid': { movementDetectionVisible: true },
    'pilot-uid': { movementDetectionVisible: true },
    guest: { movementDetectionVisible: true },
    'noflag-uid': { admin: true },
  });
  await set(ref(db, 'settings/readAccess'), { 'reader@example%2Ecom': true });
  await set(ref(db, DAY), {
    sources: { adsb: { ingestedAt: 1, schemaVersion: 1, count: 1 } },
    detections: { [DETECTION_ID]: { source: 'adsb', kind: 'takeoff', registration: 'HBXYZ' } },
    match: {
      seq: 3,
      summary: { detected: 1 },
      rows: { d_x: { kind: 'missing', status: 'open', prefill: { movementType: 'departure', immatriculation: 'HBXYZ' } } },
    },
  });
  await set(ref(db, 'movementDetections/aircraftAddresses/icao_4b0001'), { registration: 'HBXYZ', at: 1 });
  await set(ref(db, `movementDetections/ognDays/${DATE}`), true);
  await set(ref(db, 'movementDetections/recomputeSeq'), 7);
  await set(ref(db, 'serviceTokens/movementDetection'), { sha256: '0'.repeat(64) });
}

async function testLocks(project, withNode) {
  console.log(`the movement detections are locked for clients (${project} test)`);
  const rules = rulesOf(project, 'test');
  await check(`${project} test ${withNode ? 'has' : 'has no'} movementDetections node`, async () => {
    assert.strictEqual(Boolean(rules.rules.movementDetections), withNode);
  });
  const env = await initializeTestEnvironment({
    projectId: `demo-detection-locks-${project}`,
    database: { rules: JSON.stringify(rules) },
  });
  await env.withSecurityRulesDisabled(ctx => seedLocks(ctx.database()));

  const verified = (uid, email) => env.authenticatedContext(uid, { email, email_verified: true }).database();
  const contexts = {
    'admin with the flag': verified('admin-uid', 'admin@example.com'),
    'admin without the flag': verified('noflag-uid', 'noflag@example.com'),
    'disabled admin with the flag': verified('stale-uid', 'stale@example.com'),
    'pilot with the flag': verified('pilot-uid', 'pilot@example.com'),
    'login with read access': verified('reader-uid', 'reader@example.com'),
    'guest listed in /admins with the flag': env.authenticatedContext('guest').database(),
    kiosk: env.authenticatedContext('kiosk').database(),
    unauthenticated: env.unauthenticatedContext().database(),
  };

  for (const [name, db] of Object.entries(contexts)) {
    for (const nodePath of READ_PATHS) {
      await expectRefused(`${name} cannot read ${nodePath}`, get(ref(db, nodePath)));
    }
    for (const [nodePath, value] of WRITES) {
      await expectRefused(`${name} cannot write ${nodePath}`, set(ref(db, nodePath), value));
    }
    await expectRefused(`${name} cannot update movementDetections`, update(ref(db, 'movementDetections'), { x: 1 }));
  }

  await expectRefused('admin cannot set movementDetectionVisible',
    set(ref(contexts['admin without the flag'], 'logins/noflag-uid/movementDetectionVisible'), true));

  // The hash of the job's service token is written by the workflow with the
  // admin credentials and read by the functions only.
  for (const name of ['admin with the flag', 'pilot with the flag', 'unauthenticated']) {
    const db = contexts[name];
    await expectRefused(`${name} cannot read the token hash`, get(ref(db, 'serviceTokens/movementDetection')));
    await expectRefused(`${name} cannot write the token hash`,
      set(ref(db, 'serviceTokens/movementDetection'), { sha256: '1'.repeat(64) }));
  }

  await env.cleanup();
}

// --- Part 2: the routes end to end -----------------------------------------

// The day summer time starts: 23 hours, from 2026-03-28T23:00:00.000Z to
// 2026-03-29T21:59:59.999Z.
const DST_DATE = '2026-03-29';
const DST_DAY = `movementDetections/days/${DST_DATE}`;
const COVERAGE = { startAt: '2026-03-28T23:00:00.000Z', endAt: '2026-03-29T21:59:59.999Z' };
const MISSING_ID = 'adsb_icao_4b0001_T_29579400';
const SUPERSEDED_ID = 'adsb_icao_4b0005_L_29579460';
const TOW_IDS = ['ogn_flarm_dd2001_G_29579300', 'ogn_flarm_dd2001_G_29579302'];
const ROW_ID = `d_${MISSING_ID}`;
const BY = { uid: 'admin-uid', email: 'admin@example.com' };
const PHONE = '+41790000000';

const SUMMARY = {
  detected: 4, matched: 0, missing: 1, notExpected: 0, notDetected: 0, superseded: 1,
  open: 2, inClarification: 1, done: 0, coverage: { recorded: 1, withDetection: 1 },
};
const PREFILL = {
  movementType: 'departure', date: DST_DATE, time: '10:00', immatriculation: 'HBXYZ', aircraftType: 'C172',
  runway: '30', departureRoute: 'W',
};
const MISSING_ROW = {
  kind: 'missing', status: 'open', sortTime: '2026-03-29T08:00:00.000Z', localTime: '10:00',
  detectionKind: 'takeoff', registration: 'HBXYZ', aircraftType: 'C172', runway: '30', sector: 'W',
  sources: { adsb: true }, detectionIds: { [MISSING_ID]: true }, prefill: PREFILL,
};
const REVIEW = { status: 'in_clarification', note: 'Rueckfrage', updatedAt: 2000, updatedBy: BY };
const SUPERSEDED_ROW = {
  kind: 'superseded', status: 'none', sortTime: '2026-03-29T09:01:00.000Z', localTime: '11:01',
  detectionKind: 'landing', registration: 'HBTST5', sources: { adsb: true }, detectionIds: { [SUPERSEDED_ID]: true },
  review: REVIEW,
};
const TOW_REF = {
  type: 'arrival', key: '-Ntow1', dateTime: '2026-03-29T07:20:00.000Z', localTime: '09:20',
  immatriculation: 'HB-TOW1', landingCount: 1,
};
const TOW_ROW = {
  kind: 'count_differs', status: 'open', sortTime: '2026-03-29T07:10:00.000Z', localTime: '09:10',
  detectionKind: 'mixed', registration: 'HBTOW1', sources: { ogn: true },
  detectionIds: { [TOW_IDS[0]]: true, [TOW_IDS[1]]: true }, counts: { recordedLandings: 1, detectedLandings: 4 },
  towPlane: true, movements: { 'arrivals_-Ntow1': TOW_REF },
};

// What the database holds for the day, with the fields the answer leaves out.
const STORED_DAY = {
  sources: {
    adsb: {
      ingestedAt: 1, ingestedBy: { job: 'movement-detection' }, schemaVersion: 1, count: 3,
      coverage: { ...COVERAGE, complete: true, scannedTraces: 61234, aircraft: 9 },
    },
  },
  detections: {
    [MISSING_ID]: { source: 'adsb', kind: 'takeoff', registration: 'HBXYZ', review: { status: 'open' } },
  },
  match: {
    seq: 5,
    computedAt: 1774771200000,
    summary: SUMMARY,
    groups: { g1: { detectionIds: { [MISSING_ID]: true } } },
    movements: { 'arrivals_-Ntow1': { ...TOW_REF, state: 'matched', rowId: 't_HBTOW1' } },
    rows: {
      [ROW_ID]: MISSING_ROW,
      [`s_${SUPERSEDED_ID}`]: {
        ...SUPERSEDED_ROW,
        review: { ...REVIEW, history: { h1: { status: 'open', at: 1000, by: BY } } },
      },
      t_HBTOW1: TOW_ROW,
    },
  },
};
const EXPECTED_DAY = {
  sources: { adsb: { count: 3, coverage: COVERAGE } },
  match: {
    summary: SUMMARY,
    rows: { [ROW_ID]: MISSING_ROW, [`s_${SUPERSEDED_ID}`]: SUPERSEDED_ROW, t_HBTOW1: TOW_ROW },
  },
};

// Twelve departures of HBXYZ on twelve days in key order: the oldest two of
// a pilot the newest ten do not hold, then three pilots; one anonymized
// arrival and a movement of another aircraft.
const PILOTS = {
  old: { firstname: 'Otto', lastname: 'Alt', email: 'otto@example.com' },
  erika: { firstname: 'Erika', lastname: 'Muster', email: 'erika@example.com' },
  hans: { firstname: 'Hans', lastname: 'Test', email: 'hans@example.com' },
  max: { firstname: 'Max', lastname: 'Beispiel' },
};
const OWNER_OF_DAY = ['old', 'old', 'max', 'max', 'hans', 'erika', 'max', 'hans', 'hans', 'erika', 'hans', 'erika'];
const hintDay = day => `2026-03-${String(day).padStart(2, '0')}`;
function hintMovements() {
  const departures = {};
  OWNER_OF_DAY.forEach((pilot, i) => {
    departures[`-Nh${String(i + 1).padStart(2, '0')}`] = {
      dateTime: `${hintDay(i + 1)}T10:00:00.000Z`, immatriculation: 'HBXYZ', phone: PHONE, ...PILOTS[pilot],
    };
  });
  departures['-Nh99'] = {
    dateTime: '2026-03-20T10:00:00.000Z', immatriculation: 'HBABC', phone: PHONE,
    firstname: 'Fritz', lastname: 'Fremd', email: 'fritz@example.com',
  };
  return departures;
}
const EXPECTED_HINTS = [
  { ...PILOTS.erika, lastDate: hintDay(12) },
  { ...PILOTS.hans, lastDate: hintDay(11) },
  { ...PILOTS.max, lastDate: hintDay(7) },
];

const CANDIDATE_PERSON = { firstname: 'Cora', lastname: 'Kandidat', email: 'cora@example.com', phone: PHONE };
const CANDIDATE_DEPARTURES = {
  '-Nc0': { dateTime: '2026-03-28T22:59:59.999Z', immatriculation: 'HBTST1', runway: '30', departureRoute: 'W', ...CANDIDATE_PERSON },
  '-Nc1': { dateTime: '2026-03-28T23:00:00.000Z', immatriculation: 'HBTST2', runway: '30', departureRoute: 'W', ...CANDIDATE_PERSON },
  '-Nc4': { dateTime: '2026-03-29T12:00:00.000Z', anonymized: true },
};
const CANDIDATE_ARRIVALS = {
  '-Nc2': {
    dateTime: '2026-03-29T21:59:59.999Z', immatriculation: 'HBTST3', arrivalRoute: 'circuits', landingCount: 3,
    ...CANDIDATE_PERSON,
  },
  '-Nc3': { dateTime: '2026-03-29T22:00:00.000Z', immatriculation: 'HBTST4', arrivalRoute: 'N', ...CANDIDATE_PERSON },
  '-Nh00': { dateTime: '2026-03-05T10:00:00.000Z', immatriculation: 'HBXYZ', anonymized: true },
};
const EXPECTED_CANDIDATES = [
  { type: 'departure', key: '-Nc1', time: '00:00', immatriculation: 'HBTST2', runway: '30', route: 'W' },
  { type: 'arrival', key: '-Nc2', time: '23:59', immatriculation: 'HBTST3', route: 'circuits', landingCount: 3 },
];

const TOKEN_CLAIMS = {
  'admin-uid': { email: 'admin@example.com', email_verified: true },
  'noflag-uid': { email: 'noflag@example.com', email_verified: true },
  'stale-uid': { email: 'stale@example.com', email_verified: true },
  'pilot-uid': { email: 'pilot@example.com', email_verified: true },
  guest: {},
};
const fakeAuth = () => ({
  verifyIdToken: async token => {
    const uid = String(token).replace(/^token-/, '');
    if (!token.startsWith('token-') || !TOKEN_CLAIMS[uid]) {
      throw Object.assign(new Error('Decoding Firebase ID token failed.'), { code: 'auth/argument-error' });
    }
    return { uid, ...TOKEN_CLAIMS[uid] };
  },
});

const isDataPath = p => /^\/?(movementDetections|departures|arrivals)(\/|$)/.test(String(p));
const normalized = p => `/${String(p).replace(/^\/+/, '')}`;

async function testRoutes() {
  console.log('the operator check routes end to end (lsze test)');
  const express = fromFunctions('express');
  const { initializeApp, deleteApp } = fromFunctions('firebase-admin/app');
  const { getDatabase } = fromFunctions('firebase-admin/database');
  const { listen } = require('../../functions/api/http/testing/listen');
  const { registerOperatorCheckRoutes } = require('../../functions/movementDetections');

  const namespace = 'demo-operator-check-routes';
  const env = await initializeTestEnvironment({
    projectId: namespace,
    database: { rules: JSON.stringify(rulesOf('lsze', 'test')) },
  });
  const credential = { getAccessToken: async () => ({ access_token: 'owner', expires_in: 3600 }) };
  const adminApp = initializeApp({ projectId: namespace, databaseURL: `https://${namespace}.firebaseio.com`, credential }, namespace);
  const adminDb = getDatabase(adminApp);

  await adminDb.ref().set({
    admins: { 'admin-uid': true, 'noflag-uid': true, 'stale-uid': false, guest: true },
    logins: {
      'admin-uid': { admin: true, movementDetectionVisible: true },
      'noflag-uid': { admin: true },
      'stale-uid': { admin: true, movementDetectionVisible: true },
      'pilot-uid': { movementDetectionVisible: true },
      guest: { movementDetectionVisible: true },
    },
    movementDetections: { days: { [DST_DATE]: STORED_DAY }, recomputeSeq: 5 },
    departures: { ...hintMovements(), ...CANDIDATE_DEPARTURES },
    arrivals: CANDIDATE_ARRIVALS,
  });

  // The server's database handle records every path it opens: the auth and
  // the adapters alike.
  const paths = [];
  const recordingDb = {
    ref: p => {
      paths.push(normalized(p === undefined ? '' : p));
      return adminDb.ref(p);
    },
  };
  const api = express();
  registerOperatorCheckRoutes(api, buildServerConfigFor('lsze', 'test'), { auth: fakeAuth, db: () => recordingDb });
  const server = await listen(api);

  const request = async (route, token) => {
    const response = await server.request(route, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    const text = await response.text();
    return { status: response.status, text, body: text ? JSON.parse(text) : null };
  };
  const asAdmin = route => request(route, 'token-admin-uid');
  const BASE = '/api/app/movement-detections';

  await check('the day answer holds only the whitelisted fields', async () => {
    const { status, body, text } = await asAdmin(`${BASE}/days/${DST_DATE}`);
    assert.strictEqual(status, 200, text);
    assert.deepStrictEqual(body, { date: DST_DATE, version: 5, day: EXPECTED_DAY });
    ['detections', 'groups', 'computedAt', '"seq"', 'ingestedBy', 'history', 'schemaVersion', 'scannedTraces']
      .forEach(word => assert.ok(!text.includes(word), `answer contains ${word}`));
  });

  await check('the version route answers the stored seq', async () => {
    const { status, body } = await asAdmin(`${BASE}/days/${DST_DATE}/version`);
    assert.strictEqual(status, 200);
    assert.deepStrictEqual(body, { date: DST_DATE, version: 5 });
  });

  await check('a recompute bumps the version of the day and of the version route', async () => {
    await adminDb.ref(`${DST_DAY}/match/seq`).set(6);
    assert.deepStrictEqual((await asAdmin(`${BASE}/days/${DST_DATE}/version`)).body, { date: DST_DATE, version: 6 });
    assert.strictEqual((await asAdmin(`${BASE}/days/${DST_DATE}`)).body.version, 6);
  });

  await check('a day without detections answers null', async () => {
    assert.deepStrictEqual((await asAdmin(`${BASE}/days/2026-03-30`)).body, { date: '2026-03-30', version: null, day: null });
    assert.deepStrictEqual((await asAdmin(`${BASE}/days/2026-03-30/version`)).body, { date: '2026-03-30', version: null });
  });

  await check('the row route answers the detection ids and the prefill only', async () => {
    const { status, body } = await asAdmin(`${BASE}/days/${DST_DATE}/rows/${ROW_ID}`);
    assert.strictEqual(status, 200);
    assert.deepStrictEqual(body, { row: { detectionIds: { [MISSING_ID]: true }, prefill: PREFILL } });
  });

  await check('the row route answers 404 for a missing row', async () => {
    const { status, body } = await asAdmin(`${BASE}/days/${DST_DATE}/rows/x_missing`);
    assert.strictEqual(status, 404);
    assert.deepStrictEqual(body, { error: { code: 'not-found', message: 'Not found', details: { reason: 'not-found' } } });
  });

  await check('the pilot hints come from the newest ten movements, newest first, without phone', async () => {
    const { status, body, text } = await asAdmin(`${BASE}/pilot-hints?registration=hb-xyz`);
    assert.strictEqual(status, 200, text);
    assert.deepStrictEqual(body, { hints: EXPECTED_HINTS });
    ['Otto', 'otto@example.com', 'Fritz', 'phone', PHONE].forEach(word => assert.ok(!text.includes(word), `answer contains ${word}`));
  });

  await check('the link candidates are the movements of the 23-hour day, in order', async () => {
    const { status, body, text } = await asAdmin(`${BASE}/days/${DST_DATE}/link-candidates`);
    assert.strictEqual(status, 200, text);
    assert.deepStrictEqual(body, { date: DST_DATE, candidates: EXPECTED_CANDIDATES });
    ['Cora', 'Kandidat', 'cora@example.com', 'phone', PHONE, '-Nc0', '-Nc3', '-Nc4']
      .forEach(word => assert.ok(!text.includes(word), `answer contains ${word}`));
  });

  await expectRefused('the same admin is refused a direct read of the day',
    get(ref(env.authenticatedContext('admin-uid', TOKEN_CLAIMS['admin-uid']).database(), DST_DAY)));

  const DENIED = { error: { code: 'permission-denied', message: 'Not available', details: { reason: 'movement-detection-not-visible' } } };
  const ADMINS_ONLY = { error: { code: 'permission-denied', message: 'Admins only', details: { reason: 'admin-required' } } };
  const SHARED = { error: { code: 'permission-denied', message: 'Not available', details: { reason: 'shared-session' } } };
  const ROUTES = [
    `${BASE}/days/${DST_DATE}`,
    `${BASE}/days/${DST_DATE}/version`,
    `${BASE}/days/${DST_DATE}/rows/${ROW_ID}`,
    `${BASE}/pilot-hints?registration=HBXYZ`,
    `${BASE}/days/${DST_DATE}/link-candidates`,
  ];
  const REFUSED = [
    ['the admin without the flag', 'token-noflag-uid', 403, DENIED, ['/admins/noflag-uid', '/logins/noflag-uid/movementDetectionVisible']],
    ['the disabled admin', 'token-stale-uid', 403, ADMINS_ONLY, ['/admins/stale-uid']],
    ['the pilot with the flag', 'token-pilot-uid', 403, ADMINS_ONLY, ['/admins/pilot-uid']],
    ['the guest listed in /admins', 'token-guest', 403, SHARED, ['/admins/guest']],
    ['an unknown token', 'not-a-token', 401, null, []],
  ];
  for (const [name, token, status, body, opened] of REFUSED) {
    for (const route of ROUTES) {
      await check(`${name} is refused ${route} and the server reads no data`, async () => {
        paths.length = 0;
        const answer = await request(route, token);
        assert.strictEqual(answer.status, status, answer.text);
        if (body) {
          assert.deepStrictEqual(answer.body, body);
        }
        assert.deepStrictEqual(paths.filter(isDataPath), []);
        assert.deepStrictEqual(paths, opened);
      });
    }
  }

  await server.close();
  await deleteApp(adminApp);
  await env.cleanup();
}

(async () => {
  await testLocks('lsze', true);
  await testLocks('lszm', false);
  await check('the routes run end to end', testRoutes);

  if (failures > 0) {
    console.error(`\n${failures} movement detection assertion(s) failed`);
    process.exit(1);
  }
  console.log('\nAll movement detection rule and route assertions passed');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
