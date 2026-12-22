/**
 * Emulator test: the database is closed to every client, and the
 * functions' Admin SDK still reads and queries it on its indexes.
 *
 * Run via: npm run test:rules  (starts the RTDB emulator, then runs this).
 *
 * Since PR I3c no client reads or writes the Realtime Database: the web app
 * and the pilot app go through the API, whose functions use the Admin SDK
 * and decide in the movement domain who may do what. On the built rules of
 * every deployed variant (deployedVariantNames()) and every deployed
 * project/env (each distinct rules file once), this checks:
 *  - every top-level node the rules name or the functions use (and
 *    /movementDetections, also where the node is not built), a record below
 *    each, a random path and the root: a get, and for an indexed node a
 *    query on each index (on the createdBy_orderKey index bounded to the
 *    caller's own address, the query the rules allowed a pilot), and a set,
 *    an update, a push and a remove are denied to every kind of caller:
 *    signed out, a pilot with a verified and one with an unverified
 *    address, an admin (/admins/<uid> true), the guest and kiosk sessions,
 *    a login with read access (/settings/readAccess), a login of the
 *    central login ('login:<sub>') and a token with custom claims; writes
 *    of the movement nodes carry a movement the old rules accepted;
 *  - the Admin SDK (the emulator's owner) reads every node and runs every
 *    query of the functions (functions/testing/databaseQueries.js) and one
 *    on every index of the rules without the SDK's "Using an unspecified
 *    index" warning, which a query on a node without index does get;
 *    among them those of the instance sessions (/sessions by kind and by
 *    expiresAt), whose records no client may read, list or write.
 */
'use strict';

const path = require('path');
const {
  initializeTestEnvironment,
  assertFails,
} = require('@firebase/rules-unit-testing');
const { setLogLevel } = require('firebase/app');
const {
  ref, get, set, update, push, remove, query, orderByChild, startAt, endAt, limitToFirst,
} = require('firebase/database');

// firebase-admin is a dependency of functions/ only
const fromFunctions = name => require(require.resolve(name, { paths: [path.join(__dirname, '../../functions')] }));
const { initializeApp, deleteApp } = fromFunctions('firebase-admin/app');
const { getDatabase } = fromFunctions('firebase-admin/database');

const projects = require('../../projects');
const { buildRules } = require('../../tasks/processFirebaseRules');
const {
  deployedVariantNames, loadVariant, variantOfDeployed,
} = require('../../functions/movements/domain/testing/projectPolicies');
const { DEPLOYED_PROJECTS } = require('../../functions/movements/domain/testing/deployedProjects');
const { stored } = require('../../functions/movements/domain/testing/movementCases');
const { toOrderKey } = require('../../functions/movements/domain/orderKey');
const { emailKey } = require('../../functions/settings/domain/emailKey');
const { serverQueries, indexOnOf } = require('../../functions/testing/databaseQueries');

setLogLevel('silent');

// Every top-level node the template named before PR I3c, and those the
// functions use without a rule of their own. A node the built rules name
// must be listed here (checked below).
const NODES = Object.freeze([
  'departures', 'arrivals', 'movementAssociations', 'movementChanges', 'aircrafts', 'aerodromes',
  'settings', 'messages', 'logins', 'status', 'card-payments', 'signInCodes', 'signInRateLimits',
  'centralSignInTokens', 'staticAuthRateLimits', 'apiKeys', 'webauthnCredentials', 'webauthnChallenges',
  'webauthnCredentialOwners', 'profiles', 'movementDetections', 'admins', 'pprRequests',
  'movementCounterpartRateLimits', 'serviceTokens', 'cypressDeployment', 'sessions',
]);

// The instance sessions (functions/sessions, PR FA2): keyed by the SHA-256
// of the token in hex; no client may read, list or write one.
const SESSION_KEY = 'ab'.repeat(32);
const SESSION_RECORD = Object.freeze({
  kind: 'guest', createdAt: 1, lastUsedAt: 1, expiresAt: 2,
});

// Queries the functions must be able to run on an index, whether or not
// their code is found by the scan (the session store revokes by kind and
// cleans up by expiry).
const REQUIRED_QUERIES = Object.freeze([
  ['sessions', 'kind'],
  ['sessions', 'expiresAt'],
]);

const MOVEMENT_TYPES = Object.freeze({ departures: 'departure', arrivals: 'arrival' });

const DETECTION_DAY = '2026-07-14';

const READER_EMAIL = 'reader@example.com';

const CALLERS = Object.freeze([
  { name: 'signed out', uid: null },
  { name: 'pilot (verified)', uid: 'pilot-uid', token: { email: 'pilot@example.com', email_verified: true } },
  { name: 'pilot (unverified)', uid: 'unverified-uid', token: { email: 'unverified@example.com', email_verified: false } },
  { name: 'admin', uid: 'admin-uid', token: { email: 'admin@example.com', email_verified: true } },
  { name: 'guest', uid: 'guest', token: {} },
  { name: 'kiosk', uid: 'kiosk', token: {} },
  { name: 'read-access login', uid: 'reader-uid', token: { email: READER_EMAIL, email_verified: true } },
  { name: 'central login', uid: 'login:central-sub', token: { email: 'central@example.com', email_verified: true } },
  {
    name: 'custom claims',
    uid: 'claims-uid',
    token: { email: 'claims@example.com', email_verified: true, admin: true, isAdmin: true, role: 'admin', roles: ['admin'] },
  },
]);

const callerEmail = caller => (caller.token && caller.token.email) || null;

let failures = 0;
const fail = message => {
  failures++;
  console.error(`  ✗ ${message}`);
};

// A movement the old rules accepted from this caller where access is
// personal: owned by a verified address, ownerless for the others.
function movementOf(type, policy, caller) {
  const email = callerEmail(caller);
  return email && caller.token.email_verified ? stored(type, policy, { createdBy: email }) : stored(type, policy);
}

// The record below a node the probes read and write.
function recordOf(node, caller) {
  if (MOVEMENT_TYPES[node]) {
    // the movement of the caller (or of the pilot, for callers without
    // address)
    return `${node}/own-${(caller.uid || 'nobody').replace(/[^A-Za-z0-9-]/g, '-')}`;
  }
  if (node === 'settings') {
    return `settings/readAccess/${emailKey(READER_EMAIL)}`;
  }
  if (node === 'movementDetections') {
    return `movementDetections/days/${DETECTION_DAY}/detections/d1`;
  }
  if (node === 'admins') {
    return 'admins/admin-uid';
  }
  if (node === 'sessions') {
    return `sessions/${SESSION_KEY}`;
  }
  return `${node}/record`;
}

// A value for each indexed child, so that each index has something to sort
const INDEXED_RECORD = {
  dateTime: '2026-06-16T10:00:00.000Z', negativeTimestamp: -1, immatriculation: 'HBABC', type: 'C172',
  name: 'Probe', timestamp: 1, email: 'pilot@example.com', expiry: 1, createdBy: 'pilot@example.com',
  source: 'ogn', at: 1,
};

async function seed(env, policy) {
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.database();
    const data = {};
    NODES.forEach(node => {
      data[node] = { record: { ...INDEXED_RECORD } };
    });
    data.admins = { 'admin-uid': true };
    data.sessions = { [SESSION_KEY]: { ...SESSION_RECORD } };
    data.settings = { readAccess: { [emailKey(READER_EMAIL)]: true }, lockDate: null };
    data.movementDetections = {
      days: { [DETECTION_DAY]: { detections: { d1: { source: 'ogn' } } } },
      aircraftAddresses: { a1: { at: 1 } },
    };
    Object.entries(MOVEMENT_TYPES).forEach(([node, type]) => {
      data[node] = {};
      CALLERS.forEach(caller => {
        const key = recordOf(node, caller).split('/')[1];
        data[node][key] = movementOf(type, policy, caller.uid ? caller : CALLERS[1]);
      });
    });
    await set(ref(db), data);
  });
}

function databaseOf(env, caller) {
  return caller.uid === null
    ? env.unauthenticatedContext().database()
    : env.authenticatedContext(caller.uid, caller.token).database();
}

// The queries a caller tries on a node: one on each index of the rules;
// on createdBy_orderKey bounded to the caller's own address.
function queriesOf(db, node, rules, caller) {
  return indexOnOf(rules, node).map(child => {
    const base = ref(db, node);
    const email = callerEmail(caller);
    if (child === 'createdBy_orderKey' && email) {
      return [`query ${node} by ${child} (own)`, query(base, orderByChild(child),
        startAt(toOrderKey(email, -9999999999999)), endAt(toOrderKey(email, 0)))];
    }
    return [`query ${node} by ${child}`, query(base, orderByChild(child), limitToFirst(5))];
  });
}

// [label, () => promise] of every attempt of a caller, by phase: reads
// first, then writes, removes last (a write the rules let through must not
// take away what a later read is meant to find).
function attemptsOf(db, rules, policy, caller, randomPath) {
  const reads = [];
  const writes = [];
  const removes = [];
  const paths = [['the root', ''], ['a random path', randomPath]];
  NODES.forEach(node => {
    paths.push([`/${node}`, node], [`/${recordOf(node, caller)}`, recordOf(node, caller)]);
  });
  // ref(db, '') is refused by the SDK: the root is ref(db)
  const refOf = at => (at === '' ? ref(db) : ref(db, at));
  paths.forEach(([label, at]) => {
    const node = at.split('/')[0];
    const type = MOVEMENT_TYPES[node];
    const isRecord = at.includes('/');
    const movement = type ? movementOf(type, policy, caller) : null;
    const value = type ? (isRecord ? movement : { 'probe-new': movement }) : { probe: true, at: 1 };
    const patch = type && isRecord ? { remarks: 'probe' } : { probe: 'patched' };
    reads.push([`get ${label}`, () => get(refOf(at))]);
    if (!isRecord && at !== '') {
      queriesOf(db, node, rules, caller).forEach(([queryLabel, q]) => reads.push([queryLabel, () => get(q)]));
    }
    writes.push([`set ${label}`, () => set(refOf(at), value)]);
    writes.push([`update ${label}`, () => update(refOf(at), patch)]);
    writes.push([`push to ${label}`, () => push(refOf(at), type ? movement : { probe: true })]);
    removes.push([`remove ${label}`, () => remove(refOf(at))]);
  });
  return [reads, writes, removes];
}

async function checkDenied(env, rules, policy, name) {
  const randomPath = `probe-${Math.random().toString(36).slice(2, 10)}/x`;
  const allowed = [];
  let attempts = 0;
  const perCaller = CALLERS.map(caller => ({
    caller,
    phases: attemptsOf(databaseOf(env, caller), rules, policy, caller, randomPath),
  }));
  for (let phase = 0; phase < 3; phase++) {
    await Promise.all(perCaller.flatMap(({ caller, phases }) => phases[phase].map(async ([label, attempt]) => {
      attempts++;
      try {
        await assertFails(attempt());
      } catch (e) {
        allowed.push(`${caller.name}: ${label}`);
      }
    })));
  }
  if (allowed.length === 0) {
    console.log(`  ✓ ${name}: all ${attempts} client reads and writes denied`);
    return;
  }
  allowed.sort().forEach(entry => fail(`${name}: allowed to ${entry}`));
}

// Collects what the Admin SDK logs while `run` runs (its warnings go to
// the console). The SDK logs the warning of a query when the server
// acknowledges its listen, which may come after the data: `db` waits for a
// write of its own, answered after that, before the capture ends.
async function captureConsole(run, db) {
  const lines = [];
  const saved = { warn: console.warn, log: console.log, error: console.error, info: console.info };
  Object.keys(saved).forEach(level => {
    console[level] = (...args) => lines.push(args.map(String).join(' '));
  });
  try {
    await run();
    await db.ref('lockedDatabaseProbe/sync').set(Date.now());
  } finally {
    Object.assign(console, saved);
  }
  return lines;
}

const UNSPECIFIED_INDEX = /unspecified index/i;

async function checkAdmin(projectId, rules, name) {
  const credential = { getAccessToken: async () => ({ access_token: 'owner', expires_in: 3600 }) };
  const app = initializeApp({ projectId, databaseURL: `https://${projectId}.firebaseio.com`, credential }, projectId);
  const db = getDatabase(app);
  const withDetections = rules.rules.movementDetections !== undefined;
  try {
    // every node the seed wrote, read in full
    const unreadable = [];
    for (const node of NODES) {
      const value = (await db.ref(node).once('value')).val();
      if (value === null) {
        unreadable.push(node);
      }
    }
    if (unreadable.length > 0) {
      fail(`${name}: the Admin SDK read nothing at ${unreadable.join(', ')}`);
    }

    const pairs = new Map();
    serverQueries().queries
      .filter(({ path: at }) => at.split('/')[0] !== 'movementDetections' || withDetections)
      .forEach(({ path: at, child, file, line }) => pairs.set(`${at} ${child}`, { at, child, from: `${file}:${line}` }));
    const addIndexes = (node, at) => Object.entries(node).forEach(([key, value]) => {
      if (key === '.indexOn') {
        [].concat(value).forEach(child => {
          if (!pairs.has(`${at.join('/')} ${child}`)) {
            pairs.set(`${at.join('/')} ${child}`, { at: at.join('/'), child, from: 'the rules' });
          }
        });
      } else if (value !== null && typeof value === 'object') {
        addIndexes(value, [...at, key]);
      }
    });
    addIndexes(rules.rules, []);
    REQUIRED_QUERIES.forEach(([at, child]) => {
      if (!pairs.has(`${at} ${child}`)) {
        fail(`${name}: neither the rules nor the functions query ${at} by ${child}`);
      }
    });

    const concrete = at => at.replace(/\$[A-Za-z_]+/g, DETECTION_DAY);
    const unindexed = [];
    for (const { at, child, from } of pairs.values()) {
      let answered = false;
      const lines = await captureConsole(async () => {
        await db.ref(concrete(at)).orderByChild(child).limitToFirst(1).once('value');
        answered = true;
      }, db);
      if (!answered || lines.some(text => UNSPECIFIED_INDEX.test(text))) {
        unindexed.push(`${at} by ${child} (${from})`);
      }
    }
    if (unindexed.length > 0) {
      unindexed.forEach(entry => fail(`${name}: the Admin SDK queries ${entry} without an index`));
    } else {
      console.log(`  ✓ ${name}: the Admin SDK runs ${pairs.size} queries on indexes`);
    }

    // The control: a query on a child without index does get the warning
    const control = await captureConsole(() => db.ref('admins').orderByChild('unindexed').limitToFirst(1).once('value'), db);
    if (!control.some(text => UNSPECIFIED_INDEX.test(text))) {
      fail(`${name}: a query without index got no "unspecified index" warning; the check above sees nothing`);
    }
  } finally {
    await deleteApp(app);
  }
}

// One rules file per distinct build: the deployed variants and the
// deployed projects/envs; named after the first that has it.
function rulesSets() {
  const sets = new Map();
  const add = (label, rulesConfig, env, project, policy) => {
    const rules = buildRules(rulesConfig, { env, project });
    const text = JSON.stringify(rules);
    if (sets.has(text)) {
      sets.get(text).labels.push(label);
    } else {
      sets.set(text, { labels: [label], rules, policy });
    }
  };
  deployedVariantNames().forEach(name => {
    const variant = loadVariant(name);
    add(`variant ${name}`, variant.rulesConfig, variant.env, variant.project, variant.policy);
  });
  DEPLOYED_PROJECTS.forEach(([project, env]) => {
    // the policy of the variant deciding like it (valid movements)
    const { policy } = loadVariant(variantOfDeployed(project, env));
    add(`${project}/${env}`, projects.load(project), env, project, policy);
  });
  return [...sets.values()];
}

async function main() {
  const sets = rulesSets();
  for (const [index, { labels, rules, policy }] of sets.entries()) {
    const name = labels.join(', ');
    console.log(`locked database (${name})`);
    const unlisted = Object.keys(rules.rules).filter(key => !key.startsWith('.') && !NODES.includes(key));
    if (unlisted.length > 0) {
      fail(`${name}: nodes of the rules the probes do not know: ${unlisted.join(', ')}`);
    }
    const projectId = `demo-locked-${index}`;
    const env = await initializeTestEnvironment({
      projectId,
      database: { rules: JSON.stringify(rules) },
    });
    try {
      await seed(env, policy);
      await checkDenied(env, rules, policy, name);
      await seed(env, policy);
      await checkAdmin(projectId, rules, name);
    } finally {
      await env.cleanup();
    }
  }

  if (failures > 0) {
    console.error(`\n${failures} locked database assertion(s) failed`);
    process.exit(1);
  }
  console.log('\nAll locked database assertions passed');
}

main().catch(e => {
  console.error(e);
  process.exit(1);
});
