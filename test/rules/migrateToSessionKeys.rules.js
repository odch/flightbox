/**
 * Emulator run (FA7): the migration of the data of Firebase uids to the
 * e-mail keys of session mode (tasks/migrateToSessionKeys) end to end on
 * the database emulator, through its command line (cli.js main) with the
 * Realtime Database store (adapters/rtdbStore.js, Admin SDK) on a
 * namespace of the emulator. The project is lspl test as it is configured
 * (firebaseAuth: false); the database URL the command names is lspl test's
 * own, and the store the command opens is the emulator's: openStore is
 * handed in and checks the URL, nothing reaches a real database. The last
 * checks run the command itself (node cli.js) with its own store, the
 * Admin SDK on FIREBASE_DATABASE_EMULATOR_HOST (the emulator on this
 * machine; the run refuses any other), on the emulator's namespace of lspl
 * test's URL (lspl-test-default-rtdb).
 *
 * Run via: npm run test:rules  (starts the RTDB emulator, then runs this).
 *
 * The rules are the deployed ones of lspl test (firebase-rules-template.json
 * as the build makes it), closed to every client: the Admin SDK writes
 * past them, and nothing in them refuses keys with '@' or '%'.
 *
 * Checks, with the fixture tasks/migrateToSessionKeys/testing/fixture.js
 * (admins, logins, profiles, card payment owners, passkeys, sign-in codes,
 * guest and kiosk, a static login, an unverified user, a disabled user, a
 * shared address, a conflict, an e-mail key already there):
 *  - a dry run of copy changes nothing (exit 1 for its problems, 0 with
 *    --accept-problems); copy --write without --accept-problems writes
 *    nothing;
 *  - copy --write --accept-problems adds the e-mail-key entries (and its
 *    marks) next to the uid entries and changes nothing else; Firebase
 *    mode reads the same as before (the stores of functions/account by
 *    uid), session mode reads the copies (the same stores by e-mail key);
 *  - a second copy writes nothing; the store never overwrites an entry
 *    that is there when it creates, and updates one only while it holds
 *    what was read;
 *  - a central sign-in in Firebase mode before the switch (the takeOver
 *    of functions/centralSignIn's adapter on /profiles/<uid>): a copy run
 *    again refreshes the e-mail-key entry still as copied (and its mark);
 *  - prune is refused before the switch (no personal session); once it is
 *    live, copy is refused, and copy --only-uids-not-in copies a user new
 *    since the first export and brings back no admin session mode revoked;
 *  - a dry run of prune changes nothing; prune --write --accept-problems
 *    removes the copied uid entries, also of the profile refreshed before
 *    the switch and taken over again by a central sign-in in session mode
 *    (functions/centralSignIn's adapter, changedAfterCopy 0), and
 *    of an admin revoked there, rewrites the card payment owners, drops the
 *    nodes of Firebase Authentication and leaves the problems, guest,
 *    kiosk, the static login and every other node; a second prune writes
 *    nothing;
 *  - stdout and stderr name no address, e-mail key or uid of the fixture;
 *    the report file does, and only it;
 *  - node cli.js with its own store copies and prunes on the emulator,
 *    and ends (its app deleted).
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const fromFunctions = name => require(require.resolve(name, { paths: [path.join(__dirname, '../../functions')] }));
const { initializeApp, deleteApp } = fromFunctions('firebase-admin/app');
const { getDatabase } = fromFunctions('firebase-admin/database');

const projects = require('../../projects');
const { buildRules } = require('../../tasks/processFirebaseRules');
const { request, loadRules } = require('./emulatorWrites');
const { main } = require('../../tasks/migrateToSessionKeys/cli');
const { createRtdbMigrationStore } = require('../../tasks/migrateToSessionKeys/adapters/rtdbStore');
const { DROPPED_NODES, MARKS, fingerprint } = require('../../tasks/migrateToSessionKeys/domain/plan');
const {
  UIDS, STATIC_LOGIN, CENTRAL_LOGIN_UID, ADDRESSES, KEYS, PASSWORD_HASH, USERS_EXPORT, PILOT_PROFILE, ADMIN_PROFILE,
  MERGE_PROFILE, SESSION_KEYS, personalSessions, databaseBefore,
} = require('../../tasks/migrateToSessionKeys/testing/fixture');
const { createRtdbLoginStore } = require('../../functions/account/adapters/rtdbLoginStore');
const { createRtdbOwnProfileStore } = require('../../functions/account/adapters/rtdbOwnProfileStore');
const { createRtdbProfiles } = require('../../functions/centralSignIn/adapters/rtdbProfiles');

const NAMESPACE = 'demo-migrate-session-keys';
const LSPL_TEST_URL = 'https://lspl-test-default-rtdb.europe-west1.firebasedatabase.app';
// The emulator's namespace of lspl test's URL, as the Admin SDK of the
// command derives it on FIREBASE_DATABASE_EMULATOR_HOST
const LSPL_TEST_NAMESPACE = 'lspl-test-default-rtdb';
const CLI = path.join(__dirname, '../../tasks/migrateToSessionKeys/cli.js');
const LOCAL_EMULATOR = /^(127\.0\.0\.1|localhost):[0-9]{1,5}$/;
const LATE = Object.freeze({ uid: 'uLate4Gh7Jk0Lz3Xc6Vb9Nm2Qw5Er', address: 'late@example.com', key: 'late@example%2Ecom' });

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

const IDENTIFIERS = [
  ...Object.values(ADDRESSES), ...Object.values(KEYS), ...Object.values(UIDS),
  'Admin.Person@Example.COM', 'TWIN@example.com', ...Object.values(LATE),
];
const leaked = text => IDENTIFIERS.filter(identifier => text.includes(identifier));

const sink = () => {
  const chunks = [];
  return { write: (text) => { chunks.push(String(text)); return true; }, get text() { return chunks.join(''); } };
};

const lineValue = (text, name) => {
  const match = new RegExp(`^\\s*${name}: (\\d+)\\s*$`, 'm').exec(text);
  return match ? Number(match[1]) : null;
};

const clone = value => JSON.parse(JSON.stringify(value));
// The whole of a namespace, as the emulator's owner
async function emulatorRead(namespace) {
  const response = await fetch(`http://${process.env.FIREBASE_DATABASE_EMULATOR_HOST}/.json?ns=${namespace}`, {
    headers: { Authorization: 'Bearer owner' }, signal: AbortSignal.timeout(60000),
  });
  return { status: response.status, text: await response.text() };
}
const mark = (node, uid, key, value) => fingerprint({ target: `/${node}/${key}`, value });

(async () => {
  assert.ok(LOCAL_EMULATOR.test(process.env.FIREBASE_DATABASE_EMULATOR_HOST || ''),
    'FIREBASE_DATABASE_EMULATOR_HOST is not the emulator on this machine; run via npm run test:rules');
  process.stdout.write('migration to the e-mail keys of session mode (lspl test, emulator)\n');

  const lspl = projects.load('lspl');
  assert.strictEqual(lspl.environments.test.firebaseDatabaseUrl, LSPL_TEST_URL);
  await loadRules(NAMESPACE, buildRules(lspl, { env: 'test', project: 'lspl' }));

  const credential = { getAccessToken: async () => ({ access_token: 'owner', expires_in: 3600 }) };
  const app = initializeApp({
    projectId: NAMESPACE, databaseURL: `https://${NAMESPACE}.firebaseio.com`, credential,
  }, 'migrate-session-keys');
  const database = getDatabase(app);
  const db = () => database;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'migrate-session-keys-'));
  const usersFile = path.join(dir, 'users.json');
  fs.writeFileSync(usersFile, JSON.stringify(USERS_EXPORT));
  const firstExport = path.join(dir, 'users-1.json');
  fs.writeFileSync(firstExport, JSON.stringify(USERS_EXPORT));
  const scratchReport = path.join(dir, 'scratch-report.json');
  const outputs = [];

  const contents = async () => (await database.ref('/').once('value')).val() || {};
  // Runs the command line on the emulator's namespace: openStore gets the
  // URL the command names and must be lspl test's
  const run = async (phase, ...flags) => {
    const stdout = sink();
    const stderr = sink();
    const opened = [];
    const report = flags.includes('--report') ? [] : ['--report', scratchReport];
    const code = await main([phase, '--project', 'lspl', '--env', 'test', '--database-url', LSPL_TEST_URL,
      '--users', usersFile, ...report, ...flags], {
      openStore: (databaseUrl) => {
        opened.push(databaseUrl);
        assert.strictEqual(databaseUrl, LSPL_TEST_URL);
        return createRtdbMigrationStore({ db });
      },
      stdout,
      stderr,
    });
    outputs.push(stdout.text, stderr.text);
    return { code, stdout: stdout.text, stderr: stderr.text, opened };
  };

  try {
    await request(NAMESPACE, 'PUT', '', databaseBefore());
    const before = await contents();
    await check('the fixture is seeded as it is', () => assert.deepStrictEqual(before, databaseBefore()));

    await check('a dry run of copy changes nothing: exit 1 for its problems, 0 when they are accepted', async () => {
      const refused = await run('copy');
      const accepted = await run('copy', '--accept-problems');
      assert.deepStrictEqual([refused.code, accepted.code], [1, 0]);
      assert.deepStrictEqual(accepted.opened, [LSPL_TEST_URL]);
      assert.strictEqual(lineValue(accepted.stdout, 'operations'), 7);
      assert.strictEqual(lineValue(accepted.stdout, 'disabled'), 2);
      assert.strictEqual(lineValue(accepted.stdout, 'written'), 0);
      assert.deepStrictEqual(await contents(), before);
    });

    await check('copy --write without --accept-problems writes nothing', async () => {
      const result = await run('copy', '--write');
      assert.strictEqual(result.code, 1);
      assert.deepStrictEqual(await contents(), before);
    });

    const report = path.join(dir, 'copy-report.json');
    let copied = null;
    await check('copy --write --accept-problems adds the e-mail-key entries next to the uid entries', async () => {
      const result = await run('copy', '--write', '--accept-problems', '--report', report);
      assert.strictEqual(result.code, 0);
      assert.strictEqual(lineValue(result.stdout, 'written'), 7);
      copied = await contents();
      const expected = databaseBefore();
      Object.assign(expected.admins, { [KEYS.admin]: true, [KEYS.conflict]: true });
      Object.assign(expected.logins, {
        [KEYS.pilot]: { hintsDismissable: true },
        [KEYS.admin]: { admin: true, links: true, movementDetectionVisible: true },
      });
      Object.assign(expected.profiles, { [KEYS.pilot]: PILOT_PROFILE, [KEYS.admin]: ADMIN_PROFILE });
      expected[MARKS] = {
        admins: {
          [UIDS.admin]: mark('admins', UIDS.admin, KEYS.admin, true),
          [UIDS.conflict]: mark('admins', UIDS.conflict, KEYS.conflict, true),
        },
        logins: {
          [UIDS.pilot]: mark('logins', UIDS.pilot, KEYS.pilot, before.logins[UIDS.pilot]),
          [UIDS.admin]: mark('logins', UIDS.admin, KEYS.admin, before.logins[UIDS.admin]),
        },
        profiles: {
          [UIDS.pilot]: mark('profiles', UIDS.pilot, KEYS.pilot, PILOT_PROFILE),
          [UIDS.admin]: mark('profiles', UIDS.admin, KEYS.admin, ADMIN_PROFILE),
          [UIDS.merge]: mark('profiles', UIDS.merge, KEYS.merge, MERGE_PROFILE),
        },
      };
      assert.deepStrictEqual(copied, expected);
    });

    await check('after copy, Firebase mode reads by uid what it read before, session mode reads the copies', async () => {
      const logins = createRtdbLoginStore({ db });
      const profiles = createRtdbOwnProfileStore({ db });
      assert.deepStrictEqual(await logins.loadLogin(UIDS.admin), before.logins[UIDS.admin]);
      assert.deepStrictEqual(await profiles.load(UIDS.pilot), PILOT_PROFILE);
      assert.strictEqual((await database.ref(`/admins/${UIDS.admin}`).once('value')).val(), true);
      assert.deepStrictEqual(await logins.loadLogin(KEYS.admin), before.logins[UIDS.admin]);
      assert.deepStrictEqual(await profiles.load(KEYS.pilot), PILOT_PROFILE);
      assert.strictEqual((await database.ref(`/admins/${KEYS.admin}`).once('value')).val(), true);
      // A true under the uid never overrides a false under the key
      assert.strictEqual((await database.ref(`/admins/${KEYS.merge}`).once('value')).val(), false);
      // A disabled user is never mapped
      assert.strictEqual((await database.ref(`/admins/${KEYS.disabled}`).once('value')).val(), null);
      assert.strictEqual(await profiles.load(KEYS.disabled), null);
    });

    await check('the report names the decisions and problems; it is the operator\'s file alone', async () => {
      assert.strictEqual(fs.statSync(report).mode & 0o777, 0o600);
      const text = fs.readFileSync(report, 'utf8');
      const content = JSON.parse(text);
      assert.match(content.personalData, /personal data/i);
      assert.strictEqual(content.written, 7);
      assert.strictEqual(content.problems.length, 11);
      assert.ok(content.problems.some(problem => problem.type === 'disabled' && problem.uid === UIDS.disabled));
      assert.ok(text.includes(KEYS.pilot), 'the report names the e-mail keys');
      assert.ok(!text.includes(PASSWORD_HASH), 'the report carries a secret of the export');
    });

    await check('a second copy writes nothing', async () => {
      const result = await run('copy', '--write', '--accept-problems');
      assert.strictEqual(result.code, 0);
      assert.strictEqual(lineValue(result.stdout, 'operations'), 0);
      assert.strictEqual(lineValue(result.stdout, 'written'), 0);
      assert.deepStrictEqual(await contents(), copied);
    });

    await check('the store creates an entry only where it is absent (never overwrites one written meanwhile)', async () => {
      const store = createRtdbMigrationStore({ db });
      const path0 = `/profiles/${KEYS.pilot}`;
      assert.strictEqual(await store.createIfAbsent(path0, { firstname: 'Overwritten' }), false);
      assert.deepStrictEqual((await database.ref(path0).once('value')).val(), PILOT_PROFILE);
      const fresh = '/migrateProbe/created';
      assert.strictEqual(await store.createIfAbsent(fresh, { probe: true }), true);
      assert.deepStrictEqual((await database.ref(fresh).once('value')).val(), { probe: true });
      await database.ref('/migrateProbe').remove();
      assert.deepStrictEqual(await contents(), copied);
    });

    await check('the store updates an entry only while it holds what was read (never one changed meanwhile)', async () => {
      const store = createRtdbMigrationStore({ db });
      const probe = '/migrateProbe/refreshed';
      assert.strictEqual(await store.updateIfUnchanged(probe, { a: 1 }, { a: 2 }), false);
      assert.strictEqual((await database.ref(probe).once('value')).val(), null);
      await database.ref(probe).set({ a: 1, b: { c: true } });
      assert.strictEqual(await store.updateIfUnchanged(probe, { a: 0 }, { a: 2 }), false);
      assert.deepStrictEqual((await database.ref(probe).once('value')).val(), { a: 1, b: { c: true } });
      assert.strictEqual(await store.updateIfUnchanged(probe, { b: { c: true }, a: 1 }, { a: 2 }), true);
      assert.deepStrictEqual((await database.ref(probe).once('value')).val(), { a: 2 });
      await database.ref('/migrateProbe').remove();
      assert.deepStrictEqual(await contents(), copied);
    });

    const firstMarks = copied ? clone(copied[MARKS]) : null;
    const signedInAt = new Date('2026-12-20T09:00:00.000Z');
    await check('a central sign-in in Firebase mode before the switch: copy again refreshes the copy', async () => {
      await createRtdbProfiles({ db }).takeOver(UIDS.pilot, {
        firstname: 'Pia', lastname: 'Pilot', phone: '+41790000008', aircrafts: { 'HB-KOF': true },
      }, { email: ADDRESSES.pilot, now: () => signedInAt });
      const signedIn = (await database.ref(`/profiles/${UIDS.pilot}`).once('value')).val();
      assert.strictEqual(signedIn.centralProfileSyncedAt, signedInAt.toISOString());
      const result = await run('copy', '--write', '--accept-problems');
      assert.strictEqual(result.code, 0);
      assert.strictEqual(lineValue(result.stdout, 'refresh'), 1);
      assert.strictEqual(lineValue(result.stdout, 'conflict'), 2);
      assert.strictEqual(lineValue(result.stdout, 'written'), 1);
      const after = await contents();
      const expected = clone(copied);
      expected.profiles[UIDS.pilot] = signedIn;
      expected.profiles[KEYS.pilot] = signedIn;
      expected[MARKS].profiles[UIDS.pilot] = mark('profiles', UIDS.pilot, KEYS.pilot, signedIn);
      assert.deepStrictEqual(after, expected);
      copied = after;
      const again = await run('copy', '--write', '--accept-problems');
      assert.strictEqual(lineValue(again.stdout, 'operations'), 0);
      assert.deepStrictEqual(await contents(), copied);
    });

    await check('prune is refused before the switch was deployed and verified: nothing written', async () => {
      const result = await run('prune', '--write', '--accept-problems');
      assert.strictEqual(result.code, 2);
      assert.match(result.stderr, /verified/);
      assert.deepStrictEqual(await contents(), copied);
    });

    // The switch: the functions of session mode run. A central sign-in
    // (the verification) leaves a personal session and takes the pilot's
    // profile over under the e-mail key; an admin is revoked by removing
    // the key's entry; a user created between the first export and the
    // switch is in the new export
    let switched = null;
    const takenOverAt = new Date('2026-12-21T10:00:00.000Z');
    await check('the switch, as session mode leaves the database', async () => {
      await database.ref(`/sessions/${SESSION_KEYS.personal}`).set(personalSessions()[SESSION_KEYS.personal]);
      await createRtdbProfiles({ db }).takeOver(KEYS.pilot, {
        firstname: 'Pia', lastname: 'Pilot', phone: '+41790000009', aircrafts: { 'HB-KOF': true },
      }, { email: ADDRESSES.pilot, now: () => takenOverAt });
      await database.ref(`/admins/${KEYS.admin}`).remove();
      await database.ref(`/profiles/${LATE.uid}`).set({ firstname: 'Lea' });
      fs.writeFileSync(usersFile, JSON.stringify({
        users: [...USERS_EXPORT.users, { localId: LATE.uid, email: LATE.address, emailVerified: true }],
      }));
      switched = await contents();
      assert.strictEqual(switched.profiles[KEYS.pilot].centralProfileSyncedAt, takenOverAt.toISOString());
    });

    await check('once the switch is live, copy is refused without --only-uids-not-in', async () => {
      const result = await run('copy', '--write', '--accept-problems');
      assert.strictEqual(result.code, 2);
      assert.match(result.stderr, /--only-uids-not-in/);
      assert.deepStrictEqual(await contents(), switched);
    });

    await check('copy --only-uids-not-in copies the new user alone and brings back no revoked admin', async () => {
      const result = await run('copy', '--write', '--accept-problems', '--only-uids-not-in', firstExport);
      assert.strictEqual(result.code, 0);
      assert.strictEqual(lineValue(result.stdout, 'written'), 1);
      const after = await contents();
      const expected = clone(switched);
      expected.profiles[LATE.key] = { firstname: 'Lea' };
      expected[MARKS].profiles[LATE.uid] = mark('profiles', LATE.uid, LATE.key, { firstname: 'Lea' });
      assert.deepStrictEqual(after, expected);
      assert.strictEqual(after.admins[KEYS.admin], undefined);
      switched = after;
    });

    await check('a dry run of prune changes nothing', async () => {
      const result = await run('prune', '--accept-problems');
      assert.strictEqual(result.code, 0);
      assert.strictEqual(lineValue(result.stdout, 'operations'), 5 + DROPPED_NODES.length);
      assert.strictEqual(lineValue(result.stdout, 'written'), 0);
      assert.deepStrictEqual(await contents(), switched);
    });

    let pruned = null;
    await check('prune --write --accept-problems removes the copied uid entries and the Firebase nodes', async () => {
      const result = await run('prune', '--write', '--accept-problems');
      assert.strictEqual(result.code, 0);
      assert.strictEqual(lineValue(result.stdout, 'written'), 5 + DROPPED_NODES.length);
      // The profile taken over and the admin revoked in session mode are
      // no problem: their uid entries were still as copied
      assert.strictEqual(lineValue(result.stdout, 'changedAfterCopy'), 0);
      assert.strictEqual(lineValue(result.stdout, 'conflict'), 2);
      assert.strictEqual(lineValue(result.stdout, 'notCopied'), 0);
      pruned = await contents();
      const expected = clone(switched);
      [`/admins/${UIDS.admin}`, `/admins/${UIDS.conflict}`, `/logins/${UIDS.pilot}`, `/logins/${UIDS.admin}`,
        `/profiles/${UIDS.pilot}`, `/profiles/${UIDS.admin}`, `/profiles/${UIDS.merge}`, `/profiles/${LATE.uid}`]
        .forEach((entry) => {
          const [, node, key] = entry.split('/');
          delete expected[node][key];
        });
      delete expected[MARKS];
      expected['card-payments']['-PayPilot0000000001'].owner = KEYS.pilot;
      expected['card-payments']['-PayAdmin0000000006'].owner = KEYS.admin;
      DROPPED_NODES.forEach(node => delete expected[node]);
      assert.deepStrictEqual(pruned, expected);
      // What it left: the session mode entries, the problems, guest, kiosk,
      // the static login, the central login's payment
      assert.strictEqual(pruned.profiles[KEYS.pilot].centralProfileSyncedAt, takenOverAt.toISOString());
      assert.strictEqual(pruned.admins[KEYS.admin], undefined);
      assert.strictEqual(pruned.admins[STATIC_LOGIN], true);
      assert.strictEqual(pruned.admins[UIDS.merge], true);
      assert.strictEqual(pruned.admins[UIDS.disabled], true);
      assert.deepStrictEqual(pruned.logins.guest, before.logins.guest);
      assert.deepStrictEqual(pruned.profiles[UIDS.unverified], before.profiles[UIDS.unverified]);
      assert.deepStrictEqual(pruned.profiles[UIDS.conflict], before.profiles[UIDS.conflict]);
      assert.strictEqual(pruned['card-payments']['-PayLogin0000000004'].owner, CENTRAL_LOGIN_UID);
      assert.strictEqual(pruned['card-payments']['-PayGone00000000005'].owner, UIDS.gone);
    });

    await check('a second prune writes nothing', async () => {
      const result = await run('prune', '--write', '--accept-problems');
      assert.strictEqual(result.code, 0);
      assert.strictEqual(lineValue(result.stdout, 'operations'), 0);
      assert.deepStrictEqual(await contents(), pruned);
    });

    // The command itself, with its own store: the Admin SDK of
    // functions/node_modules on the emulator of this machine. The
    // namespace is the one the SDK derives from lspl test's URL.
    const cli = (phase, ...flags) => {
      const result = spawnSync(process.execPath, [CLI, phase, '--project', 'lspl', '--env', 'test',
        '--database-url', LSPL_TEST_URL, '--users', firstExport, '--report', scratchReport, ...flags], {
        encoding: 'utf8',
        timeout: 60000,
        env: { PATH: process.env.PATH, FIREBASE_DATABASE_EMULATOR_HOST: process.env.FIREBASE_DATABASE_EMULATOR_HOST },
      });
      outputs.push(result.stdout || '', result.stderr || '');
      return result;
    };
    const lsplNamespace = async () => {
      const { status, text } = await emulatorRead(LSPL_TEST_NAMESPACE);
      assert.strictEqual(status, 200);
      return JSON.parse(text) || {};
    };
    await check('node cli.js with its own store (Admin SDK on the emulator) copies, prunes and ends', async () => {
      await request(LSPL_TEST_NAMESPACE, 'PUT', '', databaseBefore());
      const copy = cli('copy', '--write', '--accept-problems');
      assert.deepStrictEqual([copy.status, copy.signal, copy.error], [0, null, undefined], copy.stderr);
      assert.match(copy.stderr, /FIREBASE_DATABASE_EMULATOR_HOST/);
      assert.strictEqual(lineValue(copy.stdout, 'written'), 7);
      const afterCopy = await lsplNamespace();
      assert.deepStrictEqual(afterCopy.profiles[KEYS.pilot], PILOT_PROFILE);
      assert.deepStrictEqual(afterCopy[MARKS], firstMarks);
      await request(LSPL_TEST_NAMESPACE, 'PUT', `sessions/${SESSION_KEYS.personal}`,
        personalSessions()[SESSION_KEYS.personal]);
      const prune = cli('prune', '--write', '--accept-problems');
      assert.deepStrictEqual([prune.status, prune.signal, prune.error], [0, null, undefined], prune.stderr);
      const afterPrune = await lsplNamespace();
      assert.strictEqual(afterPrune.profiles[UIDS.pilot], undefined);
      assert.strictEqual(afterPrune[MARKS], undefined);
      assert.strictEqual(afterPrune['card-payments']['-PayPilot0000000001'].owner, KEYS.pilot);
    });

    await check('node cli.js refuses an emulator host that is not on this machine (exit 3, nothing read)', async () => {
      const result = spawnSync(process.execPath, [CLI, 'copy', '--project', 'lspl', '--env', 'test',
        '--database-url', LSPL_TEST_URL, '--users', firstExport, '--report', scratchReport], {
        encoding: 'utf8', timeout: 60000, env: { PATH: process.env.PATH, FIREBASE_DATABASE_EMULATOR_HOST: 'db.example.com:9000' },
      });
      assert.deepStrictEqual([result.status, result.signal], [3, null]);
      assert.match(result.stderr, /emulator-host-not-local/);
    });

    await check('stdout and stderr (also of node cli.js) name no address, e-mail key or uid', () => {
      outputs.forEach((text) => {
        assert.deepStrictEqual(leaked(text), []);
        assert.ok(!text.includes('@'), 'an address on stdout or stderr');
      });
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    await deleteApp(app);
  }

  if (failures > 0) {
    console.error(`\n${failures} check(s) of the migration to the e-mail keys failed on the emulator`);
    process.exit(1);
  }
  console.log('\nThe migration to the e-mail keys copies and prunes on the emulator as planned');
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
