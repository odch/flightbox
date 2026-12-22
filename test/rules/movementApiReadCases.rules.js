/**
 * Emulator run: the movement reads of the central login's API (GET
 * /app/movements, functions/movements/application/listMovements.js; GET
 * /app/movements/<type>/<key> for its tokens, getMovement.js) with the
 * real use cases and the real repository adapter
 * (adapters/rtdbMovementRepository.js, Admin SDK) on the emulator,
 * against the written-out read cases.
 *
 * Run via: npm run test:rules  (starts the RTDB emulator, then runs this).
 *
 * The repository reads with the Admin SDK (no caller to read as), and the
 * database rules lock every client out (PR I3c), so the use cases are the
 * only gate and the case table of
 * functions/movements/application/testing/apiReadCases.js (the readers of
 * domain/testing/readCases.js and callers of the central login) is the
 * definition of who reads what. For every variant of
 * deployedVariantNames() and every reader of that table, on the real
 * queries (createdBy_orderKey, negativeTimestamp) and the association
 * reads of the adapter:
 *  - the reader facts the adapter loads are those of the table;
 *  - the list (also with mine) gives exactly the rows of the reader's scope,
 *    written out in apiReadCases.js, and in the own scope no row of another
 *    creator (a prefix-sharing address whose order keys sort into the own
 *    range, the address in other letter case);
 *  - the key of an associated movement is given exactly where the reader
 *    may read that movement: a reader who sees all any, else only one
 *    created with exactly the reader's address;
 *  - one movement by its key is given exactly where it exists and the
 *    reader may read it (the same rule); guest and kiosk get none, nor
 *    does a reader whose scope is none.
 * Only the app user lookup of the central login is faked. The use case
 * specs (listMovements.spec.js, getMovement.spec.js) pin the same table
 * on a repository that reads everything; this run pins it on the real
 * adapter and the emulator's query semantics.
 */
'use strict';

const assert = require('assert');
const path = require('path');

const fromFunctions = name => require(require.resolve(name, { paths: [path.join(__dirname, '../../functions')] }));
const { initializeApp, deleteApp } = fromFunctions('firebase-admin/app');
const { getDatabase } = fromFunctions('firebase-admin/database');

const { emulatorRulesFor } = require('./emulatorRules');
const { request, loadRules } = require('./emulatorWrites');
const { deployedVariantNames, loadVariant } = require('../../functions/movements/domain/testing/projectPolicies');
const { ADMIN_SEED, READ_ACCESS_SEED } = require('../../functions/movements/domain/testing/readCases');
const cases = require('../../functions/movements/application/testing/apiReadCases');
const { listMovements } = require('../../functions/movements/application/listMovements');
const { getMovement } = require('../../functions/movements/application/getMovement');
const { createRtdbMovementRepository } = require('../../functions/movements/adapters/rtdbMovementRepository');
const { createAppUsers } = require('../../functions/api/appUser');

const {
  ALL, OWN, NONE, REFUSED, FROM, TO, PATHS, ROWS, ASSOCIATIONS, APP_USERS,
  storedMovements, apiReaders, expectedListKeys, createdByOf, accessOf,
} = cases;

const NAMESPACE = 'demo-movement-api-read-cases';
const SHARED_SESSION = { ok: false, code: 'permission-denied', reason: 'shared-session' };

// Firebase Auth finds a user by e-mail without regard to letter case.
const fakeAuth = () => ({
  getUserByEmail: async email => {
    const found = Object.entries(APP_USERS).find(([address]) => address.toLowerCase() === String(email).toLowerCase());
    if (!found) {
      throw Object.assign(new Error('no user'), { code: 'auth/user-not-found' });
    }
    return { disabled: false, ...found[1] };
  },
});

let failures = 0;
async function check(label, test) {
  try {
    await test();
  } catch (e) {
    failures++;
    console.error(`  ✗ ${label} — ${e.message}`);
  }
}

const refId = (type, key) => `${type}/${key}`;
const associationOf = (type, key) => ASSOCIATIONS[PATHS[type]][key];

// Whether the reader may read the stored movement type/key in full, as
// the table defines it: a reader who sees all any, a reader whose scope is
// none (or who is refused) none, any other only one created with exactly
// its address (apiReadCases.createdByOf: no owner for an ownerless or
// anonymized row).
function readableFor({ actor, scope }) {
  const seesAll = scope[0] === ALL;
  const readsNothing = scope[0] === NONE || scope[0] === REFUSED;
  return (type, key) => !readsNothing && (seesAll || createdByOf(type, key) === actor.email);
}

async function seed(policy) {
  const stored = storedMovements(policy);
  await request(NAMESPACE, 'PUT', '', {
    admins: ADMIN_SEED,
    settings: { readAccess: READ_ACCESS_SEED },
    departures: stored.departures,
    arrivals: stored.arrivals,
    movementAssociations: ASSOCIATIONS,
  });
  return stored;
}

async function checkList({ label, repository, policy, actor, scope, mine, readable, stored }) {
  let result;
  await check(`${label}: the list answers`, async () => {
    result = await listMovements({ repository, policy, actor, fromMs: FROM, toMs: TO, mine });
  });
  if (result === undefined) {
    return;
  }
  if (scope === REFUSED) {
    await check(`${label}: the list refuses the shared session`, async () => {
      assert.deepStrictEqual(result, SHARED_SESSION);
    });
    return;
  }
  const given = result.movements.map(m => refId(m.type, m.key)).sort();

  await check(`${label}: the list gives the rows of the scope ${scope}`, async () => {
    assert.deepStrictEqual(given, expectedListKeys(scope, actor.email));
  });

  await check(`${label}: no row of another creator in the own scope`, async () => {
    if (scope === OWN) {
      result.movements.forEach(movement => {
        assert.strictEqual(stored[PATHS[movement.type]][movement.key].createdBy, actor.email, refId(movement.type, movement.key));
      });
    }
  });

  await check(`${label}: the key of an associated movement exactly where the reader may read it`, async () => {
    for (const movement of result.movements) {
      const association = associationOf(movement.type, movement.key);
      if (association && association.type !== 'none') {
        const expected = readable(association.type, association.key) ? association.key : undefined;
        assert.deepStrictEqual(
          [refId(movement.type, movement.key), movement.associatedMovement && movement.associatedMovement.key],
          [refId(movement.type, movement.key), expected]);
      }
    }
  });
}

async function checkSingle({ label, repository, policy, actor, readable, stored }) {
  const targets = [...ROWS.map(([type, key]) => [type, key]), ['departure', 'missing'], ['arrival', 'missing']];
  for (const [type, key] of targets) {
    await check(`${label}: one movement ${refId(type, key)}`, async () => {
      const result = await getMovement({ repository, policy, actor, type, key });
      const exists = stored[PATHS[type]][key] !== undefined;
      const allowed = exists && readable(type, key);
      if (actor.isGuest === true || actor.isKiosk === true) {
        assert.strictEqual(result, null, 'guest and kiosk get none');
        return;
      }
      assert.strictEqual(result !== null, allowed, result === null ? 'not given, though the reader may read it' : 'given, though the reader may not read it');
      if (result !== null) {
        assert.deepStrictEqual([result.movement.type, result.movement.key], [type, key]);
        const partner = result.movement.associatedMovement;
        if (partner && typeof partner.key === 'string') {
          assert.ok(readable(partner.type, partner.key), `associated ${refId(partner.type, partner.key)}`);
        }
      }
    });
  }
}

async function runVariant(variantName) {
  const { project, env: projectEnv, rulesConfig, policy } = loadVariant(variantName);
  const before = failures;
  await loadRules(NAMESPACE, JSON.parse(emulatorRulesFor(rulesConfig, { env: projectEnv, project })));
  const stored = await seed(policy);

  const credential = { getAccessToken: async () => ({ access_token: 'owner', expires_in: 3600 }) };
  const app = initializeApp({
    projectId: NAMESPACE, databaseURL: `https://${NAMESPACE}.firebaseio.com`, credential,
  }, `api-read-cases-${variantName}`);
  const adminDb = getDatabase(app);
  const repository = createRtdbMovementRepository({ db: () => adminDb, appUsers: createAppUsers({ authMode: 'firebase', auth: fakeAuth }) });

  for (const reader of apiReaders(policy)) {
    const { name, actor, scope } = reader;
    const label = `${variantName}, ${name}`;
    await check(`${label}: the reader facts of the seeds`, async () => {
      assert.deepStrictEqual(await repository.loadReaderFacts(actor), reader.facts);
    });
    const readable = readableFor(reader);
    const context = { repository, policy, actor, readable, stored };
    await checkList({ ...context, label, scope: scope[0], mine: false });
    await checkList({ ...context, label: `${label}, mine`, scope: scope[1], mine: true });
    await checkSingle({ ...context, label });
  }

  await deleteApp(app);
  const failed = failures - before;
  console.log(`${variantName} (${project}, ${projectEnv}, ${accessOf(policy)} access): ${failed === 0 ? 'every reader as in the table' : `${failed} failure(s)`}`);
}

(async () => {
  assert.ok(process.env.FIREBASE_DATABASE_EMULATOR_HOST, 'FIREBASE_DATABASE_EMULATOR_HOST is not set; run via npm run test:rules');
  for (const variantName of deployedVariantNames()) {
    await runVariant(variantName);
  }
  if (failures > 0) {
    console.error(`\n${failures} case(s) where the movement API reads give other than the read cases`);
    process.exit(1);
  }
  console.log('\nThe movement API reads give every reader exactly what the read cases say');
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
