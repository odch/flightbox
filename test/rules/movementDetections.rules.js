/**
 * Emulator-based security-rules test for the movement detection node of
 * LSZE test (movementDetectionEnabled): admins whose login has
 * movementDetectionVisible read a day, nobody writes (Cloud Functions write
 * with the admin SDK), other users and admins read nothing.
 *
 * Run via:
 *   firebase emulators:exec --only database --config firebase.emulator.json \
 *     --project demo-rules-test "node test/rules/movementDetections.rules.js"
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

// See movementWrite.rules.js: the emulator rejects the `\s` regex validates.
function sanitizeForEmulator(node) {
  if (node && typeof node === 'object') {
    for (const key of Object.keys(node)) {
      if (key === '.validate' && typeof node[key] === 'string' && node[key].includes('\\s')) {
        node[key] = 'newData.isString()';
      } else {
        sanitizeForEmulator(node[key]);
      }
    }
  }
}

const DAY = 'movementDetections/days/2026-07-14';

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
  if (!rules.rules.movementDetections) {
    throw new Error('lsze test rules have no movementDetections node');
  }
  sanitizeForEmulator(rules);
  const env = await initializeTestEnvironment({
    projectId: 'demo-movement-detections',
    database: { rules: JSON.stringify(rules) },
  });

  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.database();
    await set(ref(db, 'admins/admin-uid'), true);
    await set(ref(db, 'logins/admin-uid/movementDetectionVisible'), true);
    await set(ref(db, 'admins/other-admin-uid'), true);
    await set(ref(db, 'logins/other-admin-uid/admin'), true);
    await set(ref(db, 'admins/stale-admin-uid'), false);
    await set(ref(db, 'logins/stale-admin-uid/movementDetectionVisible'), true);
    await set(ref(db, 'logins/pilot-uid/movementDetectionVisible'), true);
    await set(ref(db, DAY), {
      sources: { adsb: { ingestedAt: 1, schemaVersion: 1, count: 1 } },
      detections: { adsb_icao_4b0001_T_1: { source: 'adsb', kind: 'takeoff', time: '2026-07-14T08:00:00.000Z' } },
      match: { computedAt: 1, summary: { detected: 1 } },
    });
    await set(ref(db, 'movementDetections/aircraftAddresses/icao_4b0001'), { registration: 'HBXYZ', at: 1 });
    await set(ref(db, 'movementDetections/ognDays/2026-07-14'), true);
    await set(ref(db, 'serviceTokens/movementDetection'), { sha256: '0'.repeat(64) });
  });

  const admin = env.authenticatedContext('admin-uid', { email: 'admin@example.ch' }).database();
  const otherAdmin = env.authenticatedContext('other-admin-uid', { email: 'other@example.ch' }).database();
  const staleAdmin = env.authenticatedContext('stale-admin-uid', { email: 'old@example.ch' }).database();
  const pilot = env.authenticatedContext('pilot-uid', { email: 'pilot@example.ch' }).database();
  const anon = env.unauthenticatedContext().database();

  console.log('movement detections (lsze test)');
  await expect('admin reads a day', true, get(ref(admin, DAY)));
  await expect('admin reads the match of a day', true, get(ref(admin, `${DAY}/match/summary`)));
  await expect('admin cannot list all days', false, get(ref(admin, 'movementDetections/days')));
  await expect('admin cannot read the address memory', false, get(ref(admin, 'movementDetections/aircraftAddresses')));
  await expect('admin cannot read the OGN day index', false, get(ref(admin, 'movementDetections/ognDays')));
  await expect('admin cannot write a review', false, set(ref(admin, `${DAY}/detections/adsb_icao_4b0001_T_1/review/status`), 'done'));
  await expect('admin cannot write the match', false, update(ref(admin, `${DAY}/match`), { computedAt: 2 }));
  await expect('admin without movementDetectionVisible cannot read a day', false, get(ref(otherAdmin, DAY)));
  await expect('admin cannot set movementDetectionVisible', false,
    set(ref(otherAdmin, 'logins/other-admin-uid/movementDetectionVisible'), true));
  await expect('disabled (false) admin cannot read a day', false, get(ref(staleAdmin, DAY)));
  await expect('pilot with movementDetectionVisible cannot read a day', false, get(ref(pilot, DAY)));
  await expect('pilot cannot write a detection', false, set(ref(pilot, `${DAY}/detections/x`), { source: 'adsb' }));
  await expect('unauthenticated cannot read a day', false, get(ref(anon, DAY)));

  // The hash of the job's service token is written by the workflow with the
  // admin credentials and read by the functions only.
  console.log('service tokens');
  for (const [name, db] of [['admin', admin], ['pilot', pilot], ['unauthenticated', anon]]) {
    await expect(`${name} cannot read the token hash`, false, get(ref(db, 'serviceTokens/movementDetection')));
    await expect(`${name} cannot write the token hash`, false, set(ref(db, 'serviceTokens/movementDetection'), { sha256: '1'.repeat(64) }));
  }

  await env.cleanup();
  if (failures > 0) {
    console.error(`\n${failures} rule assertion(s) failed`);
    process.exit(1);
  }
  console.log('\nAll movement detection rule assertions passed');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
