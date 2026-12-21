/** @jest-environment node */
'use strict';

// FA7 docs: projects/Configuration.md (section firebaseAuth) carries the
// runbook that switches lspl test to session mode, in the order it must
// run, with its commands; the migration has a README of its own that says
// what its report is (personal data, to delete). The steps are found in
// the text by their commands, each after the one before.

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const CONFIGURATION = fs.readFileSync(path.join(ROOT, 'projects', 'Configuration.md'), 'utf8');
const README_FILE = path.join(__dirname, 'README.md');

// The section of a property: from its heading to the next of its level
function sectionOf(markdown, heading) {
  const start = markdown.indexOf(heading);
  expect([heading, start >= 0]).toEqual([heading, true]);
  const level = heading.match(/^#+/)[0];
  const rest = markdown.slice(start + heading.length);
  const next = rest.search(new RegExp(`\\n${level} `));
  return next < 0 ? rest : rest.slice(0, next);
}

const SECTION = sectionOf(CONFIGURATION, '### `firebaseAuth`');
const flat = text => text.replace(/\s+/g, ' ');
const CLI = 'node tasks/migrateToSessionKeys/cli.js';
const LSPL_TEST = '--project lspl --env test --database-url https://lspl-test-default-rtdb.europe-west1.firebasedatabase.app';

// The steps of the runbook as they must follow each other
const RUNBOOK = [
  ['1. export the users', 'firebase auth:export'],
  ['   ... as JSON of lspl-test', '--format=json --project lspl-test'],
  ['2. dry run of copy', `${CLI} copy ${LSPL_TEST}`],
  ['   then copy', '--write'],
  ['3. delete the nine functions', 'firebase functions:delete generateSignInCode'],
  ['   ... of lspl-test', '--project lspl-test --force'],
  ['4. deploy by the push to develop', 'develop'],
  ['5. verify the central sign-in', 'central sign-in'],
  ['   ... an admin', 'admin'],
  ['   ... the kiosk link reopened', 'kiosk'],
  ['   ... a guest', 'guest'],
  ['6. export the users again', 'firebase auth:export "$MIG/users-2.json"'],
  ['   copy only the users new since the first export', `${CLI} copy ${LSPL_TEST} --users "$MIG/users-2.json" --only-uids-not-in "$MIG/users-1.json"`],
  ['   dry run of prune', `${CLI} prune ${LSPL_TEST}`],
  ['   then prune', '--write'],
  ['7. delete the Firebase users', 'Firebase users'],
  ['8. disable Identity Toolkit', 'gcloud services disable identitytoolkit.googleapis.com'],
  ['   and the Secure Token API', 'securetoken.googleapis.com'],
  ['   then delete the directory of the personal data', 'rm -r "$MIG"'],
];

// The runbook's part of the section: from its heading to the way back
const runbookText = () => {
  const text = flat(SECTION);
  return text.slice(text.indexOf('**Switching lspl test**'), text.indexOf('**The way back**'));
};

describe('tasks/migrateToSessionKeys docs', () => {
  describe('projects/Configuration.md, firebaseAuth', () => {
    it('has the runbook of lspl test, step after step', () => {
      const text = flat(SECTION);
      let from = text.indexOf('lspl test');
      expect(from).toBeGreaterThanOrEqual(0);
      RUNBOOK.forEach(([step, marker]) => {
        const at = text.indexOf(marker, from);
        expect([step, marker, at >= 0]).toEqual([step, marker, true]);
        from = at + marker.length;
      });
    });

    it('deletes all nine functions of Firebase Authentication in the runbook\'s command', () => {
      const text = flat(SECTION);
      const command = text.slice(text.indexOf('firebase functions:delete generateSignInCode'));
      ['generateSignInCode', 'verifySignInCode', 'cleanupExpiredSignInCodes', 'generateWebauthnRegistrationOptions',
        'verifyWebauthnRegistration', 'generateWebauthnAuthenticationOptions', 'verifyWebauthnAuthentication',
        'removeWebauthnCredential', 'cleanupExpiredWebauthnChallenges']
        .forEach(name => expect([name, command.slice(0, 600).includes(name)]).toEqual([name, true]));
    });

    it('writes the exports, reports and backups only to a directory outside the repository', () => {
      const text = runbookText();
      expect(text).toContain('mkdir -m 700 -p "$MIG"');
      expect(text).toMatch(/outside\*\* the repository/);
      const files = [...text.matchAll(/(?:--users|--report|--only-uids-not-in|auth:export) (\S+)/g)].map(m => m[1]);
      expect(files.length).toBeGreaterThanOrEqual(10);
      files.forEach(file => expect([file, file.startsWith('"$MIG/')]).toEqual([file, true]));
    });

    it('says in which checkout each step runs, and to install its packages first', () => {
      const text = runbookText();
      expect(text).toMatch(/Steps 1 to 3 run in a checkout of the FA7 pull request's branch/);
      expect(text).toMatch(/keep that pull request unmerged until step 3 is done/);
      expect(text).toMatch(/Steps 5 to 8 run in a checkout of `develop` after the merge/);
      expect(text).toContain('npm ci && (cd functions && npm ci)');
    });

    it('takes a backup of the database before the copy and again before prune', () => {
      const text = runbookText();
      const backups = [...text.matchAll(/backup/g)].map(m => m.index);
      expect(backups[0]).toBeLessThan(text.indexOf(`${CLI} copy`));
      expect(backups.some(at => at > text.indexOf('--only-uids-not-in') && at < text.indexOf(`${CLI} prune`)))
        .toBe(true);
    });

    it('says the way back, before and after prune', () => {
      const text = flat(SECTION);
      expect(text).toMatch(/way back/i);
      expect(text).toMatch(/gcloud services enable identitytoolkit\.googleapis\.com/);
      expect(text).toContain('cleanupExpiredSessions');
    });

    it('removes /sessions on the way back once Firebase mode is deployed again (the phase checks read it)', () => {
      const text = flat(SECTION);
      const wayBack = text.slice(text.indexOf('**The way back**'));
      expect(wayBack).toMatch(/Once that deploy has succeeded, remove `\/sessions`/);
      expect(wayBack).toMatch(/A later switch starts again at step 1/);
    });

    it('copies again just before the merge, with a new export, and resolves disabledAfterCopy first', () => {
      const text = runbookText();
      const stepFour = text.slice(text.indexOf('4. Just before merging'), text.indexOf('5. Verify'));
      expect(stepFour).toContain('firebase auth:export "$MIG/users-1.json" --format=json --project lspl-test');
      expect(stepFour).toMatch(/run the copy of step 2 again/);
      expect(stepFour).toContain('`refresh`');
      expect(stepFour).toMatch(/Resolve every `disabledAfterCopy` before merging/);
      expect(stepFour.indexOf('disabledAfterCopy')).toBeLessThan(stepFour.indexOf('merge the FA7 pull request'));
    });

    it('says which data the migration re-keys, drops and keeps', () => {
      const text = flat(SECTION);
      ['/admins', '/logins', '/profiles', 'card payment', 'webauthnCredentials', 'signInCodes', 'guest', 'kiosk']
        .forEach(term => expect([term, text.includes(term)]).toEqual([term, true]));
    });

    it('says the report is personal data to delete', () => {
      expect(flat(SECTION)).toMatch(/personal data/i);
    });

    it('no longer lists the configuration of lspl and the move of the data as missing', () => {
      expect(SECTION).not.toMatch(/Still missing/);
      expect(SECTION).not.toMatch(/Set in no deployed project yet/);
      expect(flat(SECTION)).toMatch(/lspl test/);
    });
  });

  describe('tasks/migrateToSessionKeys/README.md', () => {
    const readme = () => flat(fs.readFileSync(README_FILE, 'utf8'));

    it('exists', () => {
      expect(fs.existsSync(README_FILE)).toBe(true);
    });

    it('documents the phases, the flags and the exit codes', () => {
      const text = readme();
      ['copy', 'prune', '--project', '--env', '--database-url', '--users', '--write', '--accept-problems',
        '--allow-production', '--report', '--only-uids-not-in', 'auth:export', 'npm ci && (cd functions && npm ci)']
        .forEach(term => expect([term, text.includes(term)]).toEqual([term, true]));
      [0, 1, 2, 3].forEach(code => expect([code, new RegExp(`\\b${code}\\b`).test(text)]).toEqual([code, true]));
    });

    it('says the report and the export are personal data, to delete after use', () => {
      const text = readme();
      expect(text).toMatch(/personal data/i);
      expect(text).toMatch(/delete/i);
      expect(text).toMatch(/users-1\.json/);
    });

    it('names every problem class and the merge rule', () => {
      const text = readme();
      ['disabled', 'disabledAfterCopy', 'unverified', 'noEmail', 'invalidEmail', 'unknownUid', 'sharedAddress',
        'conflict', 'changedAfterCopy', 'notCopied', 'refresh']
        .forEach(term => expect([term, text.includes(term)]).toEqual([term, true]));
      expect(text).toMatch(/true wins, but only where it overrides nothing/i);
      expect(text).toMatch(/block the account at the central login/);
    });

    it('says copy refuses once the switch is live and prune before it was verified', () => {
      const text = readme();
      expect(text).toMatch(/`copy` once there is any instance session, unless `--only-uids-not-in`/);
      expect(text).toMatch(/`prune` while there is no personal instance session/);
    });

    it('says it runs against one named database with application-default credentials, never a guess', () => {
      const text = readme();
      expect(text).toMatch(/application[- ]default credentials/i);
      expect(text).toMatch(/gcloud auth application-default login/);
    });
  });

  describe('.gitignore', () => {
    it('ignores the exports and reports at the root of the repository (a safety net)', () => {
      const ignored = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8').split('\n');
      ['/users*.json', '/*-report.json', '/check.json']
        .forEach(pattern => expect([pattern, ignored.includes(pattern)]).toEqual([pattern, true]));
    });
  });
});
