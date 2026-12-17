/**
 * Emulator parity test: single movement read and delete of the movement
 * domain (functions/movements/domain: fullView.js mayReadInFull,
 * decideDelete.js) vs. the built database rules.
 *
 * Run via: npm run test:rules  (starts the RTDB emulator, then runs this).
 *
 * For every case of functions/movements/domain/testing/readCases.js and every
 * project policy (lsze, lszt, lspv, lsze with lockOnDateTime):
 *  - read: the rules let the actor get() departures/<key> (or arrivals/<key>)
 *    with a value that is not null exactly when the domain lets the actor
 *    read the movement in full (GET /app/movements/<type>/<key>);
 *  - delete: the rules accept remove() exactly when decideDelete allows the
 *    delete (DELETE /app/movements/<type>/<key>), except the cases marked
 *    `tightening: true`, where the API refuses what the rules accept (guest
 *    and kiosk on shared access, anonymized movements, a dateTime in the
 *    locked period with a recent negativeTimestamp). A tightening never
 *    flips the other way: the domain must refuse and the rules accept.
 */
'use strict';

const {
  initializeTestEnvironment,
} = require('@firebase/rules-unit-testing');
const { setLogLevel } = require('firebase/app');
const { ref, set, get, remove } = require('firebase/database');

const { emulatorRulesFor } = require('./emulatorRules');
const { VARIANT_NAMES, loadVariant } = require('../../functions/movements/domain/testing/projectPolicies');
const {
  buildReadCases, ACTORS, ADMIN_SEED, READ_ACCESS_SEED, factsFor,
} = require('../../functions/movements/domain/testing/readCases');
const { readAccess } = require('../../functions/movements/domain/readAccess');
const { mayReadInFull } = require('../../functions/movements/domain/fullView');
const { decideDelete } = require('../../functions/movements/domain/decideDelete');

// Denied reads and writes are expected; keep the SDK from logging each one.
setLogLevel('error');

const PATHS = { departure: 'departures', arrival: 'arrivals' };

// The token claims the actor has: e-mail and its verification only where
// the actor has an address (guest, kiosk and phone logins have none).
function contextFor(env, actor) {
  const claims = typeof actor.email === 'string' && actor.email !== ''
    ? { email: actor.email, email_verified: actor.emailVerified === true }
    : {};
  return env.authenticatedContext(actor.uid, claims);
}

async function seed(env, testCase, path) {
  await env.clearDatabase();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.database();
    await set(ref(db, 'admins'), ADMIN_SEED);
    await set(ref(db, 'settings/readAccess'), READ_ACCESS_SEED);
    const { lockDate, lockDateIso } = testCase.settings;
    if (lockDate !== undefined && lockDate !== null) {
      await set(ref(db, 'settings/lockDate'), lockDate);
    }
    if (lockDateIso !== undefined && lockDateIso !== null) {
      await set(ref(db, 'settings/lockDateIso'), lockDateIso);
    }
    if (testCase.existing) {
      await set(ref(db, path), testCase.existing);
    }
  });
}

const isDenied = e => /permission[ _]denied/i.test(e.message) || e.code === 'PERMISSION_DENIED';

// A read counts as a read of the movement only when it returns one.
async function rulesRead(db, path) {
  try {
    const snapshot = await get(ref(db, path));
    return snapshot.val() !== null;
  } catch (e) {
    if (isDenied(e)) {
      return false;
    }
    throw e;
  }
}

async function rulesDelete(db, path) {
  try {
    await remove(ref(db, path));
    return true;
  } catch (e) {
    if (isDenied(e)) {
      return false;
    }
    throw e;
  }
}

function domainOutcome(policy, testCase) {
  const { actor, existing, settings } = testCase;
  const reader = readAccess(actor, policy, factsFor(actor));
  if (testCase.op === 'read') {
    const allowed = mayReadInFull(actor, reader, existing);
    return { allowed, text: allowed ? 'read' : 'none' };
  }
  const decision = decideDelete({ actor, reader, stored: existing, policy, settings });
  return { allowed: decision.ok, text: decision.ok ? 'delete' : `refuse (${decision.code}:${decision.reason})` };
}

function mismatch(testCase, domain, rulesAllowed) {
  if (testCase.op === 'delete' && testCase.tightening === true) {
    // The API refuses, the rules accept.
    return domain.allowed !== false || rulesAllowed !== true;
  }
  return domain.allowed !== rulesAllowed;
}

async function runVariant(variantName) {
  const { project, rulesConfig, policy } = loadVariant(variantName);
  const cases = buildReadCases(policy);
  const env = await initializeTestEnvironment({
    projectId: `demo-read-delete-${variantName.toLowerCase().replace(/[^a-z0-9]/g, '-')}`,
    database: { rules: emulatorRulesFor(rulesConfig) },
  });
  const databases = new Map();
  const databaseFor = actor => {
    if (!databases.has(actor.uid)) {
      databases.set(actor.uid, contextFor(env, actor).database());
    }
    return databases.get(actor.uid);
  };
  Object.values(ACTORS).forEach(databaseFor);

  let mismatches = 0;
  let tightenings = 0;
  for (const [index, testCase] of cases.entries()) {
    if (testCase.op === 'delete' && !testCase.existing) {
      throw new Error(`Delete case without a stored movement: ${testCase.name}`);
    }
    const path = `${PATHS[testCase.type]}/case${index}`;
    const domain = domainOutcome(policy, testCase);
    await seed(env, testCase, path);
    const db = databaseFor(testCase.actor);
    const rulesAllowed = testCase.op === 'read' ? await rulesRead(db, path) : await rulesDelete(db, path);
    if (mismatch(testCase, domain, rulesAllowed)) {
      mismatches++;
      const expectation = testCase.tightening === true ? ' (tightening: domain refuses, rules accept)' : '';
      console.error(`  ✗ ${testCase.name}: domain ${domain.text}, rules ${rulesAllowed ? 'allow' : 'deny'}${expectation}`);
    } else if (testCase.tightening === true) {
      tightenings++;
    }
  }
  console.log(`${variantName} (rules of ${project}): ${cases.length - mismatches}/${cases.length} cases agree`
    + ` (${tightenings} deliberate tightenings)`);
  await env.cleanup();
  return mismatches;
}

(async () => {
  let mismatches = 0;
  for (const variantName of VARIANT_NAMES) {
    mismatches += await runVariant(variantName);
  }
  if (mismatches > 0) {
    console.error(`\n${mismatches} case(s) where the single read or delete of the domain and the database rules disagree`);
    process.exit(1);
  }
  console.log('\nThe single read and delete of the movement domain and the database rules agree on every case');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
