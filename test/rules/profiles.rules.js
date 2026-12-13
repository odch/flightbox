/**
 * Emulator-based security-rules test for the pilot profiles: a pilot reads
 * and writes their own profile only. centralProfileSyncedAt, the time the
 * silent sign-in took the pilot app's profile over, is written by the
 * Cloud Function (admin SDK) alone; the pilot can keep it in a write of the
 * whole profile, but neither set nor change it.
 *
 * Run via:
 *   firebase emulators:exec --only database --config firebase.emulator.json \
 *     --project demo-rules-test "node test/rules/profiles.rules.js"
 */
'use strict';

const {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails,
} = require('@firebase/rules-unit-testing');
const { ref, set, get, update } = require('firebase/database');

const projects = require('../../projects');
const { buildRules } = require('../../tasks/processFirebaseRules');
const { sanitizeForEmulator } = require('./emulatorRules');

const SYNCED_AT = '2026-12-13T10:00:00.000Z';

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
    projectId: 'demo-profiles',
    database: { rules: JSON.stringify(rules) },
  });

  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.database();
    await set(ref(db, 'profiles/central-uid'), {
      firstname: 'Erika',
      lastname: 'Muster',
      email: 'erika@example.ch',
      aircrafts: [{ immatriculation: 'HBABC' }],
      centralProfileSyncedAt: SYNCED_AT,
    });
    await set(ref(db, 'profiles/local-uid'), { firstname: 'Max', lastname: 'Muster' });
  });

  const central = env.authenticatedContext('central-uid', { email: 'erika@example.ch' }).database();
  const local = env.authenticatedContext('local-uid', { email: 'max@example.ch' }).database();

  console.log('profiles');
  await expect('a pilot reads their profile', true, get(ref(central, 'profiles/central-uid')));
  await expect('a pilot cannot read another profile', false, get(ref(local, 'profiles/central-uid')));
  await expect('a pilot updates their language', true, update(ref(central, 'profiles/central-uid'), { language: 'en' }));
  await expect('a pilot cannot write another profile', false, update(ref(local, 'profiles/central-uid'), { language: 'en' }));

  console.log('centralProfileSyncedAt');
  await expect('a pilot cannot set it', false,
    update(ref(local, 'profiles/local-uid'), { centralProfileSyncedAt: SYNCED_AT }));
  await expect('a pilot cannot change it', false,
    update(ref(central, 'profiles/central-uid'), { centralProfileSyncedAt: '2027-01-01T00:00:00.000Z' }));
  await expect('a pilot can keep it in a write of the whole profile', true,
    set(ref(central, 'profiles/central-uid'), {
      firstname: 'Erika',
      lastname: 'Muster',
      email: 'erika@example.ch',
      centralProfileSyncedAt: SYNCED_AT,
    }));
  await expect('it must be a string', false,
    update(ref(local, 'profiles/local-uid'), { centralProfileSyncedAt: 1 }));

  await env.cleanup();
  if (failures > 0) {
    console.error(`\n${failures} rule assertion(s) failed`);
    process.exit(1);
  }
  console.log('\nAll profile rule assertions passed');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
