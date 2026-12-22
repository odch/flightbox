/** @jest-environment node */
'use strict';

// The command line of the migration to the e-mail keys of session mode
// (FA7, tasks/migrateToSessionKeys/README.md), with the store port in
// memory (testing/memoryStore.js): no database, no credentials, no
// network. The emulator run (test/rules/migrateToSessionKeys.rules.js)
// does the same against the Realtime Database adapter.
//
//   node tasks/migrateToSessionKeys/cli.js <copy|prune>
//     --project <name> --env <test|production>
//     --database-url <the environment's firebaseDatabaseUrl, exactly>
//     --users <firebase auth:export file (JSON)> --report <file>
//     [--only-uids-not-in <the export of the first copy>] (copy)
//     [--write] [--accept-problems] [--allow-production]
//
// main(argv, deps) resolves to the exit code: 0 done (or nothing to do),
// 1 problems not accepted (nothing written) or entries written by someone
// else while copying, 2 refused before the database was opened or because
// its instance sessions do not fit the phase, 3 the database failed.
// deps: {loadProject, openStore, stdout, stderr, env, loadAdmin}
// (stdout/stderr: {write(text)}); openStore(databaseUrl) -> store.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const projects = require('../../projects');
const { main } = require('./cli');
const { DROPPED_NODES } = require('./domain/plan');
const { createMemoryStore } = require('./testing/memoryStore');
const {
  UIDS, STATIC_LOGIN, ADDRESSES, KEYS, PASSWORD_HASH, USERS_EXPORT, PILOT_PROFILE, SESSION_KEYS, personalSessions,
  kioskSessions, databaseBefore,
} = require('./testing/fixture');

const LSPL_TEST_URL = 'https://lspl-test-default-rtdb.europe-west1.firebasedatabase.app';
const LSPL_PROD_URL = 'https://lspl-prod-default-rtdb.europe-west1.firebasedatabase.app';

const ROOT = path.join(__dirname, '..', '..');

let dir;
let usersFile;
let reportFile;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'migrate-session-keys-'));
  usersFile = path.join(dir, 'users.json');
  reportFile = path.join(dir, 'report.json');
  fs.writeFileSync(usersFile, JSON.stringify(USERS_EXPORT));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const sink = () => {
  const chunks = [];
  return { write: (text) => { chunks.push(String(text)); return true; }, get text() { return chunks.join(''); } };
};

// Runs main with a store in memory (`store`, default: the fixture's
// database); resolves to {code, stdout, stderr, store, opened}
async function run(args, { store = createMemoryStore(databaseBefore()), loadProject } = {}) {
  const stdout = sink();
  const stderr = sink();
  const opened = [];
  const code = await main(args, {
    ...(loadProject ? { loadProject } : {}),
    openStore: (databaseUrl) => {
      opened.push(databaseUrl);
      return store;
    },
    stdout,
    stderr,
  });
  return { code, stdout: stdout.text, stderr: stderr.text, store, opened };
}

// lspl test, with the report to the scratch directory unless flags name one
const lsplTest = (phase, ...flags) => [
  phase, '--project', 'lspl', '--env', 'test', '--database-url', LSPL_TEST_URL, '--users', usersFile,
  ...(flags.includes('--report') ? [] : ['--report', reportFile]), ...flags,
];

// The switch to session mode is live and verified: a central sign-in in
// session mode left a personal instance session
const switched = data => ({ ...data, sessions: personalSessions() });
const switchStore = async (store) => {
  await store.update({ [`/sessions/${SESSION_KEYS.personal}`]: personalSessions()[SESSION_KEYS.personal] });
};

// Every personal identifier of the fixture: the addresses (also as e-mail
// keys and as they are in the export) and the uids of the export
const IDENTIFIERS = [
  ...Object.values(ADDRESSES), ...Object.values(KEYS), ...Object.values(UIDS),
  'Admin.Person@Example.COM', 'TWIN@example.com', 'not an address',
];
const leaked = text => IDENTIFIERS.filter(identifier => text.includes(identifier));

const lineValue = (text, name) => {
  const match = new RegExp(`^\\s*${name}: (\\d+)\\s*$`, 'm').exec(text);
  return match ? Number(match[1]) : null;
};

describe('tasks/migrateToSessionKeys cli', () => {
  describe('refusals, before any database is opened (exit 2)', () => {
    it.each([
      ['no phase', ['--project', 'lspl']],
      ['an unknown phase', ['move', '--project', 'lspl', '--env', 'test', '--database-url', LSPL_TEST_URL]],
      ['an unknown flag', null],
      ['no --project', ['copy', '--env', 'test', '--database-url', LSPL_TEST_URL]],
      ['no --env', ['copy', '--project', 'lspl', '--database-url', LSPL_TEST_URL]],
      ['no --database-url', ['copy', '--project', 'lspl', '--env', 'test']],
      ['a flag without its value', ['copy', '--project', 'lspl', '--env', 'test', '--database-url']],
    ])('refuses %s', async (_, args) => {
      const argv = args || [...lsplTest('copy'), '--force'];

      const result = await run(argv);

      expect(result.code).toBe(2);
      expect(result.opened).toEqual([]);
      expect(result.stderr).not.toBe('');
    });

    it('refuses a run without --users', async () => {
      const result = await run(['copy', '--project', 'lspl', '--env', 'test', '--database-url', LSPL_TEST_URL]);

      expect(result.code).toBe(2);
      expect(result.opened).toEqual([]);
      expect(result.stderr).toMatch(/--users/);
    });

    it('refuses a run without --report, also a dry run (the problems are reviewed there)', async () => {
      const result = await run(['copy', '--project', 'lspl', '--env', 'test', '--database-url', LSPL_TEST_URL,
        '--users', usersFile]);

      expect(result.code).toBe(2);
      expect(result.opened).toEqual([]);
      expect(result.stderr).toMatch(/--report/);
    });

    it.each([
      ['the report', () => lsplTest('copy', '--report', path.join(ROOT, 'copy-report.json'))],
      ['the report, relative to the repository it runs in', () => lsplTest('copy', '--report', 'copy-report.json')],
      ['the report, in a directory of the repository', () => lsplTest('copy', '--report',
        path.join(ROOT, 'tasks', '..', 'projects', 'report.json'))],
      ['the export', () => ['copy', '--project', 'lspl', '--env', 'test', '--database-url', LSPL_TEST_URL,
        '--users', path.join(ROOT, 'users.json'), '--report', reportFile]],
      ['the export of the first copy', () => lsplTest('copy', '--only-uids-not-in', path.join(ROOT, 'users-1.json'))],
      ['the report, at the root under a name that starts with two dots', () => lsplTest('copy', '--report',
        path.join(ROOT, '..report.json'))],
      ['the export, at the root under a name that starts with two dots', () => ['copy', '--project', 'lspl',
        '--env', 'test', '--database-url', LSPL_TEST_URL, '--users', path.join(ROOT, '..users.json'),
        '--report', reportFile]],
    ])('refuses %s in the repository (personal data), before reading or writing it', async (_, args) => {
      const cwd = process.cwd();
      process.chdir(ROOT);
      let result;
      try {
        result = await run(args());
      } finally {
        process.chdir(cwd);
      }

      expect(result.code).toBe(2);
      expect(result.opened).toEqual([]);
      expect(result.stderr).toMatch(/repository/);
      ['copy-report.json', 'users.json', 'users-1.json', path.join('projects', 'report.json'), '..report.json',
        '..users.json']
        .forEach(file => expect([file, fs.existsSync(path.join(ROOT, file))]).toEqual([file, false]));
    });

    it('refuses --only-uids-not-in for prune', async () => {
      const result = await run(lsplTest('prune', '--only-uids-not-in', usersFile));

      expect(result.code).toBe(2);
      expect(result.opened).toEqual([]);
      expect(result.stderr).toMatch(/--only-uids-not-in/);
    });

    it('refuses an export that is missing', async () => {
      fs.rmSync(usersFile);

      const result = await run(lsplTest('copy'));

      expect(result.code).toBe(2);
      expect(result.opened).toEqual([]);
    });

    it.each([
      ['no JSON', 'users'],
      ['no users', '{"kind": "identitytoolkit#DownloadAccountResponse"}'],
      ['a user without localId', '{"users": [{"email": "pilot@example.com", "emailVerified": true}]}'],
    ])('refuses an export with %s, naming no address', async (_, content) => {
      fs.writeFileSync(usersFile, content);

      const result = await run(lsplTest('copy'));

      expect(result.code).toBe(2);
      expect(result.opened).toEqual([]);
      expect(result.stderr).not.toContain('@');
    });

    it('refuses an unknown project', async () => {
      const result = await run(['copy', '--project', 'no-such-project', '--env', 'test',
        '--database-url', LSPL_TEST_URL, '--users', usersFile, '--report', reportFile]);

      expect(result.code).toBe(2);
      expect(result.opened).toEqual([]);
    });

    it('refuses an environment the project does not have', async () => {
      const result = await run(['copy', '--project', 'lspl', '--env', 'staging',
        '--database-url', LSPL_TEST_URL, '--users', usersFile, '--report', reportFile]);

      expect(result.code).toBe(2);
      expect(result.opened).toEqual([]);
    });

    it('refuses a project that keeps Firebase Authentication (firebaseAuth not false)', async () => {
      const url = projects.load('lszm').environments.test.firebaseDatabaseUrl;

      const result = await run(['copy', '--project', 'lszm', '--env', 'test', '--database-url', url, '--users', usersFile,
        '--report', reportFile]);

      expect(result.code).toBe(2);
      expect(result.opened).toEqual([]);
      expect(result.stderr).toMatch(/firebaseAuth/);
    });

    it('refuses a production environment without --allow-production', async () => {
      const result = await run(['copy', '--project', 'lspl', '--env', 'production',
        '--database-url', LSPL_PROD_URL, '--users', usersFile, '--report', reportFile]);

      expect(result.code).toBe(2);
      expect(result.opened).toEqual([]);
      expect(result.stderr).toMatch(/--allow-production/);
    });

    it('refuses lsze production also with --allow-production: it keeps Firebase Authentication', async () => {
      const result = await run(['copy', '--project', 'lsze', '--env', 'production',
        '--database-url', 'https://lsze-prod-default-rtdb.europe-west1.firebasedatabase.app', '--users', usersFile, '--report', reportFile, '--allow-production']);

      expect(result.code).toBe(2);
      expect(result.opened).toEqual([]);
      expect(result.stderr).toMatch(/firebaseAuth/);
    });

    it.each([
      ['of another environment', LSPL_PROD_URL],
      ['with a trailing slash', `${LSPL_TEST_URL}/`],
      ['of the emulator', 'http://127.0.0.1:9000/?ns=lspl-test-default-rtdb'],
      ['in another case', LSPL_TEST_URL.toUpperCase()],
    ])('refuses a database URL %s: it must be the environment\'s exactly', async (_, url) => {
      const result = await run(['copy', '--project', 'lspl', '--env', 'test', '--database-url', url,
        '--users', usersFile, '--report', reportFile]);

      expect(result.code).toBe(2);
      expect(result.opened).toEqual([]);
      expect(result.stderr).toMatch(/database/i);
    });
  });

  describe('lspl test (firebaseAuth: false)', () => {
    it('opens the database of the URL named, which is the environment\'s', async () => {
      const result = await run(lsplTest('copy', '--accept-problems'));

      expect(result.opened).toEqual([LSPL_TEST_URL]);
      expect(result.code).toBe(0);
    });

    it('is a dry run by default: reads, prints counts and writes nothing', async () => {
      const store = createMemoryStore(databaseBefore());

      const result = await run(lsplTest('copy', '--accept-problems'), { store });

      expect(result.code).toBe(0);
      expect(store.updates).toEqual([]);
      expect(store.data).toEqual(databaseBefore());
      expect(result.stdout).toMatch(/dry run/i);
      expect(lineValue(result.stdout, 'operations')).toBe(7);
      expect(lineValue(result.stdout, 'written')).toBe(0);
      expect(lineValue(result.stdout, 'problems')).toBe(11);
      expect(lineValue(result.stdout, 'disabled')).toBe(2);
    });

    it('exits 1 for problems not accepted, in a dry run too', async () => {
      const store = createMemoryStore(databaseBefore());

      const result = await run(lsplTest('copy'), { store });

      expect(result.code).toBe(1);
      expect(store.updates).toEqual([]);
      expect(result.stderr).toMatch(/--accept-problems/);
    });

    it('writes nothing at all with --write while problems are not accepted', async () => {
      const store = createMemoryStore(databaseBefore());

      const result = await run(lsplTest('copy', '--write'), { store });

      expect(result.code).toBe(1);
      expect(store.updates).toEqual([]);
      expect(store.data).toEqual(databaseBefore());
      expect(lineValue(result.stdout, 'written')).toBe(0);
    });

    it('copies with --write --accept-problems: one create per entry, the problems left untouched', async () => {
      const store = createMemoryStore(databaseBefore());

      const result = await run(lsplTest('copy', '--write', '--accept-problems'), { store });

      expect(result.code).toBe(0);
      expect(store.creates).toHaveLength(6);
      expect(store.updates).toHaveLength(7);
      expect(lineValue(result.stdout, 'written')).toBe(7);
      const { profiles, admins } = store.data;
      expect(profiles[KEYS.pilot]).toEqual(PILOT_PROFILE);
      expect(profiles[UIDS.pilot]).toEqual(PILOT_PROFILE);
      expect(admins[KEYS.merge]).toBe(false);
      expect(admins[STATIC_LOGIN]).toBe(true);
      expect(admins).not.toHaveProperty(KEYS.disabled);
      expect(profiles).not.toHaveProperty(KEYS.disabled);
      expect(profiles[KEYS.conflict]).toEqual(databaseBefore().profiles[KEYS.conflict]);
      expect(profiles).not.toHaveProperty(KEYS.twin);
    });

    it('never overwrites an e-mail-key entry written while it copies (exit 1, a conflict in the report)', async () => {
      const takenOver = { firstname: 'Pia', lastname: 'Pilot', centralProfileSyncedAt: '2026-12-21T10:00:00.000Z' };
      const store = createMemoryStore(databaseBefore(), {
        beforeCreate: async (target, self) => {
          if (target === `/profiles/${KEYS.pilot}`) {
            await self.update({ [target]: takenOver });
          }
        },
      });

      const result = await run(lsplTest('copy', '--write', '--accept-problems'), { store });

      expect(result.code).toBe(1);
      expect(store.data.profiles[KEYS.pilot]).toEqual(takenOver);
      expect(store.data.sessionKeyMigration.profiles).not.toHaveProperty(UIDS.pilot);
      expect(store.data.logins[KEYS.pilot]).toEqual({ hintsDismissable: true });
      expect(lineValue(result.stdout, 'written')).toBe(6);
      expect(lineValue(result.stdout, 'conflict')).toBe(3);
      expect(result.stderr).toMatch(/written by someone else/);
      expect(leaked(result.stderr + result.stdout)).toEqual([]);
      const content = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
      expect(content.problems).toContainEqual(expect.objectContaining({
        type: 'conflict', uid: UIDS.pilot, path: `/profiles/${UIDS.pilot}`, whenWriting: true,
      }));
    });

    it('refreshes before the switch an entry still as copied that changed under the uid since', async () => {
      const store = createMemoryStore(databaseBefore());
      await run(lsplTest('copy', '--write', '--accept-problems'), { store });
      const signedIn = { ...PILOT_PROFILE, phone: '+41790000008', centralProfileSyncedAt: '2026-12-20T09:00:00.000Z' };
      await store.update({ [`/profiles/${UIDS.pilot}`]: signedIn });

      const result = await run(lsplTest('copy', '--write', '--accept-problems'), { store });

      expect(result.code).toBe(0);
      expect(lineValue(result.stdout, 'refresh')).toBe(1);
      expect(lineValue(result.stdout, 'written')).toBe(1);
      expect(store.refreshes).toEqual([{ path: `/profiles/${KEYS.pilot}`, expected: PILOT_PROFILE, value: signedIn }]);
      expect(store.data.profiles[KEYS.pilot]).toEqual(signedIn);
      expect(leaked(result.stderr + result.stdout)).toEqual([]);
    });

    it('never refreshes an entry changed under the key while it copies (exit 1, a conflict)', async () => {
      const store = createMemoryStore(databaseBefore());
      await run(lsplTest('copy', '--write', '--accept-problems'), { store });
      await store.update({ [`/profiles/${UIDS.pilot}`]: { ...PILOT_PROFILE, phone: '+41790000008' } });
      const meanwhile = { ...PILOT_PROFILE, firstname: 'Pia Maria' };
      const racing = createMemoryStore(store.data, {
        beforeCreate: async (target, self) => {
          if (target === `/profiles/${KEYS.pilot}`) {
            await self.update({ [target]: meanwhile });
          }
        },
      });

      const result = await run(lsplTest('copy', '--write', '--accept-problems'), { store: racing });

      expect(result.code).toBe(1);
      expect(racing.data.profiles[KEYS.pilot]).toEqual(meanwhile);
      expect(lineValue(result.stdout, 'written')).toBe(0);
      expect(result.stderr).toMatch(/written by someone else/);
      const content = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
      expect(content.problems).toContainEqual(expect.objectContaining({
        type: 'conflict', uid: UIDS.pilot, target: `/profiles/${KEYS.pilot}`, whenWriting: true,
      }));
    });

    it('exits 0 without problems and without --accept-problems', async () => {
      fs.writeFileSync(usersFile, JSON.stringify({
        users: [{ localId: UIDS.pilot, email: ADDRESSES.pilot, emailVerified: true }],
      }));
      const store = createMemoryStore({ profiles: { [UIDS.pilot]: PILOT_PROFILE } });

      const result = await run(lsplTest('copy', '--write'), { store });

      expect(result.code).toBe(0);
      expect(store.data.profiles).toEqual({ [UIDS.pilot]: PILOT_PROFILE, [KEYS.pilot]: PILOT_PROFILE });
      expect(Object.keys(store.data.sessionKeyMigration.profiles)).toEqual([UIDS.pilot]);
      expect(lineValue(result.stdout, 'problems')).toBe(0);
    });

    it('is idempotent: a second copy writes nothing', async () => {
      const store = createMemoryStore(databaseBefore());
      await run(lsplTest('copy', '--write', '--accept-problems'), { store });
      const afterFirst = store.data;

      const second = await run(lsplTest('copy', '--write', '--accept-problems'), { store });

      expect(second.code).toBe(0);
      expect(store.updates).toHaveLength(7);
      expect(store.creates).toHaveLength(6);
      expect(store.data).toEqual(afterFirst);
      expect(lineValue(second.stdout, 'operations')).toBe(0);
      expect(lineValue(second.stdout, 'written')).toBe(0);
    });

    it('refuses copy once the switch is live: it would bring back what session mode removed', async () => {
      const store = createMemoryStore({ ...databaseBefore(), sessions: kioskSessions() });

      const result = await run(lsplTest('copy', '--write', '--accept-problems'), { store });

      expect(result.code).toBe(2);
      expect(store.updates).toEqual([]);
      expect(store.creates).toEqual([]);
      expect(store.reads).toEqual(['sessions']);
      expect(result.stderr).toMatch(/--only-uids-not-in/);
    });

    it('copies after the switch only the users that were not in the first export (--only-uids-not-in)', async () => {
      const store = createMemoryStore(databaseBefore());
      await run(lsplTest('copy', '--write', '--accept-problems'), { store });
      await switchStore(store);
      // Session mode revokes an admin by removing the key's entry; a user
      // created between the first export and the switch
      await store.update({ [`/admins/${KEYS.admin}`]: null, '/profiles/uLate4Gh7Jk0Lz3Xc6Vb9Nm2Qw5Er': { firstname: 'Lea' } });
      const firstExport = path.join(dir, 'users-1.json');
      fs.copyFileSync(usersFile, firstExport);
      fs.writeFileSync(usersFile, JSON.stringify({
        users: [...USERS_EXPORT.users, { localId: 'uLate4Gh7Jk0Lz3Xc6Vb9Nm2Qw5Er', email: 'late@example.com', emailVerified: true }],
      }));

      const result = await run(lsplTest('copy', '--write', '--accept-problems', '--only-uids-not-in', firstExport),
        { store });

      expect(result.code).toBe(0);
      expect(result.stdout).toMatch(/after the switch/);
      expect(lineValue(result.stdout, 'written')).toBe(1);
      expect(store.data.profiles['late@example%2Ecom']).toEqual({ firstname: 'Lea' });
      expect(store.data.admins).not.toHaveProperty(KEYS.admin);
    });

    it('refuses --only-uids-not-in before the switch (no instance session yet)', async () => {
      const store = createMemoryStore(databaseBefore());

      const result = await run(lsplTest('copy', '--only-uids-not-in', usersFile), { store });

      expect(result.code).toBe(2);
      expect(store.updates).toEqual([]);
    });

    it('refuses prune before the switch was deployed and verified (no personal session): nothing written', async () => {
      const store = createMemoryStore(databaseBefore());
      await run(lsplTest('copy', '--write', '--accept-problems'), { store });
      const copied = store.data;
      const updates = store.updates.length;

      const result = await run(lsplTest('prune', '--write', '--accept-problems'), { store });

      expect(result.code).toBe(2);
      expect(store.updates).toHaveLength(updates);
      expect(store.data).toEqual(copied);
      expect(result.stderr).toMatch(/verified/);
    });

    it('prunes after the copy: removes the uid entries, rewrites owners, drops the Firebase nodes', async () => {
      const store = createMemoryStore(databaseBefore());
      await run(lsplTest('copy', '--write', '--accept-problems'), { store });
      await switchStore(store);

      const dry = await run(lsplTest('prune', '--accept-problems'), { store });
      const dataAfterDryRun = store.data;
      const pruned = await run(lsplTest('prune', '--write', '--accept-problems'), { store });
      const again = await run(lsplTest('prune', '--write', '--accept-problems'), { store });

      expect([dry.code, pruned.code, again.code]).toEqual([0, 0, 0]);
      expect(lineValue(dry.stdout, 'written')).toBe(0);
      expect(dataAfterDryRun.profiles).toHaveProperty(UIDS.pilot);
      expect(lineValue(pruned.stdout, 'written')).toBe(4 + DROPPED_NODES.length);
      expect(lineValue(again.stdout, 'operations')).toBe(0);
      const data = store.data;
      expect(data.profiles).not.toHaveProperty(UIDS.pilot);
      expect(data.profiles[KEYS.pilot]).toEqual(PILOT_PROFILE);
      expect(data['card-payments']['-PayPilot0000000001'].owner).toBe(KEYS.pilot);
      expect(data['card-payments']['-PayKiosk0000000002'].owner).toBe('kiosk');
      DROPPED_NODES.forEach(node => expect(data).not.toHaveProperty(node));
      expect(data.admins[STATIC_LOGIN]).toBe(true);
      expect(data.profiles[UIDS.unverified]).toEqual(databaseBefore().profiles[UIDS.unverified]);
    });

    it('refuses to prune what was not copied (exit 1, nothing written)', async () => {
      const store = createMemoryStore(switched(databaseBefore()));

      const result = await run(lsplTest('prune', '--write'), { store });

      expect(result.code).toBe(1);
      expect(store.updates).toEqual([]);
      expect(lineValue(result.stdout, 'problems')).toBeGreaterThan(0);
    });
  });

  describe('personal data', () => {
    it('prints counts only: no address, e-mail key or uid on stdout or stderr', async () => {
      const store = createMemoryStore(databaseBefore());
      const outputs = [];
      for (const args of [
        lsplTest('copy'), lsplTest('copy', '--write', '--accept-problems'), 'switch',
        lsplTest('prune'), lsplTest('prune', '--write', '--accept-problems'),
      ]) {
        if (args === 'switch') {
          await switchStore(store);
        } else {
          const result = await run(args, { store });
          outputs.push(result.stdout, result.stderr);
        }
      }

      outputs.forEach(text => {
        expect(leaked(text)).toEqual([]);
        expect(text).not.toContain('@');
        expect(text).not.toContain(PASSWORD_HASH);
      });
    });

    it('writes the report with the decisions and problems to the file named, for the operator only', async () => {
      const report = path.join(dir, 'copy-report.json');

      const result = await run(lsplTest('copy', '--report', report));

      expect(result.code).toBe(1);
      const content = JSON.parse(fs.readFileSync(report, 'utf8'));
      expect(fs.statSync(report).mode & 0o777).toBe(0o600);
      expect(content).toEqual(expect.objectContaining({
        phase: 'copy',
        project: 'lspl',
        env: 'test',
        databaseUrl: LSPL_TEST_URL,
        write: false,
        written: 0,
        counts: expect.objectContaining({ operations: 7, problems: 11 }),
      }));
      expect(content.personalData).toMatch(/personal data/i);
      expect(content.personalData).toMatch(/delete/i);
      expect(content.problems).toHaveLength(11);
      expect(content.problems).toContainEqual(expect.objectContaining({
        type: 'unverified', uid: UIDS.unverified, path: `/profiles/${UIDS.unverified}`,
      }));
      expect(content.decisions).toContainEqual(expect.objectContaining({
        path: `/profiles/${UIDS.pilot}`, action: 'copy', target: `/profiles/${KEYS.pilot}`,
      }));
      expect(fs.readFileSync(report, 'utf8')).not.toContain(PASSWORD_HASH);
      expect(leaked(result.stdout)).toEqual([]);
    });

    it('reports what it wrote', async () => {
      const report = path.join(dir, 'prune-report.json');
      const store = createMemoryStore(databaseBefore());
      await run(lsplTest('copy', '--write', '--accept-problems'), { store });
      await switchStore(store);

      await run(lsplTest('prune', '--write', '--accept-problems', '--report', report), { store });

      const content = JSON.parse(fs.readFileSync(report, 'utf8'));
      expect(content).toEqual(expect.objectContaining({ phase: 'prune', write: true, written: 4 + DROPPED_NODES.length }));
      expect(content.decisions).toContainEqual(expect.objectContaining({
        path: '/card-payments/-PayPilot0000000001/owner', action: 'rewriteOwner',
      }));
    });
  });

  describe('a database that fails (exit 3)', () => {
    const failing = new Error(`write to /profiles/${KEYS.pilot} failed for ${ADDRESSES.pilot}`);

    it('stops at the first failed update and says how many were written, naming no address', async () => {
      const store = createMemoryStore(databaseBefore(), { failOn: { update: 2 }, error: failing });

      const result = await run(lsplTest('copy', '--write', '--accept-problems'), { store });

      expect(result.code).toBe(3);
      expect(store.updates).toHaveLength(2);
      expect(lineValue(result.stdout, 'written')).toBe(1);
      expect(leaked(result.stdout + result.stderr)).toEqual([]);
      expect(result.stderr).not.toContain('@');
    });

    it('writes nothing when a read fails', async () => {
      const store = createMemoryStore(databaseBefore(), { failOn: { read: 'profiles' }, error: failing });

      const result = await run(lsplTest('copy', '--write', '--accept-problems'), { store });

      expect(result.code).toBe(3);
      expect(store.updates).toEqual([]);
      expect(result.stderr).not.toContain('@');
    });
  });

  describe('a production environment', () => {
    // A project whose production runs without Firebase Authentication:
    // lspl's test environment as its production
    const loadProject = (name) => {
      const conf = projects.load(name);
      if (name !== 'lspl') {
        return conf;
      }
      return {
        ...conf,
        environments: {
          ...conf.environments,
          production: { ...conf.environments.test, firebaseAuth: false, firebaseDatabaseUrl: LSPL_PROD_URL },
        },
      };
    };

    it('still needs --allow-production', async () => {
      const result = await run(['copy', '--project', 'lspl', '--env', 'production', '--database-url', LSPL_PROD_URL,
        '--users', usersFile, '--report', reportFile, '--accept-problems'], { loadProject });

      expect(result.code).toBe(2);
      expect(result.opened).toEqual([]);
    });

    it('runs with --allow-production where it is off', async () => {
      const result = await run(['copy', '--project', 'lspl', '--env', 'production', '--database-url', LSPL_PROD_URL,
        '--users', usersFile, '--report', reportFile, '--accept-problems', '--allow-production'], { loadProject });

      expect(result.code).toBe(0);
      expect(result.opened).toEqual([LSPL_PROD_URL]);
    });
  });

  describe('the default store (the Admin SDK), with firebase-admin faked', () => {
    const fakeAdmin = ({ token = async () => ({ access_token: 'token', expires_in: 3600 }) } = {}) => {
      const calls = { loaded: [], initializeApp: [], deleteApp: 0 };
      const modules = {
        'firebase-admin/app': {
          applicationDefault: () => ({ getAccessToken: token }),
          initializeApp: (options, name) => {
            calls.initializeApp.push({ databaseURL: options.databaseURL, name });
            return { name };
          },
          deleteApp: async () => {
            calls.deleteApp += 1;
          },
        },
        'firebase-admin/database': { getDatabase: () => ({ ref: () => { throw new Error('no database here'); } }) },
      };
      return { calls, loadAdmin: (name) => { calls.loaded.push(name); return modules[name]; } };
    };

    const runDefault = async (env, admin) => {
      const stdout = sink();
      const stderr = sink();
      const code = await main(lsplTest('copy'), { env, loadAdmin: admin.loadAdmin, stdout, stderr });
      return { code, stdout: stdout.text, stderr: stderr.text };
    };

    it('ends with exit 3 without application-default credentials, before any app is initialized', async () => {
      const admin = fakeAdmin({ token: async () => { throw new Error('Could not load the default credentials'); } });

      const result = await runDefault({}, admin);

      expect(result.code).toBe(3);
      expect(result.stderr).toMatch(/no-application-default-credentials/);
      expect(admin.calls.initializeApp).toEqual([]);
    });

    it.each([
      ['a remote host', 'db.example.com:9000'],
      ['a host without port', '127.0.0.1'],
      ['another local-looking name', 'localhost.example.com:9000'],
    ])('ends with exit 3 for FIREBASE_DATABASE_EMULATOR_HOST of %s, loading nothing', async (_, host) => {
      const admin = fakeAdmin();

      const result = await runDefault({ FIREBASE_DATABASE_EMULATOR_HOST: host }, admin);

      expect(result.code).toBe(3);
      expect(result.stderr).toMatch(/emulator-host-not-local/);
      expect(admin.calls.loaded).toEqual([]);
    });

    it('opens exactly the database named, and deletes its app when done (also when a read fails)', async () => {
      const admin = fakeAdmin();

      const result = await runDefault({}, admin);

      expect(result.code).toBe(3);
      expect(admin.calls.initializeApp).toEqual([{ databaseURL: LSPL_TEST_URL, name: 'migrate-to-session-keys' }]);
      expect(admin.calls.deleteApp).toBe(1);
    });
  });

  describe('the entry point (node tasks/migrateToSessionKeys/cli.js)', () => {
    const CLI = path.join(__dirname, 'cli.js');

    it('exits with the code of main: 2 for a refusal, without opening a database', () => {
      const url = projects.load('lszm').environments.test.firebaseDatabaseUrl;

      const result = spawnSync(process.execPath, [CLI, 'copy', '--project', 'lszm', '--env', 'test',
        '--database-url', url, '--users', usersFile, '--report', reportFile],
      { cwd: ROOT, encoding: 'utf8', timeout: 30000 });

      expect(result.status).toBe(2);
      expect(result.stderr).toMatch(/firebaseAuth/);
    });

    it('loads no firebase-admin module until it opens the database', () => {
      const script = `require(${JSON.stringify(CLI)});`
        + 'process.stdout.write(JSON.stringify(Object.keys(require.cache)'
        + '.filter(file => /[\\\\/]firebase-admin[\\\\/]/.test(file))));';

      const result = spawnSync(process.execPath, ['-e', script], { cwd: ROOT, encoding: 'utf8', timeout: 30000 });

      expect(result.status).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual([]);
    });
  });
});
