/**
 * Emulator run: the movement API's writes with the Admin SDK (PR I3b-3)
 * on the real adapter, against the domain's decisions, on every variant of
 * deployedVariantNames().
 *
 * Run via: npm run test:rules (starts the RTDB emulator, then runs this).
 *
 * The API writes as the server and the database rules lock every client
 * out (PR I3c), so the domain is the only gate and the case table of
 * functions/movements/domain/testing/movementCases.js the definition of
 * who may write what. For every create and update of that table, of a
 * seeded subset of the fuzz cases (domain/testing/movementFuzz.js: hostile
 * field values and keys, actors and lock settings around the threshold),
 * and of these cases again by the actors STANDINS adds (callers of the
 * central login, uid login:<sub> as appAuth.js's loginActor builds it, and
 * logins on /settings/readAccess), on the same seeded state of one
 * namespace:
 *  - the API: the real use case (application/saveMovement.js) with the real
 *    adapter (adapters/rtdbMovementRepository.js) on firebase-admin writes
 *    the movement `<path>/api-<n>` (an update) or pushes a new one;
 *  - the reference: the payload the domain prepares for the same case
 *    (prepareWrite) is written as the emulator's owner through REST
 *    (emulatorWrites.js) to `<path>/ref-<n>`, a create as PUT, an update
 *    as PATCH (merged like RTDB update()).
 * The run fails where
 *  - the API's answer is not the domain's decision (decide() and what the
 *    app's wizard requires, checkAppRules.js): a write where the domain
 *    allows it, else the refusal with the domain's code, reason and
 *    validation errors;
 *  - the API writes, but the stored movement is not exactly what the domain
 *    prepared (the reference);
 *  - the API refuses and still changed something (or created a movement);
 *  - the API throws, or sends a REST request (it writes with the Admin SDK
 *    only).
 * A second part changes the stored movement (deleted, another owner,
 * ownerless, moved into the lock, payment recorded, fields changed) for
 * every update case, at two moments:
 *  - before the transaction starts (the use case reads no movement before
 *    it): the API must answer and store exactly what it answers and stores
 *    when the changed movement was stored from the start;
 *  - between attempts: on the transaction's first attempt on the stored
 *    movement, after it was decided and before the Admin SDK sends it
 *    (syncWrite.js blocks the update function until the emulator took the
 *    change). An attempt the domain allowed is then refused by the server
 *    (the value changed), and the transaction decides again on the
 *    changed movement: answer and stored node as above. An attempt the
 *    domain refused ends the transaction there: the answer is that
 *    refusal, and the API wrote nothing.
 * Neither ever re-creates a deleted movement.
 *
 * Environment: API_WRITE_FUZZ_COUNT (field cases per movement type and
 * variant, default 40), API_WRITE_ACCESS_COUNT (access cases per variant,
 * default 150), FUZZ_SEED (default 20261220), API_WRITE_CONCURRENCY
 * (lanes, default 8).
 */
'use strict';

const assert = require('assert');
const path = require('path');
const { AsyncLocalStorage } = require('async_hooks');
const { isDeepStrictEqual } = require('util');

// The same module instances the functions code uses (firebase-admin is a
// dependency of functions/ only).
const fromFunctions = name => require(require.resolve(name, { paths: [path.join(__dirname, '../../functions')] }));
const { initializeApp, deleteApp } = fromFunctions('firebase-admin/app');
const { getDatabase } = fromFunctions('firebase-admin/database');

const { emulatorRulesFor } = require('./emulatorRules');
const {
  request, loadRules, laneNamespaces, inPool, settingsOf,
} = require('./emulatorWrites');
const { deployedVariantNames, loadVariant } = require('../../functions/movements/domain/testing/projectPolicies');
const {
  buildCases, ADMIN_SEED, ACTORS, BEFORE_LOCK, CUSTOMS_BASE_URL,
} = require('../../functions/movements/domain/testing/movementCases');
const { decide } = require('../../functions/movements/domain/testing/decide');
const { fuzzCases, accessFuzzCases, seedOf } = require('../../functions/movements/domain/testing/movementFuzz');
const { checkAppRules } = require('../../functions/movements/domain/checkAppRules');
const { READ_ACCESS_SEED, ACTORS: READ_ACTORS } = require('../../functions/movements/domain/testing/readCases');
const { toOrderKey } = require('../../functions/movements/domain/orderKey');
const { loginActor } = require('../../functions/api/http/appAuth');
const { saveMovement } = require('../../functions/movements/application/saveMovement');
const { createRtdbMovementRepository } = require('../../functions/movements/adapters/rtdbMovementRepository');
const { createSyncWriter } = require('./syncWrite');

const FUZZ_COUNT = Number(process.env.API_WRITE_FUZZ_COUNT || 40);
const ACCESS_COUNT = Number(process.env.API_WRITE_ACCESS_COUNT || 150);
const SEED = Number(process.env.FUZZ_SEED || 20261220);
const CONCURRENCY = Number(process.env.API_WRITE_CONCURRENCY || 8);
const EMULATOR_HOST = process.env.FIREBASE_DATABASE_EMULATOR_HOST;

const PATHS = { departure: 'departures', arrival: 'arrivals' };

// ---------------------------------------------------------------------------
// No REST from the API: every fetch made while one call of the API runs
// (inside apiContext.run, also from what it starts) is recorded for that
// call; the Admin SDK talks over its own connection, never through fetch.
const apiContext = new AsyncLocalStorage();
const fetchOfProcess = globalThis.fetch;
globalThis.fetch = (resource, ...rest) => {
  const call = apiContext.getStore();
  if (call) {
    call.requests.push(String(resource && resource.url ? resource.url : resource).split('?')[0]);
  }
  return fetchOfProcess(resource, ...rest);
};

// ---------------------------------------------------------------------------
// Actors the case tables do not have, each in the place of a table actor
// in every write case of that actor. Today the domain gives them no other
// write rights than a pilot of their verified address; these cases pin
// that on the real adapter (e.g. a login: caller never counts as an
// admin or guest, the read access list grants no write).
//  - replaces: the table actor whose cases they take;
//  - owns: the movements stored with the replaced actor's address as
//    owner become theirs (createdBy and a matching createdBy_orderKey).
const WRITE_SCOPES = ['movements:write'];
const STANDINS = [
  {
    label: 'central login of the pilot',
    replaces: ACTORS.pilot,
    actor: loginActor({ sub: 'pilot-account', email: ACTORS.pilot.email, scopes: WRITE_SCOPES }),
  },
  {
    label: 'central login of the other pilot',
    replaces: ACTORS.otherPilot,
    actor: loginActor({ sub: 'other-account', email: ACTORS.otherPilot.email, scopes: WRITE_SCOPES }),
  },
  {
    label: 'central login with sub guest',
    replaces: ACTORS.guest,
    actor: loginActor({ sub: 'guest', email: ACTORS.pilot.email, scopes: WRITE_SCOPES }),
  },
  {
    label: 'central login with sub kiosk',
    replaces: ACTORS.kiosk,
    actor: loginActor({ sub: 'kiosk', email: ACTORS.pilot.email, scopes: WRITE_SCOPES }),
  },
  {
    label: 'central login with the admin\'s address and uid as sub',
    replaces: ACTORS.admin,
    actor: loginActor({ sub: ACTORS.admin.uid, email: ACTORS.admin.email, scopes: WRITE_SCOPES }),
  },
  {
    label: 'reader (verified, on the read access list), owner',
    replaces: ACTORS.pilot,
    actor: READ_ACTORS.reader,
    owns: true,
  },
  {
    label: 'reader (verified, on the read access list)',
    replaces: ACTORS.otherPilot,
    actor: READ_ACTORS.reader,
  },
  {
    label: 'central login on the read access list, owner',
    replaces: ACTORS.pilot,
    actor: loginActor({ sub: 'reader-account', email: READ_ACTORS.reader.email, scopes: WRITE_SCOPES }),
    owns: true,
  },
  {
    label: 'unverified address on the read access list, owner',
    replaces: ACTORS.otherPilot,
    actor: READ_ACTORS.unverifiedReader,
    owns: true,
  },
];

function takenOver(existing, from, to) {
  if (existing === null || typeof existing !== 'object' || existing.createdBy !== from.email) {
    return existing;
  }
  const movement = { ...existing, createdBy: to.email };
  if (existing.createdBy_orderKey === toOrderKey(from.email, existing.negativeTimestamp)) {
    movement.createdBy_orderKey = toOrderKey(to.email, existing.negativeTimestamp);
  }
  return movement;
}

// The cases of `cases` again, by each stand-in in place of the actor it
// replaces. Fails when a stand-in got no update case (every actor it
// replaces has one in the case table).
function standInCases(cases) {
  return STANDINS.flatMap(({ label, replaces, actor, owns = false }) => {
    const taken = cases.filter(testCase => testCase.actor === replaces).map(testCase => ({
      ...testCase,
      name: `${testCase.name} [as ${label}]`,
      actor,
      existing: owns ? takenOver(testCase.existing, replaces, actor) : testCase.existing,
    }));
    if (!taken.some(testCase => testCase.op === 'update')) {
      throw new Error(`The stand-in ${label} got no update case`);
    }
    return taken;
  });
}

function assertActorsAsSeeded(cases) {
  cases.forEach(({ actor, name }) => {
    if (actor !== null && actor.isAdmin !== (ADMIN_SEED[actor.uid] === true)) {
      throw new Error(`${name}: actor ${actor.uid} isAdmin ${actor.isAdmin} does not match /admins`);
    }
  });
}

// The domain's decision for a case as the API makes it: decide() and
// what the app's wizard requires.
function domainDecision(policy, testCase) {
  const decision = decide(policy, testCase);
  const appErrors = checkAppRules(decision.prepared.movement, policy, {
    writtenFields: decision.prepared.writtenFields,
    isCreate: testCase.op === 'create',
  });
  return { ...decision, appErrors, apiOk: decision.ok && appErrors.length === 0 };
}

// The API's refusal for a decision it does not allow, in the order
// saveMovement.js documents: no access at all first (validation errors
// would describe a movement the caller cannot touch), then the validation
// errors (the domain's and the app's), then the remaining access refusal
// (e.g. the lock).
function expectedRefusal({ errors, appErrors, access }) {
  if (!access.ok && access.code === 'permission-denied') {
    return { ok: false, code: access.code, reason: access.reason };
  }
  if (errors.length > 0 || appErrors.length > 0) {
    return { ok: false, code: 'invalid-argument', validationErrors: [...errors, ...appErrors] };
  }
  return { ok: false, code: access.code, reason: access.reason };
}

// The case in a failure message: who wrote what over what.
const caseSource = ({ op, type, actor, existing, input, settings, customsBaseUrl }) => JSON.stringify({
  op, type, actor: actor && actor.uid, existing, input, settings, customsBaseUrl,
});

// A lane: one namespace, an Admin app on it, the real adapter.
function lane(namespace) {
  const credential = { getAccessToken: async () => ({ access_token: 'owner', expires_in: 3600 }) };
  const app = initializeApp({
    projectId: namespace,
    databaseURL: `https://${namespace}.firebaseio.com`,
    credential,
  }, `api-write-cases-${namespace}`);
  const db = getDatabase(app);
  const repository = createRtdbMovementRepository({ db: () => db });
  const read = async target => (await db.ref(target).once('value')).val();
  return { namespace, app, db, repository, read };
}

// Replaces the whole database of the lane: admins, the read access list,
// the case's settings and the movements `movements` ({departures: {...},
// arrivals: {...}}).
async function seed(laneOf, testCase, movements) {
  await request(laneOf.namespace, 'PUT', '', {
    admins: ADMIN_SEED,
    settings: { ...settingsOf(testCase), readAccess: READ_ACCESS_SEED },
    ...movements,
  });
}

// One call of the API: {result} or {error}, and the REST requests it sent.
async function runApi(laneOf, { policy, testCase, key, repository = laneOf.repository }) {
  const call = { requests: [] };
  try {
    const result = await apiContext.run(call, () => saveMovement({
      repository, policy, actor: testCase.actor, type: testCase.type, key, input: testCase.input,
    }));
    return { result, requests: call.requests };
  } catch (error) {
    return { error, requests: call.requests };
  }
}

const describeResult = ({ result, error }) => (error
  ? `throws ${error.name}: ${error.message}`
  : (result.ok ? `writes (${result.created ? 'create' : 'update'})` : `refuses ${result.code} ${JSON.stringify(result.reason || result.validationErrors)}`));

/**
 * One case: the API and the reference write of what the domain prepared,
 * on the same seeded state. Resolves with {failure?: text, written?:
 * boolean}.
 */
async function writeCase(laneOf, policy, testCase, index) {
  const nodePath = PATHS[testCase.type];
  const apiKey = `api-${index}`;
  const refKey = `ref-${index}`;
  const decision = domainDecision(policy, testCase);
  const seeded = testCase.op === 'update' ? { [apiKey]: testCase.existing, [refKey]: testCase.existing } : {};
  await seed(laneOf, testCase, { [nodePath]: seeded });

  const api = await runApi(laneOf, { policy, testCase, key: testCase.op === 'update' ? apiKey : null });
  const afterApi = (await laneOf.read(nodePath)) || {};

  const fail = text => ({ failure: `${testCase.name}: ${text}\n      ${caseSource(testCase)}` });
  if (api.requests.length > 0) {
    return fail(`the API sent REST requests: ${api.requests.join(', ')}`);
  }
  if (api.error) {
    return fail(`API ${describeResult(api)}; the domain ${decision.apiOk ? 'allows' : 'refuses'} it`);
  }
  const { result } = api;
  const newKeys = Object.keys(afterApi).filter(key => key !== apiKey && key !== refKey);
  if (decision.apiOk) {
    if (!result.ok || result.created !== (testCase.op === 'create')) {
      return fail(`API ${describeResult(api)}, the domain allows the ${testCase.op}`);
    }
    if (testCase.op === 'create' && (newKeys.length !== 1 || newKeys[0] !== result.key)) {
      return fail(`API create left ${newKeys.length} new movements (${newKeys.join(', ')}), key ${result.key}`);
    }
    const [method, body] = testCase.op === 'create'
      ? ['PUT', decision.prepared.movement]
      : ['PATCH', decision.prepared.patch];
    await request(laneOf.namespace, method, `${nodePath}/${refKey}`, body);
    const refNode = await laneOf.read(`${nodePath}/${refKey}`);
    const apiNode = testCase.op === 'create' ? afterApi[result.key] : afterApi[apiKey];
    if (!isDeepStrictEqual(apiNode, refNode)) {
      return fail(`stored differently: API ${JSON.stringify(apiNode)}\n      prepared ${JSON.stringify(refNode)}`);
    }
    return { written: true };
  }
  const refusal = expectedRefusal(decision);
  if (!isDeepStrictEqual(result, refusal)) {
    return fail(`API ${describeResult(api)}, the domain ${JSON.stringify(refusal)}`);
  }
  // Refused: nothing written by the API.
  if (newKeys.length > 0) {
    return fail(`API ${describeResult(api)} but created ${newKeys.join(', ')}`);
  }
  if (testCase.op === 'update' && !isDeepStrictEqual(afterApi[apiKey], testCase.existing)) {
    return fail(`API ${describeResult(api)} but changed the movement to ${JSON.stringify(afterApi[apiKey])}`);
  }
  return { written: false };
}

// ---------------------------------------------------------------------------
// Concurrent changes: what the stored movement becomes before the
// transaction or between its attempts.
const CHANGES = [
  ['deleted', () => null],
  ['owned by another pilot', existing => ({ ...existing, createdBy: ACTORS.otherPilot.email })],
  ['made ownerless', existing => {
    const { createdBy, createdBy_orderKey: orderKey, ...rest } = existing;
    return rest;
  }],
  ['moved into the lock', existing => ({
    ...existing, dateTime: BEFORE_LOCK, negativeTimestamp: -Date.parse(BEFORE_LOCK),
  })],
  ['payment recorded', (existing, type) => (type === 'arrival'
    ? { ...existing, paymentMethod: { method: 'checkout', status: 'completed' } }
    : undefined)],
  ['fields changed', existing => ({ ...existing, remarks: 'changed meanwhile', phone: '+41 79 000 00 00' })],
];

/**
 * The update `testCase` with the stored movement changed by `change` right
 * before the transaction starts (the repository's updateMovementIf is
 * wrapped: the change is written as the emulator's owner, then the real
 * transaction runs). Compared with the same update on the changed movement
 * stored from the start.
 */
async function concurrencyCase(laneOf, policy, testCase, index, [label, change]) {
  const changed = change(testCase.existing, testCase.type);
  if (changed === undefined) {
    return {};
  }
  const nodePath = PATHS[testCase.type];
  const raceKey = `race-${index}`;
  const quietKey = `quiet-${index}`;
  await seed(laneOf, testCase, {
    [nodePath]: { [raceKey]: testCase.existing, ...(changed === null ? {} : { [quietKey]: changed }) },
  });
  let transactionRan = false;
  const racing = {
    ...laneOf.repository,
    updateMovementIf: async (type, key, decideFor) => {
      transactionRan = true;
      // The concurrent writer, not the API: outside the API's call.
      await apiContext.exit(() => request(laneOf.namespace, 'PUT', `${PATHS[type]}/${key}`, changed));
      return laneOf.repository.updateMovementIf(type, key, decideFor);
    },
  };
  const race = await runApi(laneOf, { policy, testCase, key: raceKey, repository: racing });
  const quiet = await runApi(laneOf, { policy, testCase, key: quietKey });
  const restRequests = [...race.requests, ...quiet.requests];
  const after = (await laneOf.read(nodePath)) || {};

  const name = `${testCase.name} [${label} before the transaction]`;
  const fail = text => ({ failure: `${name}: ${text}\n      ${caseSource(testCase)}` });
  if (restRequests.length > 0) {
    return fail(`the API sent REST requests: ${restRequests.join(', ')}`);
  }
  if (race.error || quiet.error) {
    return fail(`racing ${describeResult(race)}, on the changed movement ${describeResult(quiet)}`);
  }
  const strayKeys = Object.keys(after).filter(key => key !== raceKey && key !== quietKey);
  if (strayKeys.length > 0) {
    return fail(`created ${strayKeys.join(', ')}`);
  }
  if (!transactionRan) {
    // Refused on what the use case read before any transaction (an early
    // decision, as payArrival makes one): then nothing may have changed.
    if (race.result.ok || !isDeepStrictEqual(after[raceKey], testCase.existing)) {
      return fail(`no transaction, but ${describeResult(race)} and stored ${JSON.stringify(after[raceKey])}`);
    }
    return {};
  }
  if (changed === null) {
    if (!isDeepStrictEqual(race.result, { ok: false, code: 'not-found', reason: 'not-found' })) {
      return fail(`answered ${JSON.stringify(race.result)} for a deleted movement`);
    }
    return after[raceKey] === undefined ? {} : fail(`re-created the deleted movement: ${JSON.stringify(after[raceKey])}`);
  }
  const quietAnswer = { ...quiet.result, ...(quiet.result.ok ? { key: raceKey } : {}) };
  if (!isDeepStrictEqual(race.result, quietAnswer)) {
    return fail(`answered ${JSON.stringify(race.result)}, on the changed movement ${JSON.stringify(quiet.result)}`);
  }
  if (!isDeepStrictEqual(after[raceKey], after[quietKey])) {
    return fail(`stored ${JSON.stringify(after[raceKey])}\n      on the changed movement ${JSON.stringify(after[quietKey])}`);
  }
  return {};
}

/**
 * The update `testCase` with the stored movement changed by `change`
 * between attempts of the transaction: the update function of the real
 * transaction is wrapped; on its first call with a stored movement it
 * decides, then writes the change (blocking until the emulator took it)
 * and returns that decision. Compared with the same update on the changed
 * movement stored from the start (an allowed first attempt) or with the
 * first attempt's refusal.
 */
async function betweenAttemptsCase(laneOf, policy, testCase, index, [label, change], syncWriter) {
  const changed = change(testCase.existing, testCase.type);
  // No change for this case (e.g. an ownerless movement made ownerless):
  // nothing happens between the attempts.
  if (changed === undefined || isDeepStrictEqual(changed, testCase.existing)) {
    return {};
  }
  const nodePath = PATHS[testCase.type];
  const raceKey = `race-${index}`;
  const quietKey = `quiet-${index}`;
  await seed(laneOf, testCase, {
    [nodePath]: { [raceKey]: testCase.existing, ...(changed === null ? {} : { [quietKey]: changed }) },
  });
  const calls = [];
  let changedAt = null;
  const racing = {
    ...laneOf.repository,
    updateMovementIf: (type, key, decideFor) => laneOf.repository.updateMovementIf(type, key, (stored) => {
      const decision = decideFor(stored);
      calls.push({ stored, decision });
      if (stored !== null && changedAt === null) {
        changedAt = calls.length - 1;
        syncWriter.write(laneOf.namespace, 'PUT', `${PATHS[type]}/${key}`, changed);
      }
      return decision;
    }),
  };
  const race = await runApi(laneOf, { policy, testCase, key: raceKey, repository: racing });
  const quiet = await runApi(laneOf, { policy, testCase, key: quietKey });
  const restRequests = [...race.requests, ...quiet.requests];
  const after = (await laneOf.read(nodePath)) || {};

  const name = `${testCase.name} [${label} between attempts]`;
  const fail = text => ({ failure: `${name}: ${text}\n      ${caseSource(testCase)}` });
  if (restRequests.length > 0) {
    return fail(`the API sent REST requests: ${restRequests.join(', ')}`);
  }
  if (race.error || quiet.error) {
    return fail(`racing ${describeResult(race)}, on the changed movement ${describeResult(quiet)}`);
  }
  const strayKeys = Object.keys(after).filter(key => key !== raceKey && key !== quietKey);
  if (strayKeys.length > 0) {
    return fail(`created ${strayKeys.join(', ')}`);
  }
  if (changedAt === null) {
    return fail(`the transaction never saw the stored movement (${calls.length} call(s))`);
  }
  if (!isDeepStrictEqual(calls[changedAt].stored, testCase.existing)) {
    return fail(`the first attempt saw ${JSON.stringify(calls[changedAt].stored)}`);
  }
  const later = calls.slice(changedAt + 1);
  const expectedAfter = changed === null ? undefined : changed;
  if (calls[changedAt].decision.ok !== true) {
    // Refused on the movement as it was: nothing sent, nothing decided again.
    if (later.length > 0 || !isDeepStrictEqual(race.result, calls[changedAt].decision)) {
      return fail(`answered ${JSON.stringify(race.result)} after ${later.length} more attempt(s) for the `
        + `refusal ${JSON.stringify(calls[changedAt].decision)}`);
    }
    return isDeepStrictEqual(after[raceKey], expectedAfter)
      ? {}
      : fail(`refused, but stored ${JSON.stringify(after[raceKey])}`);
  }
  // Allowed on the movement as it was: the server refused that attempt,
  // the transaction must have decided again on the changed movement.
  if (later.length === 0 || !isDeepStrictEqual(later[later.length - 1].stored, changed)) {
    return fail(`not decided again on the changed movement: ${JSON.stringify(later.map(call => call.stored))}`);
  }
  if (changed === null) {
    if (!isDeepStrictEqual(race.result, { ok: false, code: 'not-found', reason: 'not-found' })) {
      return fail(`answered ${JSON.stringify(race.result)} for a deleted movement`);
    }
    return after[raceKey] === undefined
      ? { decidedAgain: true }
      : fail(`re-created the deleted movement: ${JSON.stringify(after[raceKey])}`);
  }
  const quietAnswer = { ...quiet.result, ...(quiet.result.ok ? { key: raceKey } : {}) };
  if (!isDeepStrictEqual(race.result, quietAnswer)) {
    return fail(`answered ${JSON.stringify(race.result)}, on the changed movement ${JSON.stringify(quiet.result)}`);
  }
  if (!isDeepStrictEqual(after[raceKey], after[quietKey])) {
    return fail(`stored ${JSON.stringify(after[raceKey])}\n      on the changed movement ${JSON.stringify(after[quietKey])}`);
  }
  return { decidedAgain: true };
}

// ---------------------------------------------------------------------------

async function runVariant(variantName, lanes, syncWriter) {
  const variant = loadVariant(variantName);
  const rules = JSON.parse(emulatorRulesFor(variant.rulesConfig, { env: variant.env, project: variant.project }));
  const writes = testCase => testCase.op === 'create' || testCase.op === 'update';
  const tableCases = [
    ...buildCases(variant.policy).filter(writes),
    ...fuzzCases(variant.policy, { seed: seedOf(`${variantName}/api-write`, SEED), count: FUZZ_COUNT }),
    ...accessFuzzCases(variant.policy, { seed: seedOf(`${variantName}/api-write-access`, SEED), count: ACCESS_COUNT })
      .filter(writes),
  ];
  const standIns = standInCases(tableCases);
  const cases = [...tableCases, ...standIns];
  assertActorsAsSeeded(cases);
  await Promise.all(lanes.map(laneOf => loadRules(laneOf.namespace, rules)));

  const results = await inPool(cases, lanes.length, (testCase, index) =>
    writeCase(lanes[index], variant.policy, testCase, cases.indexOf(testCase)));
  const updates = buildCases(variant.policy).filter(testCase => testCase.op === 'update');
  const races = updates.flatMap((testCase, index) => CHANGES.map(change => [testCase, index, change]));
  const raceResults = await inPool(races, lanes.length, ([testCase, index, change], laneIndex) =>
    concurrencyCase(lanes[laneIndex], variant.policy, testCase, index, change));
  const betweenResults = await inPool(races, lanes.length, ([testCase, index, change], laneIndex) =>
    betweenAttemptsCase(lanes[laneIndex], variant.policy, testCase, index, change, syncWriter));

  const failures = [...results, ...raceResults, ...betweenResults].filter(result => result.failure);
  console.log(`${variantName} (${variant.project}, ${variant.env}): ${cases.length} writes `
    + `(${standIns.length} by stand-ins, ${results.filter(result => result.written).length} allowed), `
    + `${races.length} concurrent changes before and ${races.length} between attempts of the transaction `
    + `(${betweenResults.filter(result => result.decidedAgain).length} allowed, then decided again), `
    + `${failures.length} failure(s)`);
  failures.forEach(({ failure }) => console.error(`  ✗ ${failure}`));
  return failures.length;
}

(async () => {
  assert.ok(EMULATOR_HOST, 'FIREBASE_DATABASE_EMULATOR_HOST is not set; run via npm run test:rules');
  // CUSTOMS_BASE_URL: the cases set it through settingsOf.
  assert.ok(CUSTOMS_BASE_URL);
  const lanes = laneNamespaces('api-write', CONCURRENCY).map(lane);
  const syncWriter = await createSyncWriter();
  let failures = 0;
  try {
    for (const name of deployedVariantNames()) {
      failures += await runVariant(name, lanes, syncWriter);
    }
  } finally {
    await Promise.all(lanes.map(laneOf => deleteApp(laneOf.app)));
    await syncWriter.close();
  }
  if (failures > 0) {
    console.error(`\n${failures} movement API write(s) disagree with the domain`);
    process.exit(1);
  }
  console.log('\nThe movement API answers and writes exactly what the domain decides');
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
