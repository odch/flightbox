/**
 * Emulator parity test: the movement reads of the central login's API
 * (GET /app/movements, functions/movements/application/listMovements.js;
 * GET /app/movements/<type>/<key> for its tokens, getMovement.js) vs. the
 * built database rules.
 *
 * Run via: npm run test:rules  (starts the RTDB emulator, then runs this).
 *
 * The repository reads these with the Admin SDK (no REST read, nobody to
 * read as), so the rules do not filter them; the use cases are the only
 * gate. For every variant of deployedVariantNames() (one per distinct pair
 * of built movement rules and movement policy of the deployed projects),
 * with the real use cases and the real repository adapter on the emulator,
 * and for every reader of functions/movements/application/testing/
 * apiReadCases.js (the readers of domain/testing/readCases.js and callers
 * of the central login), with the rules' `auth` of the caller as the API
 * presented it while it read as the caller (authOverrideFor of the app user
 * the reader is, readAccess.js):
 *  - the list (also with mine) gives exactly the rows of the reader's scope,
 *    written out in apiReadCases.js; every row it gives the item rule lets
 *    the reader read, and in the own scope no row of another creator (a
 *    prefix-sharing address whose order keys sort into the own range, the
 *    address in other letter case); every row of the scope the item rule
 *    lets the reader read is given (nothing lost); a reader whose scope is
 *    none reads no row of the period through the item rule;
 *  - the key of an associated movement is given exactly where the item rule
 *    lets the reader read that movement;
 *  - one movement by its key: a caller of the central login gets it exactly
 *    where it exists and the item rule lets it read it; any other reader
 *    gets none the item rule denies it, guest and kiosk none at all.
 * Only the app user lookup of the central login is faked.
 */
'use strict';

const assert = require('assert');
const path = require('path');

const fromFunctions = name => require(require.resolve(name, { paths: [path.join(__dirname, '../../functions')] }));
const { initializeApp, deleteApp } = fromFunctions('firebase-admin/app');
const { getDatabase } = fromFunctions('firebase-admin/database');

const { emulatorRulesFor } = require('./emulatorRules');
const { request, loadRules, RulesDenied, OWNER } = require('./emulatorWrites');
const { deployedVariantNames, loadVariant } = require('../../functions/movements/domain/testing/projectPolicies');
const { ADMIN_SEED, READ_ACCESS_SEED } = require('../../functions/movements/domain/testing/readCases');
const cases = require('../../functions/movements/application/testing/apiReadCases');
const { readAccess } = require('../../functions/movements/domain/readAccess');
const { authOverrideFor } = require('../../functions/movements/adapters/authOverride');
const { listMovements } = require('../../functions/movements/application/listMovements');
const { getMovement } = require('../../functions/movements/application/getMovement');
const { createRtdbMovementRepository } = require('../../functions/movements/adapters/rtdbMovementRepository');

const {
  ALL, OWN, NONE, REFUSED, FROM, TO, PATHS, ROWS, ASSOCIATIONS, APP_USERS,
  storedMovements, apiReaders, expectedListKeys, inPeriod, accessOf,
} = cases;

const NAMESPACE = 'demo-movement-api-read-parity';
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

// Whether the item rule lets `caller` read the movement type/key (also
// one that does not exist), through the database's REST API as the API
// read it before: auth_variable_override of authOverrideFor(caller).
function itemRule(caller) {
  const known = new Map();
  return (type, key) => {
    const id = refId(type, key);
    if (!known.has(id)) {
      known.set(id, request(NAMESPACE, 'GET', `${PATHS[type]}/${key}`, undefined, caller).then(() => true, (e) => {
        if (e instanceof RulesDenied) {
          return false;
        }
        throw e;
      }));
    }
    return known.get(id);
  };
}

async function seed(policy) {
  const stored = storedMovements(policy);
  await request(NAMESPACE, 'PUT', '', {
    admins: ADMIN_SEED,
    settings: { readAccess: READ_ACCESS_SEED },
    departures: stored.departures,
    arrivals: stored.arrivals,
    movementAssociations: ASSOCIATIONS,
  }, OWNER);
  return stored;
}

async function checkList({ label, repository, policy, actor, scope, mine, caller, readable, stored }) {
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

  await check(`${label}: every row given is readable through the item rule`, async () => {
    for (const movement of result.movements) {
      assert.ok(await readable(movement.type, movement.key), refId(movement.type, movement.key));
    }
  });

  await check(`${label}: no row of another creator in the own scope`, async () => {
    if (scope === OWN) {
      result.movements.forEach(movement => {
        assert.strictEqual(stored[PATHS[movement.type]][movement.key].createdBy, actor.email, refId(movement.type, movement.key));
      });
    }
  });

  await check(`${label}: nothing lost that the item rule lets the reader read`, async () => {
    for (const [type, key, dateTime, createdBy] of ROWS) {
      const inScope = scope === ALL || (scope === OWN && createdBy === actor.email);
      if (inPeriod(dateTime) && inScope) {
        assert.ok(await readable(type, key), `the rules deny ${refId(type, key)}, which the scope gives`);
      }
      if (inPeriod(dateTime) && scope === NONE && !mine) {
        assert.ok(!(await readable(type, key)), `the rules let a reader without a scope read ${refId(type, key)}`);
      }
    }
  });

  await check(`${label}: the key of an associated movement exactly where the item rule lets the reader read it`, async () => {
    for (const movement of result.movements) {
      const association = associationOf(movement.type, movement.key);
      if (association && association.type !== 'none') {
        const expected = await readable(association.type, association.key) ? association.key : undefined;
        assert.deepStrictEqual(
          [refId(movement.type, movement.key), movement.associatedMovement && movement.associatedMovement.key],
          [refId(movement.type, movement.key), expected]);
      }
    }
  });
}

async function checkSingle({ label, repository, policy, actor, central, caller, readable, stored }) {
  const targets = [...ROWS.map(([type, key]) => [type, key]), ['departure', 'missing'], ['arrival', 'missing']];
  for (const [type, key] of targets) {
    await check(`${label}: one movement ${refId(type, key)}`, async () => {
      const result = await getMovement({ repository, policy, actor, type, key });
      const exists = stored[PATHS[type]][key] !== undefined;
      const allowed = exists && await readable(type, key);
      if (actor.isGuest === true || actor.isKiosk === true) {
        assert.strictEqual(result, null, 'guest and kiosk get none');
        return;
      }
      if (central) {
        assert.strictEqual(result !== null, allowed, result === null ? 'not given, though the rules allow it' : 'given, though the rules deny it');
      } else if (result !== null) {
        assert.ok(allowed, 'given, though the rules deny it');
      }
      if (result !== null) {
        assert.deepStrictEqual([result.movement.type, result.movement.key], [type, key]);
        const partner = result.movement.associatedMovement;
        if (partner && typeof partner.key === 'string') {
          assert.ok(await readable(partner.type, partner.key), `associated ${refId(partner.type, partner.key)}`);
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
  }, `api-read-parity-${variantName}`);
  const adminDb = getDatabase(app);
  let restReads = 0;
  const noRest = {
    read: async () => {
      restReads++;
      throw new Error('read through the REST API as the caller');
    },
    write: async () => {
      throw new Error('the reads write nothing');
    },
  };
  const repository = createRtdbMovementRepository({ db: () => adminDb, auth: fakeAuth, rest: noRest });

  for (const reader of apiReaders(policy)) {
    const { name, actor, scope, central } = reader;
    const label = `${variantName}, ${name}`;
    let facts;
    await check(`${label}: the reader facts of the seeds`, async () => {
      facts = await repository.loadReaderFacts(actor);
      assert.deepStrictEqual(facts, reader.facts);
    });
    const { uid } = readAccess(actor, policy, facts || reader.facts);
    const caller = { uid, email: actor.email, emailVerified: actor.emailVerified === true };
    const readable = itemRule(caller);
    const context = { repository, policy, actor, caller, readable, stored, central };
    await checkList({ ...context, label, scope: scope[0], mine: false });
    await checkList({ ...context, label: `${label}, mine`, scope: scope[1], mine: true });
    await checkSingle({ ...context, label });
  }

  await check(`${variantName}: nothing read through the REST API`, async () => {
    assert.strictEqual(restReads, 0);
  });
  await deleteApp(app);
  const failed = failures - before;
  console.log(`${variantName} (rules of ${project}, ${projectEnv}, ${accessOf(policy)} access): ${failed === 0 ? 'all readers agree' : `${failed} failure(s)`}`);
}

(async () => {
  assert.ok(process.env.FIREBASE_DATABASE_EMULATOR_HOST, 'FIREBASE_DATABASE_EMULATOR_HOST is not set; run via npm run test:rules');
  for (const variantName of deployedVariantNames()) {
    await runVariant(variantName);
  }
  if (failures > 0) {
    console.error(`\n${failures} case(s) where the movement API reads give other than the database rules allow`);
    process.exit(1);
  }
  console.log('\nThe movement API reads and the database rules agree on every reader');
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
