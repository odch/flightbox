/**
 * Emulator test: the movement delete of the app API (deleteMovementIf of
 * functions/movements/adapters/rtdbMovementRepository.js) on firebase-admin
 * against the Realtime Database emulator.
 *
 * Run via: npm run test:rules  (starts the RTDB emulator, then runs this).
 *
 * The delete is an Admin SDK transaction; the domain decides on the value it
 * is called with (decide). The unit tests run it on a mock of the SDK; this
 * checks the SDK's behaviour the adapter relies on:
 *  - on an instance with nothing cached the SDK calls the update first with
 *    null; the no-op it returns is checked by the server and the update runs
 *    again with the stored movement; the delete resolves with the decision
 *    on that last value;
 *  - a refused delete keeps the movement, and a read of it on the same
 *    instance while the transaction runs gets the stored movement, not the
 *    null of the first attempt (applyLocally false: no attempt goes into
 *    the instance's cache, so no other request sees the movement as gone
 *    while a delete is refused or not yet committed);
 *  - an allowed delete, decided the same way, removes it;
 *  - a delete of a missing movement decides on null only.
 * Each delete runs on a new firebase-admin app (nothing cached), each run on
 * its own key; a separate app seeds and reads the stored values.
 */
'use strict';

const assert = require('assert');
const path = require('path');

const fromFunctions = name => require(require.resolve(name, { paths: [path.join(__dirname, '../../functions')] }));
const { initializeApp, deleteApp } = fromFunctions('firebase-admin/app');
const { getDatabase } = fromFunctions('firebase-admin/database');

const { createRtdbMovementRepository } = require('../../functions/movements/adapters/rtdbMovementRepository');

const NAMESPACE = 'demo-movement-delete';
const EMULATOR_HOST = process.env.FIREBASE_DATABASE_EMULATOR_HOST;
const PATHS = { departure: 'departures', arrival: 'arrivals' };
// Runs per movement type (a refused, then an allowed delete).
const RUNS = 5;

const MOVEMENT = {
  createdBy: 'pilot@example.com',
  immatriculation: 'HBKOF',
  dateTime: '2026-11-20T14:30:00.000Z',
  negativeTimestamp: -Date.parse('2026-11-20T14:30:00.000Z'),
  lastname: 'Beispiel',
};
const OK = { ok: true };
const LOCKED = { ok: false, code: 'failed-precondition', reason: 'movement-locked' };
const NOT_FOUND = { ok: false, code: 'not-found', reason: 'not-found' };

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

// Asserts `test` on the result of every run; names how many runs failed.
function everyRun(runs, test) {
  const failed = runs.map(run => {
    try {
      test(run);
      return null;
    } catch (e) {
      return e.message;
    }
  }).filter(message => message !== null);
  assert.ok(failed.length === 0, `${failed.length} of ${runs.length} runs: ${failed[0]}`);
}

const credential = { getAccessToken: async () => ({ access_token: 'owner', expires_in: 3600 }) };
let appCount = 0;
function newApp() {
  appCount++;
  return initializeApp({
    projectId: NAMESPACE,
    databaseURL: `https://${NAMESPACE}.firebaseio.com`,
    credential,
  }, `movement-delete-${appCount}`);
}

// A decide that refuses (allow false) or allows the delete of a stored
// movement and records the values it was called with.
function recordingDecide(allow) {
  const seen = [];
  const decide = (current) => {
    seen.push(current);
    if (current === null) {
      return NOT_FOUND;
    }
    return allow ? OK : LOCKED;
  };
  return { decide, seen };
}

// A repository on a new app: nothing cached.
function newRepository() {
  const app = newApp();
  const db = getDatabase(app);
  return { app, db, repository: createRtdbMovementRepository({ db: () => db, rest: {} }) };
}

// A refused delete with a read of the movement on the same app started
// right after it, then an allowed delete on another new app.
async function refusedThenAllowed(store, type, run) {
  const key = `${type}-${run}`;
  const movementPath = `${PATHS[type]}/${key}`;
  await store.ref(movementPath).set(MOVEMENT);
  const first = newRepository();
  const refused = recordingDecide(false);
  const [refusal, concurrentRead] = await Promise.all([
    first.repository.deleteMovementIf(type, key, refused.decide),
    first.db.ref(movementPath).once('value').then(snapshot => snapshot.val()),
  ]);
  await deleteApp(first.app);
  const storedAfterRefusal = (await store.ref(movementPath).once('value')).val();
  const second = newRepository();
  const allowed = recordingDecide(true);
  const permission = await second.repository.deleteMovementIf(type, key, allowed.decide);
  await deleteApp(second.app);
  const storedAfterDelete = (await store.ref(movementPath).once('value')).val();
  return {
    refusal, refusedSeen: refused.seen, concurrentRead, storedAfterRefusal,
    permission, allowedSeen: allowed.seen, storedAfterDelete,
  };
}

async function main() {
  assert.ok(EMULATOR_HOST, 'FIREBASE_DATABASE_EMULATOR_HOST is not set; run via npm run test:rules');
  const seeder = newApp();
  const store = getDatabase(seeder);
  await store.ref().set(null);

  console.log(`movement delete on firebase-admin (deleteMovementIf, ${RUNS} runs per type)`);

  for (const type of Object.keys(PATHS)) {
    const runs = [];
    for (let run = 0; run < RUNS; run++) {
      runs.push(await refusedThenAllowed(store, type, run));
    }

    await check(`a refused ${type} delete decides on null, then on the stored movement, and resolves with that`,
      async () => everyRun(runs, (run) => {
        assert.deepStrictEqual(run.refusedSeen, [null, MOVEMENT]);
        assert.deepStrictEqual(run.refusal, LOCKED);
      }));

    await check(`a refused ${type} delete keeps the movement`, async () => everyRun(runs, (run) => {
      assert.deepStrictEqual(run.storedAfterRefusal, MOVEMENT);
    }));

    await check(`a read on the same app while a refused ${type} delete runs gets the stored movement`,
      async () => everyRun(runs, (run) => {
        assert.deepStrictEqual(run.concurrentRead, MOVEMENT, `the read got ${JSON.stringify(run.concurrentRead)}`);
      }));

    await check(`an allowed ${type} delete removes it, decided on null, then on the stored movement`,
      async () => everyRun(runs, (run) => {
        assert.deepStrictEqual(run.allowedSeen, [null, MOVEMENT]);
        assert.deepStrictEqual(run.permission, OK);
        assert.strictEqual(run.storedAfterDelete, null);
      }));
  }

  await check('a delete of a missing movement decides on null only and writes nothing', async () => {
    await store.ref('departures/present').set(MOVEMENT);
    const { app, repository } = newRepository();
    const missing = recordingDecide(true);
    const decision = await repository.deleteMovementIf('departure', 'missing', missing.decide);
    await deleteApp(app);
    assert.deepStrictEqual(missing.seen, [null]);
    assert.deepStrictEqual(decision, NOT_FOUND);
    assert.deepStrictEqual((await store.ref('departures').once('value')).val(), { present: MOVEMENT });
  });

  await deleteApp(seeder);
}

main().then(() => {
  if (failures > 0) {
    console.error(`\n${failures} movement delete assertion(s) failed`);
    process.exit(1);
  }
  console.log('\nAll movement delete assertions passed');
  process.exit(0);
}).catch((e) => {
  console.error(e);
  process.exit(1);
});
