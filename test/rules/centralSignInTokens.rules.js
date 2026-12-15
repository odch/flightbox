/**
 * Emulator-based security-rules test for the used sign-in tokens of the
 * pilot app (/centralSignInTokens, functions/centralSignIn/adapters/
 * usedSignInTokens.js): written and read by the api function (admin SDK)
 * alone. No client, signed in or not, admin or not, reads them, takes one
 * or frees one for another sign-in.
 *
 * Run via:
 *   firebase emulators:exec --only database --config firebase.emulator.json \
 *     --project demo-rules-test "node test/rules/centralSignInTokens.rules.js"
 */
'use strict';

const {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails,
} = require('@firebase/rules-unit-testing');
const { ref, set, get, remove } = require('firebase/database');

const projects = require('../../projects');
const { buildRules } = require('../../tasks/processFirebaseRules');
const { sanitizeForEmulator } = require('./emulatorRules');

const JTI = 'Qm9vZ2llV29vZ2llQm9vZ2llV29vZ2ll';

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

(async () => {
  const rules = buildRules(projects.load('lsze'), { env: 'test', project: 'lsze' });
  sanitizeForEmulator(rules);
  const env = await initializeTestEnvironment({
    projectId: 'demo-central-sign-in-tokens',
    database: { rules: JSON.stringify(rules) },
  });

  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.database();
    await set(ref(db, `centralSignInTokens/${JTI}`), { expiry: 1800000120000 });
    await set(ref(db, 'logins/admin-uid'), { admin: true });
  });

  const clients = {
    'a visitor': env.unauthenticatedContext().database(),
    'a pilot': env.authenticatedContext('pilot-uid', { email: 'erika@example.ch', email_verified: true }).database(),
    'an admin': env.authenticatedContext('admin-uid', { email: 'admin@example.ch', email_verified: true }).database(),
  };

  console.log('centralSignInTokens');
  for (const [name, db] of Object.entries(clients)) {
    await expect(`${name} cannot read them`, false, get(ref(db, 'centralSignInTokens')));
    await expect(`${name} cannot read one`, false, get(ref(db, `centralSignInTokens/${JTI}`)));
    await expect(`${name} cannot take one`, false, set(ref(db, 'centralSignInTokens/another-token-id-0000'), { expiry: 1 }));
    await expect(`${name} cannot free one`, false, remove(ref(db, `centralSignInTokens/${JTI}`)));
  }

  await env.cleanup();
  if (failures > 0) {
    console.error(`\n${failures} rule assertion(s) failed`);
    process.exit(1);
  }
  console.log('\nAll central sign-in token rule assertions passed');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
