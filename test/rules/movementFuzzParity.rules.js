/**
 * Seeded fuzz: whatever the database rules reject, the movement API rejects.
 *
 * Run via: npm run test:rules (starts the RTDB emulator, then runs this).
 *
 * For every variant of deployedVariantNames(), movementFuzz.js generates
 * mutated creates and updates (owner and admin) from valid movements
 * (fuzzCases), and creates, updates and deletes by every kind of actor
 * under lock settings of stored movements with different owners
 * (accessFuzzCases), with a fixed seed. The API's checks decide each one
 * (prepareWrite -> validateMovement and checkAppRules -> checkWriteAccess,
 * as saveMovement; a delete by checkWriteAccess, which decideDelete
 * applies before its own stricter checks);
 * the data it would write is then written as the actor against the built
 * rules (emulatorWrites.js). A case the rules (or the database) refuse while
 * the API would accept it fails the run and is printed, to be added to the
 * case table (functions/movements/domain/testing/movementCases.js). The API
 * may be stricter than the rules: those cases are counted only.
 *
 * Environment: FUZZ_COUNT (field cases per movement type and variant,
 * default 200), FUZZ_ACCESS_COUNT (access cases per variant, default 300),
 * FUZZ_SEED (default 20261220), FUZZ_CONCURRENCY (default 12).
 */
'use strict';

const { emulatorRulesFor } = require('./emulatorRules');
const { namespaceRunner, inPool } = require('./emulatorWrites');
const { fuzzCases, accessFuzzCases, seedOf, caseSource } = require('./movementFuzz');
const { deployedVariantNames, loadVariant } = require('../../functions/movements/domain/testing/projectPolicies');
const { decide } = require('../../functions/movements/domain/testing/decide');
const { checkAppRules } = require('../../functions/movements/domain/checkAppRules');

const COUNT = Number(process.env.FUZZ_COUNT || 200);
const ACCESS_COUNT = Number(process.env.FUZZ_ACCESS_COUNT || 300);
const SEED = Number(process.env.FUZZ_SEED || 20261220);
const CONCURRENCY = Number(process.env.FUZZ_CONCURRENCY || 12);

// The API's decision: decide() plus what the app's wizard requires (for a
// create or an update).
function apiDecision(policy, testCase) {
  const decision = decide(policy, testCase);
  if (testCase.op === 'delete') {
    return { ...decision, appErrors: [], apiOk: decision.ok };
  }
  const appErrors = checkAppRules(decision.prepared.movement, policy, {
    writtenFields: decision.prepared.writtenFields,
    isCreate: testCase.op === 'create',
  });
  return { ...decision, appErrors, apiOk: decision.ok && appErrors.length === 0 };
}

// 'accept', 'reject' (rules) or 'invalid' (the database refused the data,
// e.g. a key it cannot store).
async function rulesOutcome(runner, testCase, decision, key) {
  try {
    return (await runner.run(testCase, decision, key)) ? 'accept' : 'reject';
  } catch (e) {
    if (/ 400 /.test(e.message)) {
      return 'invalid';
    }
    throw e;
  }
}

async function runVariant(variantName, variantIndex) {
  const variant = loadVariant(variantName);
  const rules = JSON.parse(emulatorRulesFor(variant.rulesConfig, { env: variant.env, project: variant.project }));
  const cases = [
    ...fuzzCases(variant.policy, { seed: seedOf(variantName, SEED), count: COUNT }),
    ...accessFuzzCases(variant.policy, { seed: seedOf(`${variantName}/access`, SEED), count: ACCESS_COUNT }),
  ];
  const runners = Array.from({ length: CONCURRENCY }, (_, lane) => namespaceRunner(`fuzz-${variantIndex}-${lane}`));
  await Promise.all(runners.map(runner => runner.reset(rules)));

  const results = await inPool(cases, CONCURRENCY, async (testCase, lane) => {
    const decision = apiDecision(variant.policy, testCase);
    const rules = await rulesOutcome(runners[lane], testCase, decision, `f${cases.indexOf(testCase)}`);
    return { testCase, decision, rules };
  });

  const count = test => results.filter(test).length;
  const gaps = results.filter(({ decision, rules }) => rules !== 'accept' && decision.apiOk);
  const masked = results.filter(({ decision, rules }) => rules !== 'accept' && decision.ok && !decision.apiOk);
  console.log(`${variantName} (rules of ${variant.project}, ${variant.env}): ${results.length} cases, `
    + `${count(r => r.rules === 'accept' && r.decision.apiOk)} accepted by both, `
    + `${count(r => r.rules !== 'accept' && !r.decision.apiOk)} rejected by both `
    + `(${count(r => r.rules === 'invalid')} refused by the database), `
    + `${count(r => r.rules === 'accept' && !r.decision.apiOk)} rejected by the API only `
    + `(${count(r => r.rules === 'accept' && r.decision.ok && !r.decision.apiOk)} by checkAppRules alone), `
    + `${masked.length} rejected by both but by the API only through checkAppRules, `
    + `${gaps.length} accepted by the API only`);
  // Not a gap of the API, but validateMovement and checkWriteAccess let
  // through what the rules refuse: listed so it can be looked at.
  masked.forEach(({ testCase }) => console.log(`  note: only checkAppRules rejects ${testCase.name}`));
  gaps.forEach(({ testCase, rules }) => {
    console.error(`  ✗ ${testCase.name}: API accepts, ${rules === 'invalid' ? 'database refuses' : 'rules reject'}`);
    console.error(`      ${caseSource(testCase)}`);
  });
  return gaps.length;
}

(async () => {
  let gaps = 0;
  for (const [index, name] of deployedVariantNames().entries()) {
    gaps += await runVariant(name, index);
  }
  if (gaps > 0) {
    console.error(`\n${gaps} fuzz case(s) the rules reject but the movement API accepts`);
    process.exit(1);
  }
  console.log('\nThe movement API rejects every fuzz case the database rules reject');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
