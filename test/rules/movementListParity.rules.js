/**
 * Emulator parity test: the movement list of the app API
 * (GET /app/movements/list, functions/movements: listScope.js,
 * listMovementWindow.js) vs. the built database rules.
 *
 * Run via: npm run test:rules  (starts the RTDB emulator, then runs this).
 *
 * The list reads with the Admin SDK, so the rules do not decide what it
 * gives; this checks that it never gives more than the rules let the same
 * login read. For every project policy (lsze, lszt, lspv, lsze with
 * lockOnDateTime) and every actor of
 * functions/movements/domain/testing/readCases.js:
 *  - the scope of the list (all, own, none, or refused for guest and kiosk)
 *    is written out as a table, and the rules let the actor make the query
 *    the scope stands for (all: an unbounded query; own: the query of the
 *    own order keys), and refuse the unbounded one on personal access
 *    where the scope is not all;
 *  - every row the list gives is readable by the actor through the item
 *    rule, a row in the full view only where the domain lets the actor
 *    read it in full, and no row of another creator in the own scope;
 *  - every key of an associated movement the list gives is readable by the
 *    actor through the item rule.
 * On shared access the rules let guest and kiosk read every movement; the
 * list refuses them (a deliberate tightening).
 */
'use strict';

const assert = require('assert');
const path = require('path');
const {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails,
} = require('@firebase/rules-unit-testing');
const { setLogLevel } = require('firebase/app');
const {
  ref, set, get, query, orderByChild, startAt, endAt, limitToFirst,
} = require('firebase/database');

const fromFunctions = name => require(require.resolve(name, { paths: [path.join(__dirname, '../../functions')] }));
const { initializeApp, deleteApp } = fromFunctions('firebase-admin/app');
const { getDatabase } = fromFunctions('firebase-admin/database');

const { emulatorRulesFor } = require('./emulatorRules');
const { VARIANT_NAMES, loadVariant } = require('../../functions/movements/domain/testing/projectPolicies');
const {
  ACTORS, ADMIN_SEED, READ_ACCESS_SEED, factsFor, consistentAt, anonymizedMovement,
} = require('../../functions/movements/domain/testing/readCases');
const { readAccess } = require('../../functions/movements/domain/readAccess');
const { mayReadInFull } = require('../../functions/movements/domain/fullView');
const { LIST_SCOPES, listScopeOf } = require('../../functions/movements/domain/listScope');
const { LIST_LIMITS } = require('../../functions/movements/domain/listQuery');
const { listMovementWindow } = require('../../functions/movements/application/listMovementWindow');
const { createRtdbMovementRepository } = require('../../functions/movements/adapters/rtdbMovementRepository');
const { createRtdbMovementList } = require('../../functions/movements/adapters/rtdbMovementList');
const { createRtdbMovementChangeMarker } = require('../../functions/movements/adapters/rtdbMovementChangeMarker');

// Denied reads are expected; keep the SDK from logging each one.
setLogLevel('error');

const PATHS = { departure: 'departures', arrival: 'arrivals' };
const SENTINEL = '\uf8ff';
const REFUSED = 'refused';
const { ALL, OWN, NONE } = LIST_SCOPES;

// Written out from the access matrix of the list, not computed by the
// domain: a change of listScopeOf cannot pass silently.
const EXPECTED_SCOPES = {
  personal: {
    pilot: OWN,
    otherPilot: OWN,
    guest: REFUSED,
    kiosk: REFUSED,
    admin: ALL,
    adminWithoutEmail: ALL,
    staleAdmin: OWN,
    userWithoutEmail: NONE,
    longEmail: OWN,
    tooLongEmail: NONE,
    reader: ALL,
    // An unverified address owns nothing where logins are personal.
    unverifiedReader: NONE,
    pilotOtherCase: OWN,
    unverifiedPilot: NONE,
  },
  shared: {
    pilot: OWN,
    otherPilot: OWN,
    guest: REFUSED,
    kiosk: REFUSED,
    admin: ALL,
    adminWithoutEmail: ALL,
    staleAdmin: OWN,
    // A static login of the aerodrome: lists everything, masked.
    userWithoutEmail: ALL,
    longEmail: OWN,
    tooLongEmail: NONE,
    // The list ignores read access where access is shared, as the app did.
    reader: OWN,
    unverifiedReader: OWN,
    pilotOtherCase: OWN,
    unverifiedPilot: OWN,
  },
};

const PILOT = ACTORS.pilot.email;
const PILOT_UPPER = ACTORS.pilotOtherCase.email;
const OTHER = ACTORS.otherPilot.email;
const READER = ACTORS.reader.email;
const ACCEPTED_AT = '2026-01-05T08:00:00.000Z';

// Rows of several creators at distinct times on one day, every one with
// privacyPolicyAcceptedAt (only the full view carries it).
const ROWS = [
  ['departure', 'pDep1', '2026-11-20T10:00:00.000Z', PILOT],
  ['departure', 'pDep2', '2026-11-20T11:00:00.000Z', PILOT],
  ['departure', 'upperDep', '2026-11-20T12:00:00.000Z', PILOT_UPPER],
  ['departure', 'oDep1', '2026-11-20T13:00:00.000Z', OTHER],
  ['departure', 'rDep', '2026-11-20T14:00:00.000Z', READER],
  ['departure', 'nDep', '2026-11-20T15:00:00.000Z', null],
  ['departure', 'anonDep', '2026-11-20T16:00:00.000Z', 'anonymized'],
  ['arrival', 'pArr1', '2026-11-20T10:30:00.000Z', PILOT],
  ['arrival', 'pArr2', '2026-11-20T13:30:00.000Z', PILOT],
  ['arrival', 'oArr1', '2026-11-20T10:45:00.000Z', OTHER],
  ['arrival', 'upperArr', '2026-11-20T12:30:00.000Z', PILOT_UPPER],
  ['arrival', 'rArr', '2026-11-20T14:30:00.000Z', READER],
  ['arrival', 'nArr', '2026-11-20T15:30:00.000Z', null],
  ['arrival', 'anonArr', '2026-11-20T16:30:00.000Z', 'anonymized'],
];

// As functions/associatedMovements stores them: own -> foreign,
// foreign -> own, own -> own, ownerless -> own.
const ASSOCIATIONS = {
  departures: {
    pDep1: { type: 'arrival', key: 'oArr1' },
    pDep2: { type: 'arrival', key: 'pArr1' },
    oDep1: { type: 'arrival', key: 'pArr2' },
    nDep: { type: 'arrival', key: 'pArr2' },
    rDep: { type: 'none' },
  },
  arrivals: {
    oArr1: { type: 'departure', key: 'pDep1' },
    pArr1: { type: 'departure', key: 'pDep2' },
    pArr2: { type: 'departure', key: 'oDep1' },
  },
};

function storedRow(type, policy, dateTime, createdBy) {
  if (createdBy === 'anonymized') {
    const negativeTimestamp = -Date.parse(dateTime);
    return { ...anonymizedMovement(type, policy), dateTime, negativeTimestamp };
  }
  return consistentAt(type, policy, dateTime, createdBy || undefined, { privacyPolicyAcceptedAt: ACCEPTED_AT });
}

function seedOf(policy) {
  const seeded = { departures: {}, arrivals: {} };
  ROWS.forEach(([type, key, dateTime, createdBy]) => {
    seeded[PATHS[type]][key] = storedRow(type, policy, dateTime, createdBy);
  });
  return seeded;
}

// The token claims the actor has: e-mail and its verification only where
// the actor has an address (guest, kiosk and phone logins have none).
function contextFor(env, actor) {
  const claims = typeof actor.email === 'string' && actor.email !== ''
    ? { email: actor.email, email_verified: actor.emailVerified === true }
    : {};
  return env.authenticatedContext(actor.uid, claims);
}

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

const unboundedQuery = (db, type) => query(ref(db, PATHS[type]), orderByChild('negativeTimestamp'), limitToFirst(100));
const ownQuery = (db, type, email) => query(ref(db, PATHS[type]), orderByChild('createdBy_orderKey'),
  startAt(`${email}_`), endAt(`${email}_${SENTINEL}`), limitToFirst(100));

const isPersonal = policy => policy.personalAccess === true;

function effectiveScope(actor, policy) {
  if (actor.isGuest || actor.isKiosk) {
    return REFUSED;
  }
  // The admins carry the UI's admin flag as well (seeded below)
  return listScopeOf(actor, policy, factsFor(actor), { loginAdmin: factsFor(actor).admin });
}

async function readableByItemRule(db, type, key) {
  try {
    const snapshot = await get(ref(db, `${PATHS[type]}/${key}`));
    return snapshot.val() !== null;
  } catch (e) {
    return false;
  }
}

async function runVariant(variantName) {
  const { project, rulesConfig, policy, listViewPolicy } = loadVariant(variantName);
  const access = isPersonal(policy) ? 'personal' : 'shared';
  const projectId = `demo-list-parity-${variantName.toLowerCase().replace(/[^a-z0-9]/g, '-')}`;
  console.log(`${variantName} (rules of ${project}, ${access} access)`);

  const env = await initializeTestEnvironment({
    projectId,
    database: { rules: emulatorRulesFor(rulesConfig) },
  });
  const seeded = seedOf(policy);
  await env.clearDatabase();
  // The admins carry the flag of the UI (/logins/<uid>/admin) as well, as
  // in the app: it chooses their whole list over their own one.
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.database();
    await set(ref(db, 'admins'), ADMIN_SEED);
    for (const [uid, admin] of Object.entries(ADMIN_SEED)) {
      if (admin === true) {
        await set(ref(db, `logins/${uid}/admin`), true);
      }
    }
    await set(ref(db, 'settings/readAccess'), READ_ACCESS_SEED);
    await set(ref(db, 'departures'), seeded.departures);
    await set(ref(db, 'arrivals'), seeded.arrivals);
    await set(ref(db, 'movementAssociations'), ASSOCIATIONS);
    await set(ref(db, 'movementChanges/version'), 5);
  });

  const credential = { getAccessToken: async () => ({ access_token: 'owner', expires_in: 3600 }) };
  const app = initializeApp({ projectId, databaseURL: `https://${projectId}.firebaseio.com`, credential }, projectId);
  const adminDb = getDatabase(app);
  const noRest = { read: async () => { throw new Error('the list reads nothing through REST'); } };
  const deps = {
    repository: createRtdbMovementRepository({ db: () => adminDb, auth: () => ({}), rest: noRest }),
    listStore: createRtdbMovementList({ db: () => adminDb }),
    changeMarker: createRtdbMovementChangeMarker({ db: () => adminDb }),
    policy,
    viewPolicy: listViewPolicy,
    limits: LIST_LIMITS,
  };

  for (const [name, actor] of Object.entries(ACTORS)) {
    const db = contextFor(env, actor).database();
    const scope = effectiveScope(actor, policy);
    const reader = readAccess(actor, policy, factsFor(actor));

    await check(`${name}: the scope is ${EXPECTED_SCOPES[access][name]}`, async () => {
      assert.strictEqual(scope, EXPECTED_SCOPES[access][name]);
    });

    await check(`${name}: the rules allow the query the scope stands for`, async () => {
      for (const type of Object.keys(PATHS)) {
        if (scope === ALL) {
          await assertSucceeds(get(unboundedQuery(db, type)));
        } else if (scope === OWN) {
          await assertSucceeds(get(ownQuery(db, type, actor.email)));
          if (isPersonal(policy)) {
            await assertFails(get(unboundedQuery(db, type)));
          }
        } else if (isPersonal(policy)) {
          // None, or refused (guest and kiosk): no address to query by.
          await assertFails(get(unboundedQuery(db, type)));
          if (typeof actor.email === 'string' && actor.email !== '' && actor.emailVerified !== true) {
            // An unverified address may be another pilot's: the rules
            // refuse the query of its order keys as well.
            await assertFails(get(ownQuery(db, type, actor.email)));
          }
        } else if (scope === REFUSED) {
          // Shared access: the rules let guest and kiosk read all, the list
          // refuses them.
          await assertSucceeds(get(unboundedQuery(db, type)));
        }
      }
    });

    const result = await listMovementWindow(deps, { actor, query: { mode: 'page', limit: 100, beforeMs: null } });

    if (scope === REFUSED) {
      await check(`${name}: the list refuses the shared session`, async () => {
        assert.deepStrictEqual(result, { ok: false, code: 'permission-denied', reason: 'shared-session' });
      });
      continue;
    }

    await check(`${name}: the list gives the rows of the scope, newest first`, async () => {
      assert.strictEqual(result.ok, true);
      assert.strictEqual(result.version, 5);
      assert.strictEqual(result.next, null);
      const expected = ROWS
        .filter(([, , , createdBy]) => (scope === ALL) || (scope === OWN && createdBy === actor.email))
        .sort((a, b) => Date.parse(b[2]) - Date.parse(a[2]))
        .map(([type, key]) => `${type}/${key}`);
      assert.deepStrictEqual(result.movements.map(row => `${row.type}/${row.key}`), expected);
    });

    await check(`${name}: every listed row is readable through the item rule`, async () => {
      for (const row of result.movements) {
        assert.ok(await readableByItemRule(db, row.type, row.key), `${row.type}/${row.key}`);
      }
    });

    await check(`${name}: a row in the full view only where the domain allows the full read`, async () => {
      result.movements.forEach(row => {
        const storedValue = seeded[PATHS[row.type]][row.key];
        const full = Object.prototype.hasOwnProperty.call(row, 'privacyPolicyAcceptedAt');
        if (full) {
          assert.ok(mayReadInFull(actor, reader, storedValue), `${row.type}/${row.key} in the full view`);
        }
        if (!full) {
          assert.ok(!Object.prototype.hasOwnProperty.call(row, 'createdBy'), `${row.type}/${row.key} with createdBy`);
        }
      });
    });

    await check(`${name}: no row of another creator in the own scope`, async () => {
      if (scope === OWN) {
        result.movements.forEach(row => {
          assert.strictEqual(seeded[PATHS[row.type]][row.key].createdBy, actor.email, `${row.type}/${row.key}`);
        });
      }
    });

    await check(`${name}: every key of an associated movement is readable through the item rule`, async () => {
      for (const row of result.movements) {
        const partner = row.associatedMovement;
        if (partner && typeof partner.key === 'string') {
          assert.ok(await readableByItemRule(db, partner.type, partner.key), `${partner.type}/${partner.key}`);
        }
      }
    });
  }

  await deleteApp(app);
  await env.cleanup();
}

(async () => {
  for (const variantName of VARIANT_NAMES) {
    await runVariant(variantName);
  }
  if (failures > 0) {
    console.error(`\n${failures} case(s) where the movement list gives more than the database rules allow`);
    process.exit(1);
  }
  console.log('\nThe movement list of the API and the database rules agree on every actor');
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
