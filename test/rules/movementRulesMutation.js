/**
 * Mutation run of the movement rules against the movement domain's cases.
 *
 * Run via: npm run test:rules (starts the RTDB emulator, then runs this
 * among the other rules tests). Alone, for some variants:
 *   MUTATION_VARIANTS=lsze,lspv firebase emulators:exec --only database \
 *     --config firebase.emulator.json --project demo-rules-test \
 *     "node test/rules/movementRulesMutation.js"
 *
 * The parity run (movementDomainParity.rules.js) shows that the domain and
 * the rules agree on every case of the table. That proves the domain
 * enforces a condition of the rules only if some case probes it. This run
 * finds the conditions no case probes: for every variant of
 * deployedVariantNames() it takes the built rules and generates relaxing
 * mutants of every `.write` and `.validate` rule under /departures and
 * /arrivals (rulesMutants.js). Each mutant gets its own emulator namespace
 * and the cases the original rules reject are written against it again. The
 * mutant is killed by the first case its rules accept while the domain
 * rejects it. A mutant that is not killed is reported:
 *  - red:      some case it accepts is accepted by the domain too, though
 *              the original rules reject it: a gap of the domain, already a
 *              failing case of the parity run. Always fails the run;
 *  - survived: no case probes the condition at all. Fails the run unless
 *              movementRulesMutation.allow.js lists the mutant as
 *              equivalent, with the reason.
 * The run also fails when the original rules, written over REST as the
 * mutants are, disagree with the domain on a case (the mutants would be
 * measured against other rejected cases than the parity run's), and, when
 * every variant ran, on an allowlist entry that excuses no surviving mutant.
 *
 * Environment: MUTATION_CONCURRENCY (namespaces at once, default 12),
 * MUTATION_VARIANTS (comma-separated variant names, default all),
 * MUTATION_REPORT (a file to write the results to as JSON).
 */
'use strict';

const fs = require('fs');
const { emulatorRulesFor } = require('./emulatorRules');
const {
  generateMutants, applyMutant, allowlistEntryFor, mutationVerdict, checkAllowlist, movementRuleSites,
} = require('./rulesMutants');
const { namespaceRunner, inPool } = require('./emulatorWrites');
const ALLOWLIST = require('./movementRulesMutation.allow');
const { deployedVariantNames, loadVariant } = require('../../functions/movements/domain/testing/projectPolicies');
const { buildCases } = require('../../functions/movements/domain/testing/movementCases');
const { decide } = require('../../functions/movements/domain/testing/decide');

const CONCURRENCY = Number(process.env.MUTATION_CONCURRENCY || 12);
const TYPE_OF_NODE = { departures: 'departure', arrivals: 'arrival' };

// The field a site belongs to ('mtow', 'paymentMethod'), or null for the
// movement node's own rules.
const fieldOf = mutant => (mutant.path.length > 3 ? mutant.path[2] : null);

const mentions = (decision, field) => decision.errors
  .some(error => error.field === field || error.field.startsWith(`${field}.`));

const writes = (testCase, field) => [testCase.input, testCase.existing]
  .some(value => value && Object.prototype.hasOwnProperty.call(value, field));

// The cases that can kill a mutant (its movement type, rejected by the
// original rules), the most likely first.
function casesFor(mutant, candidates) {
  const type = TYPE_OF_NODE[mutant.path[0]];
  const field = fieldOf(mutant);
  const rule = mutant.path[mutant.path.length - 1];
  const score = ({ testCase, decision }) => {
    if (field !== null) {
      return mentions(decision, field) ? 0 : writes(testCase, field) ? 1 : 2;
    }
    if (rule === '.write') {
      return decision.access.ok ? 1 : 0;
    }
    return decision.errors.length > 0 ? 0 : 1;
  };
  return candidates
    .filter(({ testCase }) => testCase.type === type)
    .map(candidate => ({ candidate, rank: score(candidate) }))
    .sort((a, b) => a.rank - b.rank || a.candidate.index - b.candidate.index)
    .map(({ candidate }) => candidate);
}

async function runVariant(variantName, variantIndex) {
  const started = Date.now();
  const variant = loadVariant(variantName);
  const rules = JSON.parse(emulatorRulesFor(variant.rulesConfig, { env: variant.env, project: variant.project }));
  const all = buildCases(variant.policy).map((testCase, index) => ({
    index, testCase, decision: decide(variant.policy, testCase),
  }));
  const runners = Array.from({ length: CONCURRENCY }, (_, lane) => namespaceRunner(`mut-${variantIndex}-${lane}`));

  // The original rules: which cases they reject.
  await Promise.all(runners.map(runner => runner.reset(rules)));
  const accepted = await inPool(all, CONCURRENCY,
    ({ index, testCase, decision }, lane) => runners[lane].run(testCase, decision, `base${index}`));
  const rejected = all.filter(({ index }) => !accepted[index]);
  const disagreements = all.filter(({ index, decision }) => accepted[index] !== decision.ok);

  const mutants = generateMutants(rules);
  const results = await inPool(mutants, CONCURRENCY, async (mutant, lane) => {
    const runner = runners[lane];
    await runner.reset(applyMutant(rules, mutant));
    let redCase = null;
    for (const { index, testCase, decision } of casesFor(mutant, rejected)) {
      if (await runner.run(testCase, decision, `c${index}`)) {
        if (!decision.ok) {
          return { status: 'killed', by: testCase.name };
        }
        redCase = redCase || testCase.name;
      }
    }
    return redCase ? { status: 'red', by: redCase } : { status: 'survived', by: null };
  });

  const entries = mutants.map((mutant, i) => {
    const allowedBy = allowlistEntryFor(ALLOWLIST, mutant, variantName, results[i].status);
    return {
      variant: variantName,
      site: mutant.site,
      kind: mutant.kind,
      conjunct: mutant.conjunct,
      occurrence: mutant.occurrence,
      key: mutant.key,
      mutated: mutant.mutated,
      ...results[i],
      allowed: allowedBy !== null,
    };
  });
  return {
    variant: variantName,
    project: variant.project,
    env: variant.env,
    sites: movementRuleSites(rules).length,
    cases: all.length,
    rejectedCases: rejected.length,
    disagreements: disagreements.map(({ testCase, decision, index }) => ({
      name: testCase.name, domain: decision.ok ? 'accept' : 'reject', rules: accepted[index] ? 'accept' : 'reject',
    })),
    entries,
    seconds: Math.round((Date.now() - started) / 1000),
  };
}

function printVariant(result) {
  const count = status => result.entries.filter(entry => entry.status === status).length;
  console.log(`${result.variant} (rules of ${result.project}, ${result.env}): ${result.sites} sites, `
    + `${result.entries.length} mutants, ${count('killed')} killed, ${count('red')} red, `
    + `${count('survived')} survived (${result.entries.filter(e => e.allowed).length} allowlisted); `
    + `${result.cases} cases, ${result.rejectedCases} rejected by the rules, ${result.seconds} s`);
  if (result.disagreements.length > 0) {
    console.error(`  ✗ ${result.disagreements.length} case(s) where domain and original rules disagree `
      + '(see movementDomainParity.rules.js):');
    result.disagreements.forEach(d => console.error(`    - ${d.name}: domain ${d.domain}, rules ${d.rules}`));
  }
  const bySite = new Map();
  result.entries.forEach(entry => {
    bySite.set(entry.site, [...(bySite.get(entry.site) || []), entry]);
  });
  bySite.forEach((entries, site) => {
    const killed = entries.filter(entry => entry.status === 'killed').length;
    const open = entries.filter(entry => entry.status !== 'killed');
    console.log(`  ${open.some(entry => !entry.allowed) ? '✗' : '✓'} ${site}: ${killed}/${entries.length} killed`);
    open.forEach(entry => {
      const mark = entry.allowed ? 'allowed' : entry.status.toUpperCase();
      const by = entry.by ? ` (accepts "${entry.by}")` : '';
      console.log(`      ${mark}: ${entry.kind} ${entry.conjunct}${entry.occurrence > 1 ? ` #${entry.occurrence}` : ''}${by}`);
    });
  });
}

(async () => {
  const problems = checkAllowlist(ALLOWLIST);
  if (problems.length > 0) {
    problems.forEach(problem => console.error(problem));
    process.exit(1);
  }
  const only = process.env.MUTATION_VARIANTS ? process.env.MUTATION_VARIANTS.split(',') : null;
  const names = deployedVariantNames().filter(name => !only || only.includes(name));
  const started = Date.now();
  const results = [];
  for (const [index, name] of names.entries()) {
    const result = await runVariant(name, index);
    printVariant(result);
    results.push(result);
  }
  const entries = results.flatMap(result => result.entries);
  const verdict = mutationVerdict(results, ALLOWLIST, { complete: only === null });
  const total = status => entries.filter(entry => entry.status === status).length;
  console.log(`\n${results.reduce((sum, result) => sum + result.sites, 0)} sites, ${entries.length} mutants: `
    + `${total('killed')} killed, ${total('red')} red, ${total('survived')} survived, `
    + `${entries.filter(entry => entry.allowed).length} allowlisted (${Math.round((Date.now() - started) / 1000)} s)`);
  if (process.env.MUTATION_REPORT) {
    fs.writeFileSync(process.env.MUTATION_REPORT, JSON.stringify(results, null, 2));
  }
  if (verdict.disagreements.length > 0) {
    console.error(`\n${verdict.disagreements.length} case(s) where the original rules, written over REST, and the `
      + 'domain disagree: the mutants are not measured against the rejected cases of the parity run');
  }
  const red = verdict.failing.filter(entry => entry.status === 'red');
  if (red.length > 0) {
    console.error(`\n${red.length} red mutant(s): the domain accepts a case the original rules reject (a gap of the `
      + 'domain; no allowlist entry excuses it)');
  }
  const open = verdict.failing.filter(entry => entry.status === 'survived');
  if (open.length > 0) {
    console.error(`\n${open.length} mutant(s) of the movement rules that no case kills: a condition of the rules `
      + 'the domain is not shown to enforce (add a case, or allowlist an equivalent mutant with the reason)');
  }
  verdict.unused.forEach(entry => console.error(`  ✗ allowlist entry ${entry.site} | ${entry.conjunct}`
    + `${entry.occurrence ? ` #${entry.occurrence}` : ''} excuses no surviving mutant (stale: remove it)`));
  if (!verdict.ok) {
    process.exit(1);
  }
  console.log('\nEvery relaxing mutant of the movement rules is killed by a case or allowlisted as equivalent');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
