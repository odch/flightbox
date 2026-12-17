/**
 * Emulator-based security-rules test for the account nodes: the logins, the
 * pilot profiles, the passkeys and the list of the logins with read access.
 * The app reads and changes them through the API (functions/account: GET
 * /users/me/session, /users/me/profile and /users/me/passkeys), so every
 * client is locked out of them, admins included; the Admin SDK of the
 * functions is not bound by the rules.
 *
 * The rules that read these nodes with root.child (CAN_SEE_ALL_MOVEMENTS
 * through HAS_READ_ACCESS) still work after the lock; the read of
 * logins/<uid>/movementDetectionVisible is covered in
 * movementDetections.rules.js.
 *
 * Run via: npm run test:rules  (starts the RTDB emulator, then runs this).
 */
'use strict';

const {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails,
} = require('@firebase/rules-unit-testing');
const {
  ref, set, get, update, query, orderByChild, startAt, limitToFirst,
} = require('firebase/database');

const projects = require('../../projects');
const { buildRules } = require('../../tasks/processFirebaseRules');
const { sanitizeForEmulator } = require('./emulatorRules');

const SYNCED_AT = '2026-12-13T10:00:00.000Z';

let failures = 0;
async function expect(label, shouldPass, promise) {
  try {
    await (shouldPass ? assertSucceeds(promise) : assertFails(promise));
    console.log(`  ✓ ${label}`);
  } catch (e) {
    failures++;
    console.error(`  ✗ ${label} — ${e.message}`);
  }
}

const NODES = ['logins', 'profiles', 'webauthnCredentials', 'settings/readAccess'];

// The value a client would write to a record of a node
const RECORD_VALUES = {
  logins: { admin: true, links: true, movementDetectionVisible: true },
  profiles: { firstname: 'Mallory', aircrafts: [{ immatriculation: 'HBEVL' }] },
  webauthnCredentials: { cred9: { publicKey: 'x', counter: 0, deviceName: 'Evil', createdAt: 1 } },
  'settings/readAccess': true,
};

// The value a client would write to a whole node
const NODE_VALUES = {
  logins: { 'mallory-uid': RECORD_VALUES.logins },
  profiles: { 'mallory-uid': RECORD_VALUES.profiles },
  webauthnCredentials: { 'mallory-uid': RECORD_VALUES.webauthnCredentials },
  'settings/readAccess': { 'mallory@example%2Ecom': true },
};

const CREDENTIAL = (deviceName) => ({ publicKey: 'x', counter: 0, deviceName, createdAt: 1 });

async function seed(env) {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.database();
    await set(ref(db, 'admins/admin-uid'), true);
    await set(ref(db, 'logins/admin-uid'), { admin: true, links: true });
    await set(ref(db, 'logins/alice-uid'), { links: false });
    await set(ref(db, 'logins/guest'), { links: false });
    await set(ref(db, 'logins/kiosk'), { hintsDismissable: false });
    await set(ref(db, 'settings/readAccess/operator@example%2Ecom'), true);
    await set(ref(db, 'settings/readAccess/alice@example%2Ecom'), true);
    await set(ref(db, 'settings/readAccess/shared@example%2Ecom'), true);
    await set(ref(db, 'profiles/alice-uid'), {
      firstname: 'Alice',
      aircrafts: [{ immatriculation: 'HBKOF' }],
      centralProfileSyncedAt: SYNCED_AT,
    });
    await set(ref(db, 'profiles/operator-uid'), { firstname: 'Otto', lastname: 'Operator' });
    await set(ref(db, 'profiles/admin-uid'), { firstname: 'Ada', lastname: 'Admin' });
    await set(ref(db, 'webauthnCredentials/alice-uid/cred1'), CREDENTIAL('Phone'));
    await set(ref(db, 'webauthnCredentials/admin-uid/cred1'), CREDENTIAL('Phone'));
    await set(ref(db, 'webauthnCredentials/operator-uid/cred1'), CREDENTIAL('Phone'));
    // a credential registered for the guest session before the fix
    await set(ref(db, 'webauthnCredentials/guest/cred2'), CREDENTIAL('Shared tablet'));
    await set(ref(db, 'departures/alice_departure'), {
      createdBy: 'alice@example.com',
      createdBy_orderKey: 'alice@example.com_1',
      negativeTimestamp: -1700000000000,
    });
  });
}

// uid and e-mail key of each role; the shared sessions carry a listed
// address, the strongest case for them
const ROLES = [
  { role: 'admin', uid: 'admin-uid', email: 'admin@example.com', key: 'admin@example%2Ecom' },
  { role: 'pilot', uid: 'alice-uid', email: 'alice@example.com', key: 'alice@example%2Ecom' },
  { role: 'read-access login', uid: 'operator-uid', email: 'operator@example.com', key: 'operator@example%2Ecom' },
  { role: 'guest', uid: 'guest', email: 'shared@example.com', key: 'shared@example%2Ecom' },
  { role: 'kiosk', uid: 'kiosk', email: 'shared@example.com', key: 'shared@example%2Ecom' },
  { role: 'unauthenticated', uid: null, email: null, key: null },
];

function databaseOf(env, { uid, email }) {
  return uid === null
    ? env.unauthenticatedContext().database()
    : env.authenticatedContext(uid, { email, email_verified: true }).database();
}

// The own record, the foreign one (alice-uid, or the operator's key for
// readAccess) and the whole node; the unauthenticated context has no own
// record.
function targetsOf(node, { uid, key }) {
  const own = node === 'settings/readAccess' ? key : uid;
  const foreignUid = uid === 'alice-uid' ? 'operator-uid' : 'alice-uid';
  const foreignKey = key === 'operator@example%2Ecom' ? 'alice@example%2Ecom' : 'operator@example%2Ecom';
  const foreign = node === 'settings/readAccess' ? foreignKey : foreignUid;
  const targets = [];
  if (own !== null) {
    targets.push({ target: 'own', path: `${node}/${own}`, value: RECORD_VALUES[node] });
  }
  targets.push({ target: 'a foreign', path: `${node}/${foreign}`, value: RECORD_VALUES[node] });
  targets.push({ target: 'the whole', path: node, value: NODE_VALUES[node] });
  return targets;
}

async function testLockedNodes(env) {
  for (const context of ROLES) {
    const db = databaseOf(env, context);
    const { role } = context;
    for (const node of NODES) {
      for (const { target, path, value } of targetsOf(node, context)) {
        await expect(`${role} cannot read ${target} ${node}`, false, get(ref(db, path)));
        await expect(`${role} cannot write ${target} ${node}`, false, set(ref(db, path), value));
        await expect(`${role} cannot remove ${target} ${node}`, false, set(ref(db, path), null));
      }
    }
    // The write the rules allowed a pilot before the lock
    const profile = context.uid === null ? 'profiles/alice-uid' : `profiles/${context.uid}`;
    await expect(`${role} cannot update the language of ${context.uid === null ? 'a' : 'its own'} profile`, false,
      update(ref(db, profile), { language: 'en' }));
    await expect(`${role} cannot set centralProfileSyncedAt`, false,
      update(ref(db, profile), { centralProfileSyncedAt: '2027-01-01T00:00:00.000Z' }));
  }
}

async function testUnchangedState(env) {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.database();
    const [logins, profiles, credentials, readAccess] = await Promise.all(
      NODES.map((node) => get(ref(db, node)).then((snapshot) => snapshot.val()))
    );
    const unchanged = (() => {
      try {
        return isSeeded(logins, profiles, credentials, readAccess);
      } catch (e) {
        return false;
      }
    })();
    await expect('no client write reached the account nodes', true,
      unchanged ? Promise.resolve() : Promise.reject(new Error('account nodes changed')));
  });
}

function isSeeded(logins, profiles, credentials, readAccess) {
  return JSON.stringify(logins) === JSON.stringify({
    'admin-uid': { admin: true, links: true },
    'alice-uid': { links: false },
    guest: { links: false },
    kiosk: { hintsDismissable: false },
  })
    && profiles['alice-uid'].firstname === 'Alice'
    && profiles['alice-uid'].language === undefined
    && profiles['alice-uid'].centralProfileSyncedAt === SYNCED_AT
    && profiles['mallory-uid'] === undefined
    && Object.keys(credentials).sort().join() === 'admin-uid,alice-uid,guest,operator-uid'
    && Object.keys(credentials['alice-uid']).join() === 'cred1'
    && Object.keys(readAccess).sort().join()
      === 'alice@example%2Ecom,operator@example%2Ecom,shared@example%2Ecom';
}

async function testProject(name, { personal }) {
  console.log(`account nodes (${name}, ${personal ? 'personal' : 'shared'} access)`);
  const rules = buildRules(projects.load(name), { env: 'test', project: name });
  for (const node of NODES) {
    const path = node.split('/');
    const actual = path.reduce((tree, key) => tree && tree[key], rules.rules);
    if (JSON.stringify(actual) !== JSON.stringify({ '.read': false, '.write': false })) {
      failures++;
      console.error(`  ✗ ${name} rules lock ${node} — ${JSON.stringify(actual)}`);
    }
  }
  sanitizeForEmulator(rules);
  const env = await initializeTestEnvironment({
    projectId: `demo-account-${name}`,
    database: { rules: JSON.stringify(rules) },
  });
  await seed(env);

  await testLockedNodes(env);
  await testUnchangedState(env);

  if (personal) {
    // HAS_READ_ACCESS reads the locked node with root.child
    const operator = databaseOf(env, { uid: 'operator-uid', email: 'operator@example.com' });
    const carol = databaseOf(env, { uid: 'carol-uid', email: 'carol@example.com' });
    const unboundedQuery = (db) =>
      query(ref(db, 'departures'), orderByChild('negativeTimestamp'), startAt(-9999999999999), limitToFirst(20));
    await expect('a verified listed login still reads all departures (unbounded query)', true,
      get(unboundedQuery(operator)));
    await expect('a verified login that is not listed still cannot read all departures', false,
      get(unboundedQuery(carol)));
  }

  await env.cleanup();
}

(async () => {
  await testProject('lszm', { personal: true });
  await testProject('lspv', { personal: false });

  if (failures > 0) {
    console.error(`\n${failures} rule assertion(s) failed`);
    process.exit(1);
  }
  console.log('\nAll account node rule assertions passed');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
