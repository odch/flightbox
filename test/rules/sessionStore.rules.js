/**
 * Emulator run: the contract of the session store port
 * (functions/sessions/adapters/testing/sessionStoreContract.js) on the
 * Realtime Database adapter (functions/sessions/adapters/rtdbSessionStore.js,
 * Admin SDK) on the database emulator. The same cases run on the
 * in-memory store in the functions jest run (memorySessionStore.spec.js).
 *
 * Run via: npm run test:rules  (starts the RTDB emulator, then runs this).
 *
 * The rules are the locked template (firebase-rules-template.json, as
 * every deploy builds it: closed to every client, the indexes below), so
 * for every case also:
 *  - the adapter's queries (/sessions by kind and by expiresAt) run on an
 *    index: the Admin SDK logs no "Using an unspecified index" warning;
 *  - the template indexes /sessions by kind and by expiresAt.
 * That no client reads, lists or writes /sessions is checked by
 * lockedDatabase.rules.js, which probes every node.
 *
 * And, for this adapter only: the touch, a transaction, brings back no
 * session that is removed between its attempts (syncWrite.js removes it
 * from inside the transaction's update function, on its first call that
 * sees the record).
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const fromFunctions = name => require(require.resolve(name, { paths: [path.join(__dirname, '../../functions')] }));
const { initializeApp, deleteApp } = fromFunctions('firebase-admin/app');
const { getDatabase } = fromFunctions('firebase-admin/database');

const { request, loadRules } = require('./emulatorWrites');
const { createSyncWriter } = require('./syncWrite');
const { SESSION_STORE_CASES } = require('../../functions/sessions/adapters/testing/sessionStoreContract');
const { createRtdbSessionStore, PATH } = require('../../functions/sessions/adapters/rtdbSessionStore');

const NAMESPACE = 'demo-session-store';
const TEMPLATE = path.join(__dirname, '..', '..', 'firebase-rules-template.json');
const UNSPECIFIED_INDEX = /unspecified index/i;
const DAY = 24 * 60 * 60 * 1000;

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

// Runs `run` with the console captured (the Admin SDK logs its index
// warnings there); resolves to the lines logged. `db` waits for a write of
// its own before the capture ends, as the warning of a query may come
// after its data (see lockedDatabase.rules.js).
async function captureConsole(run, db) {
  const lines = [];
  const saved = { warn: console.warn, log: console.log, error: console.error, info: console.info };
  Object.keys(saved).forEach(level => {
    console[level] = (...args) => lines.push(args.map(String).join(' '));
  });
  try {
    await run();
    await db.ref('sessionStoreProbe/sync').set(Date.now());
  } finally {
    Object.assign(console, saved);
  }
  return lines;
}

async function contentsOf(db) {
  return (await db.ref(PATH).once('value')).val() || {};
}

// The touch of a session removed between the attempts of its transaction:
// a database whose ref(...).transaction wraps the update function, and on
// its first call with the stored record removes that record (blocking
// until the emulator took it) before the update function decides.
async function touchOfARemovedSession(db, syncWriter) {
  const key = 'c'.repeat(64);
  const at = `${PATH}/${key}`;
  const createdAt = Date.now();
  await request(NAMESPACE, 'PUT', at, {
    kind: 'guest', createdAt, lastUsedAt: createdAt, expiresAt: createdAt + 7 * DAY,
  });
  const seen = [];
  let removed = false;
  const racing = {
    ref: (refPath) => {
      assert.strictEqual(refPath, at);
      return {
        transaction: (update, onComplete, applyLocally) => db.ref(refPath).transaction((current) => {
          seen.push(current);
          if (current !== null && !removed) {
            removed = true;
            syncWriter.write(NAMESPACE, 'DELETE', at);
          }
          return update(current);
        }, onComplete, applyLocally),
      };
    },
  };
  await createRtdbSessionStore({ db: () => racing })
    .touch(key, { lastUsedAt: createdAt + DAY, expiresAt: createdAt + 8 * DAY });
  assert.ok(removed, `the transaction never saw the stored record (${seen.length} call(s))`);
  assert.strictEqual((await db.ref(at).once('value')).val(), null, 'the touch brought the session back');
  assert.strictEqual(seen[seen.length - 1], null, 'the last attempt did not see the removal');
}

(async () => {
  assert.ok(process.env.FIREBASE_DATABASE_EMULATOR_HOST, 'FIREBASE_DATABASE_EMULATOR_HOST is not set; run via npm run test:rules');
  assert.strictEqual(PATH, 'sessions');

  const rules = JSON.parse(fs.readFileSync(TEMPLATE, 'utf8'));
  await check('the template indexes /sessions by kind and by expiresAt', async () => {
    const indexOn = [].concat((rules.rules.sessions || {})['.indexOn'] || []).sort();
    assert.deepStrictEqual(indexOn, ['expiresAt', 'kind']);
  });
  await loadRules(NAMESPACE, rules);

  const credential = { getAccessToken: async () => ({ access_token: 'owner', expires_in: 3600 }) };
  const app = initializeApp({
    projectId: NAMESPACE, databaseURL: `https://${NAMESPACE}.firebaseio.com`, credential,
  }, 'session-store');
  const db = getDatabase(app);
  const store = createRtdbSessionStore({ db: () => db });

  try {
    for (const testCase of SESSION_STORE_CASES) {
      await request(NAMESPACE, 'PUT', PATH, Object.keys(testCase.seed).length > 0 ? testCase.seed : null);
      let error = null;
      const lines = await captureConsole(async () => {
        try {
          await testCase.run({ store, contents: () => contentsOf(db) });
        } catch (e) {
          error = e;
        }
      }, db);
      await check(testCase.name, async () => {
        if (error) {
          throw error;
        }
        const warnings = lines.filter(text => UNSPECIFIED_INDEX.test(text));
        assert.deepStrictEqual(warnings, [], 'a query without index');
      });
    }

    await request(NAMESPACE, 'PUT', PATH, null);
    const syncWriter = await createSyncWriter();
    try {
      await check('touch brings back no session removed between the attempts of its transaction',
        () => touchOfARemovedSession(db, syncWriter));
    } finally {
      await syncWriter.close();
    }
  } finally {
    await deleteApp(app);
  }

  if (failures > 0) {
    console.error(`\n${failures} case(s) of the session store contract failed on the Realtime Database adapter`);
    process.exit(1);
  }
  console.log('\nThe Realtime Database session store keeps the store contract');
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
