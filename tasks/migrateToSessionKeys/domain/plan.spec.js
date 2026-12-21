/** @jest-environment node */
'use strict';

// The pure part of the migration to the e-mail keys of session mode (FA7,
// tasks/migrateToSessionKeys/README.md): which entry of the database is
// re-keyed, kept, removed or dropped, and which is a problem that is
// reported and left untouched. No I/O: planMigration gets the users of the
// Firebase Auth export and the values of the nodes it reads, and answers
// the operations: in copy one create per e-mail-key entry (written only
// where it is still absent, then its mark), in prune one multi-path update
// per user and one per dropped node.

const {
  planMigration, parseUsersExport, withConflictsWhenWriting, instanceSessionsIn, phaseRefusal, fingerprint,
  PHASES, USER_NODES, DROPPED_NODES, READ_NODES, MARKS, ACTIONS, PROBLEM_TYPES,
} = require('./plan');
const {
  UIDS, STATIC_LOGIN, CENTRAL_LOGIN_UID, ADDRESSES, KEYS, PASSWORD_HASH, USERS_EXPORT, PILOT_PROFILE, ADMIN_PROFILE,
  MERGE_PROFILE, SESSION_KEYS, personalSessions, kioskSessions, databaseBefore,
} = require('../testing/fixture');
const { createMemoryStore } = require('../testing/memoryStore');
const { emailKey } = require('../../../functions/settings/domain/emailKey');

const users = () => parseUsersExport(JSON.stringify(USERS_EXPORT));
const nodesOf = data => Object.fromEntries(READ_NODES.map(node => [node, data[node] === undefined ? null : data[node]]));
const plan = (phase, data = databaseBefore(), exportedUsers = users(), copiedBefore = undefined) =>
  planMigration({ phase, users: exportedUsers, data: nodesOf(data), ...(copiedBefore ? { copiedBefore } : {}) });

// The database after applying a plan's operations (as the CLI does)
async function applied(result, data) {
  const store = createMemoryStore(data);
  const guarded = ({ create, refresh }) => {
    if (create) {
      return store.createIfAbsent(create.path, create.value);
    }
    return refresh ? store.updateIfUnchanged(refresh.path, refresh.expected, refresh.value) : true;
  };
  for (const operation of result.operations) {
    if (await guarded(operation)) {
      await store.update(operation.updates);
    }
  }
  return store.data;
}

const decisionOf = (result, path) => {
  const found = result.decisions.filter(decision => decision.path === path);
  expect([path, found.length]).toEqual([path, 1]);
  return found[0];
};
const problemsAt = (result, path) => result.problems.filter(problem => problem.path === path);
const operationOf = (result, uid) => result.operations
  .find(operation => operation.subject === `user:${uid}` && !operation.create);
const operationsOf = (result, uid) => result.operations.filter(operation => operation.subject === `user:${uid}`);
// The e-mail-key entries copy creates for a user: {target: value}
const createsOf = (result, uid) => Object.fromEntries(operationsOf(result, uid)
  .filter(operation => operation.create).map(operation => [operation.create.path, operation.create.value]));
const allUpdates = result => Object.assign({}, ...result.operations.map(operation => ({
  ...(operation.create ? { [operation.create.path]: operation.create.value } : {}),
  ...operation.updates,
})));
const markPath = (node, uid) => `/${MARKS}/${node}/${uid}`;
const markOf = (node, uid, key, value) => fingerprint({ target: `/${node}/${key}`, value });

describe('tasks/migrateToSessionKeys domain', () => {
  describe('the vocabulary', () => {
    it('has the two phases, copy and prune', () => {
      expect([...PHASES]).toEqual(['copy', 'prune']);
    });

    it('re-keys /admins, /logins and /profiles', () => {
      expect([...USER_NODES]).toEqual(['admins', 'logins', 'profiles']);
    });

    it('drops the nodes of the e-mail code, the passkeys and the static login', () => {
      expect([...DROPPED_NODES].sort()).toEqual([
        'signInCodes', 'signInRateLimits', 'staticAuthRateLimits',
        'webauthnChallenges', 'webauthnCredentialOwners', 'webauthnCredentials',
      ]);
    });

    it('reads only the nodes it decides on: the user nodes, card payments, its marks and the dropped ones', () => {
      expect(MARKS).toBe('sessionKeyMigration');
      expect([...READ_NODES].sort()).toEqual([...USER_NODES, 'card-payments', MARKS, ...DROPPED_NODES].sort());
    });

    it('names every action and problem class', () => {
      expect([...ACTIONS].sort()).toEqual([
        'copiedBefore', 'copy', 'drop', 'forget', 'keep', 'pendingOwner', 'refresh', 'remove', 'rewriteOwner', 'skip',
        'unchanged',
      ]);
      expect([...PROBLEM_TYPES].sort()).toEqual([
        'changedAfterCopy', 'conflict', 'disabled', 'disabledAfterCopy', 'invalidEmail', 'noEmail', 'notCopied',
        'sharedAddress', 'unknownUid', 'unverified',
      ]);
    });

    it('refuses an unknown phase', () => {
      expect(() => planMigration({ phase: 'move', users: users(), data: nodesOf({}) })).toThrow(/phase/);
    });
  });

  describe('parseUsersExport (firebase auth:export --format=json)', () => {
    it('answers the users of the export', () => {
      const parsed = users();

      expect(parsed).toHaveLength(USERS_EXPORT.users.length);
      expect(parsed.map(user => user.localId)).toEqual(USERS_EXPORT.users.map(user => user.localId));
    });

    it('accepts an export without users', () => {
      expect(parseUsersExport('{"users": []}')).toEqual([]);
    });

    it('carries whether a user is disabled (absent: not disabled)', () => {
      const parsed = parseUsersExport(JSON.stringify({
        users: [{ localId: 'u1', disabled: true }, { localId: 'u2', disabled: false }, { localId: 'u3' }],
      }));

      expect(parsed.map(user => user.disabled)).toEqual([true, false, false]);
    });

    it.each([
      ['no JSON', 'not json'],
      ['no object', '[]'],
      ['no users array', '{"accounts": []}'],
      ['users that is no array', '{"users": {}}'],
      ['a user without localId', '{"users": [{"email": "a@example.com", "emailVerified": true}]}'],
      ['a user with an empty localId', '{"users": [{"localId": ""}]}'],
      ['a user that is no object', '{"users": ["u1"]}'],
      ['a localId twice', '{"users": [{"localId": "u1"}, {"localId": "u1"}]}'],
      ['a disabled that is no boolean', '{"users": [{"localId": "u1", "disabled": "true"}]}'],
    ])('refuses %s', (_, text) => {
      expect(() => parseUsersExport(text)).toThrow();
    });

    it('names no address and no secret of the export when it refuses', () => {
      const text = JSON.stringify({ users: [{ email: ADDRESSES.pilot, passwordHash: PASSWORD_HASH }] });
      let message = null;
      try {
        parseUsersExport(text);
      } catch (error) {
        message = String(error && error.message);
      }

      expect(message).not.toBeNull();
      expect(message).not.toContain('@');
      expect(message).not.toContain(PASSWORD_HASH);
    });
  });

  describe('copy', () => {
    it('re-keys the entries of a verified user to the e-mail key, additively, one create per entry', () => {
      const result = plan('copy');

      expect(createsOf(result, UIDS.pilot)).toEqual({
        [`/logins/${KEYS.pilot}`]: { hintsDismissable: true },
        [`/profiles/${KEYS.pilot}`]: PILOT_PROFILE,
      });
      expect(createsOf(result, UIDS.admin)).toEqual({
        [`/admins/${KEYS.admin}`]: true,
        [`/logins/${KEYS.admin}`]: { admin: true, links: true, movementDetectionVisible: true },
        [`/profiles/${KEYS.admin}`]: ADMIN_PROFILE,
      });
      expect(decisionOf(result, `/profiles/${UIDS.pilot}`))
        .toEqual(expect.objectContaining({ action: 'copy', target: `/profiles/${KEYS.pilot}` }));
    });

    it('marks each created entry with the fingerprint of the uid entry and its key, after the create', () => {
      const result = plan('copy');
      const create = result.operations.find(operation => operation.entry === `/profiles/${UIDS.pilot}`);

      expect(create).toEqual({
        subject: `user:${UIDS.pilot}`,
        entry: `/profiles/${UIDS.pilot}`,
        create: { path: `/profiles/${KEYS.pilot}`, value: PILOT_PROFILE },
        updates: { [markPath('profiles', UIDS.pilot)]: markOf('profiles', UIDS.pilot, KEYS.pilot, PILOT_PROFILE) },
      });
      expect(markOf('profiles', UIDS.pilot, KEYS.pilot, PILOT_PROFILE)).toMatch(/^sha256:[0-9a-f]{64}$/);
    });

    it('fingerprints values independently of the order of their keys', () => {
      expect(fingerprint({ a: 1, b: { c: 2, d: [1, 2] } })).toBe(fingerprint({ b: { d: [1, 2], c: 2 }, a: 1 }));
      expect(fingerprint({ a: 1 })).not.toBe(fingerprint({ a: 2 }));
    });

    it('keys by the normalized verified address (trimmed, lower case), as the sessions do', () => {
      const result = plan('copy');

      expect(KEYS.admin).toBe(emailKey(ADDRESSES.admin));
      expect(Object.keys(createsOf(result, UIDS.admin))).toEqual(expect.arrayContaining([`/admins/${KEYS.admin}`]));
    });

    it('never removes or changes anything: it creates e-mail-key entries and sets its marks', () => {
      const result = plan('copy');

      result.operations.forEach((operation) => {
        if (operation.create) {
          expect(operation.create.path).toMatch(/^\/(admins|logins|profiles)\/[^/]*@[^/]*$/);
        }
        Object.entries(operation.updates).forEach(([path, value]) => {
          expect([path, value === null]).toEqual([path, false]);
          expect(path).toMatch(new RegExp(`^/${MARKS}/(admins|logins|profiles)/[^/@]+$`));
        });
      });
      expect(Object.keys(allUpdates(result)).some(path => path.startsWith('/card-payments'))).toBe(false);
    });

    it('never lets a true under the uid override a false under the e-mail key: a conflict', () => {
      const result = plan('copy');

      expect(problemsAt(result, `/admins/${UIDS.merge}`)).toEqual([
        expect.objectContaining({ type: 'conflict', uid: UIDS.merge, target: `/admins/${KEYS.merge}` }),
      ]);
      expect(allUpdates(result)).not.toHaveProperty(`/admins/${KEYS.merge}`);
    });

    it('takes an equal entry under the e-mail key as copied (unchanged) and marks it', () => {
      const result = plan('copy');

      expect(decisionOf(result, `/profiles/${UIDS.merge}`)).toEqual(expect.objectContaining({ action: 'unchanged' }));
      expect(createsOf(result, UIDS.merge)).toEqual({});
      expect(operationOf(result, UIDS.merge).updates).toEqual({
        [markPath('profiles', UIDS.merge)]: markOf('profiles', UIDS.merge, KEYS.merge, MERGE_PROFILE),
      });
    });

    it('never merges profiles: a differing entry under the e-mail key is a conflict, left untouched', () => {
      const result = plan('copy');

      expect(problemsAt(result, `/profiles/${UIDS.conflict}`)).toEqual([
        expect.objectContaining({ type: 'conflict', uid: UIDS.conflict }),
      ]);
      expect(decisionOf(result, `/profiles/${UIDS.conflict}`)).toEqual(expect.objectContaining({ action: 'skip' }));
      expect(allUpdates(result)).not.toHaveProperty(`/profiles/${KEYS.conflict}`);
    });

    it('still copies the other entries of a user with a conflict (per entry decisions)', () => {
      expect(createsOf(plan('copy'), UIDS.conflict)).toEqual({ [`/admins/${KEYS.conflict}`]: true });
    });

    it('never merges login records either', () => {
      const data = databaseBefore();
      data.logins[KEYS.pilot] = { links: true };

      const result = plan('copy', data);

      expect(problemsAt(result, `/logins/${UIDS.pilot}`)).toEqual([expect.objectContaining({ type: 'conflict' })]);
      expect(createsOf(result, UIDS.pilot)).toEqual({ [`/profiles/${KEYS.pilot}`]: PILOT_PROFILE });
    });

    it('is a conflict where neither admin entry is true and they differ', () => {
      const data = databaseBefore();
      data.admins[UIDS.pilot] = 'yes';
      data.admins[KEYS.pilot] = false;

      expect(problemsAt(plan('copy', data), `/admins/${UIDS.pilot}`)).toEqual([expect.objectContaining({ type: 'conflict' })]);
    });

    it('leaves an admin true under the e-mail key as it is (true already wins)', () => {
      const data = databaseBefore();
      data.admins[UIDS.pilot] = false;
      data.admins[KEYS.pilot] = true;

      const result = plan('copy', data);

      expect(decisionOf(result, `/admins/${UIDS.pilot}`)).toEqual(expect.objectContaining({ action: 'unchanged' }));
      expect(problemsAt(result, `/admins/${UIDS.pilot}`)).toEqual([]);
    });

    it.each([
      ['that is disabled (blocked in Firebase mode)', 'disabled', `/admins/${UIDS.disabled}`, UIDS.disabled],
      ['that is disabled (its profile)', 'disabled', `/profiles/${UIDS.disabled}`, UIDS.disabled],
      ['unverified', 'unverified', `/profiles/${UIDS.unverified}`, UIDS.unverified],
      ['without an address', 'noEmail', `/logins/${UIDS.noEmail}`, UIDS.noEmail],
      ['with an address that is none', 'invalidEmail', `/profiles/${UIDS.invalid}`, UIDS.invalid],
      ['not in the export (a static login)', 'unknownUid', `/admins/${STATIC_LOGIN}`, STATIC_LOGIN],
      ['not in the export (its login record)', 'unknownUid', `/logins/${STATIC_LOGIN}`, STATIC_LOGIN],
    ])('reports an entry of a user %s and leaves it untouched', (_, type, path, uid) => {
      const result = plan('copy');

      expect(problemsAt(result, path)).toEqual([expect.objectContaining({ type, uid, path })]);
      expect(decisionOf(result, path)).toEqual(expect.objectContaining({ action: 'skip', problem: type }));
      expect(result.operations.find(operation => operation.subject === `user:${uid}`)).toBeUndefined();
    });

    it('reports a disabled user before an unverified one, and never maps it', () => {
      const exportedUsers = parseUsersExport(JSON.stringify({
        users: [{ localId: UIDS.pilot, email: ADDRESSES.pilot, emailVerified: false, disabled: true }],
      }));

      const result = plan('copy', { admins: { [UIDS.pilot]: true } }, exportedUsers);

      expect(result.problems).toEqual([expect.objectContaining({ type: 'disabled', uid: UIDS.pilot })]);
      expect(result.operations).toEqual([]);
    });

    it('never guesses between two users of the same address (also in another case)', () => {
      const result = plan('copy');

      expect(result.problems.filter(problem => problem.type === 'sharedAddress').map(problem => problem.uid).sort())
        .toEqual([UIDS.twinA, UIDS.twinB].sort());
      expect(allUpdates(result)).not.toHaveProperty(`/profiles/${KEYS.twin}`);
    });

    it('does not count an unverified user of the same address as a second owner', () => {
      const exportedUsers = parseUsersExport(JSON.stringify({
        users: [
          { localId: UIDS.pilot, email: ADDRESSES.pilot, emailVerified: true },
          { localId: UIDS.unverified, email: ADDRESSES.pilot, emailVerified: false },
        ],
      }));

      const result = plan('copy', { profiles: { [UIDS.pilot]: PILOT_PROFILE } }, exportedUsers);

      expect(result.problems).toEqual([]);
      expect(createsOf(result, UIDS.pilot)).toEqual({ [`/profiles/${KEYS.pilot}`]: PILOT_PROFILE });
    });

    it('keeps guest and kiosk, also with an address on their user, and the central login uids', () => {
      const exportedUsers = parseUsersExport(JSON.stringify({
        users: [{ localId: 'guest', email: ADDRESSES.guest, emailVerified: true }, { localId: 'kiosk' }],
      }));
      const data = {
        admins: { guest: true, kiosk: false },
        logins: { guest: { links: false }, kiosk: { links: true }, [CENTRAL_LOGIN_UID]: { links: true } },
        profiles: { guest: { firstname: 'Gast' } },
      };

      const result = plan('copy', data, exportedUsers);

      expect(result.operations).toEqual([]);
      expect(result.problems).toEqual([]);
      ['/admins/guest', '/admins/kiosk', '/logins/guest', '/logins/kiosk', `/logins/${CENTRAL_LOGIN_UID}`, '/profiles/guest']
        .forEach(path => expect(decisionOf(result, path)).toEqual(expect.objectContaining({ action: 'keep' })));
    });

    it('keeps entries that are keyed by an e-mail key already', () => {
      const result = plan('copy');

      expect(decisionOf(result, `/profiles/${KEYS.known}`)).toEqual(expect.objectContaining({ action: 'keep' }));
      expect(problemsAt(result, `/profiles/${KEYS.known}`)).toEqual([]);
    });

    it('leaves users without entries alone (no decision, no problem)', () => {
      const result = plan('copy');

      expect(result.decisions.filter(decision => decision.path.includes(UIDS.noData))).toEqual([]);
      expect(result.problems.filter(problem => problem.uid === UIDS.noData)).toEqual([]);
    });

    it('counts the card payments of mapped users that are still pending (owner rewritten only in prune)', () => {
      const result = plan('copy');

      expect(decisionOf(result, '/card-payments/-PayAdmin0000000006/owner'))
        .toEqual(expect.objectContaining({ action: 'pendingOwner' }));
      expect(result.decisions.filter(decision => decision.action === 'pendingOwner')).toHaveLength(1);
    });

    it('counts every decision and problem of the fixture', () => {
      const { counts, operations, problems, decisions } = plan('copy');

      expect(counts).toEqual({
        entries: 26,
        operations: 7,
        problems: 11,
        actions: {
          copy: 6, unchanged: 1, refresh: 0, copiedBefore: 0, keep: 7, skip: 11, remove: 0, forget: 0,
          rewriteOwner: 0, pendingOwner: 1, drop: 0,
        },
        problemTypes: {
          disabled: 2, disabledAfterCopy: 0, unverified: 1, noEmail: 1, invalidEmail: 1, unknownUid: 2,
          sharedAddress: 2, conflict: 2, changedAfterCopy: 0, notCopied: 0,
        },
      });
      expect([operations.length, problems.length, decisions.length]).toEqual([7, 11, 26]);
    });

    it('drops and rewrites nothing in the copy phase', () => {
      const result = plan('copy');

      expect(result.decisions.filter(decision => ['drop', 'remove', 'rewriteOwner'].includes(decision.action))).toEqual([]);
      DROPPED_NODES.forEach(node => expect(allUpdates(result)).not.toHaveProperty(`/${node}`));
    });

    it('is idempotent: a second copy plans no operation', async () => {
      const before = databaseBefore();
      const once = await applied(plan('copy', before), before);

      const again = plan('copy', once);

      expect(again.operations).toEqual([]);
      expect(again.counts.problems).toBe(11);
      expect(again.counts.actions.copy).toBe(0);
    });

    it('leaves every existing entry and every other node as it was', async () => {
      const before = databaseBefore();
      const after = await applied(plan('copy', before), before);

      ['admins', 'logins', 'profiles'].forEach(node => {
        Object.entries(before[node]).forEach(([key, value]) => {
          expect([node, key, after[node][key]]).toEqual([node, key, value]);
        });
      });
      Object.keys(before).filter(node => !USER_NODES.includes(node)).forEach(node => {
        expect([node, after[node]]).toEqual([node, before[node]]);
      });
      expect(Object.keys(after).filter(node => !Object.keys(before).includes(node))).toEqual([MARKS]);
    });

    it('updates the mark of an entry resolved by hand (the key set equal to a changed uid entry)', async () => {
      const before = databaseBefore();
      const copied = await applied(plan('copy', before), before);
      const changed = { ...PILOT_PROFILE, phone: '+41790000009' };
      copied.profiles[UIDS.pilot] = changed;
      copied.profiles[KEYS.pilot] = changed;

      const result = plan('copy', copied);

      expect(decisionOf(result, `/profiles/${UIDS.pilot}`)).toEqual(expect.objectContaining({ action: 'unchanged' }));
      expect(operationOf(result, UIDS.pilot).updates).toEqual({
        [markPath('profiles', UIDS.pilot)]: markOf('profiles', UIDS.pilot, KEYS.pilot, changed),
      });
    });

    describe('again before the switch (refresh)', () => {
      // In Firebase mode a central sign-in rewrites /profiles/<uid>
      // (takeOver), an admin is revoked under the uid
      const SIGNED_IN = { ...PILOT_PROFILE, phone: '+41790000008', centralProfileSyncedAt: '2026-12-20T09:00:00.000Z' };
      let copied;

      beforeEach(async () => {
        const before = databaseBefore();
        copied = await applied(plan('copy', before), before);
        copied.profiles[UIDS.pilot] = SIGNED_IN;
        copied.admins[UIDS.admin] = false;
      });

      it('brings an e-mail-key entry still as copied up to the uid entry changed since, and marks it', () => {
        const result = plan('copy', copied);

        expect(decisionOf(result, `/profiles/${UIDS.pilot}`))
          .toEqual({ path: `/profiles/${UIDS.pilot}`, action: 'refresh', target: `/profiles/${KEYS.pilot}` });
        expect(operationsOf(result, UIDS.pilot)).toEqual([{
          subject: `user:${UIDS.pilot}`,
          entry: `/profiles/${UIDS.pilot}`,
          refresh: { path: `/profiles/${KEYS.pilot}`, expected: PILOT_PROFILE, value: SIGNED_IN },
          updates: { [markPath('profiles', UIDS.pilot)]: markOf('profiles', UIDS.pilot, KEYS.pilot, SIGNED_IN) },
        }]);
        expect(decisionOf(result, `/admins/${UIDS.admin}`)).toEqual(expect.objectContaining({ action: 'refresh' }));
        expect(result.counts.actions.refresh).toBe(2);
        expect(result.counts.problemTypes.conflict).toBe(2);
      });

      it('leaves nothing for prune to report: changedAfterCopy 0, the uid entries removed', async () => {
        const refreshed = await applied(plan('copy', copied), copied);
        expect(refreshed.profiles[KEYS.pilot]).toEqual(SIGNED_IN);
        expect(refreshed.admins[KEYS.admin]).toBe(false);

        const result = plan('prune', refreshed);

        expect(result.counts.problemTypes.changedAfterCopy).toBe(0);
        expect(allUpdates(result)).toEqual(expect.objectContaining({
          [`/profiles/${UIDS.pilot}`]: null, [`/admins/${UIDS.admin}`]: null,
        }));
      });

      it('is idempotent: a copy after the refresh plans no operation', async () => {
        const refreshed = await applied(plan('copy', copied), copied);

        const again = plan('copy', refreshed);

        expect(again.operations).toEqual([]);
        expect(again.counts.actions.refresh).toBe(0);
      });

      it('never refreshes an e-mail-key entry changed since the copy (not what copy wrote): a conflict', () => {
        copied.profiles[KEYS.pilot] = { ...PILOT_PROFILE, firstname: 'Pia Maria' };

        const result = plan('copy', copied);

        expect(problemsAt(result, `/profiles/${UIDS.pilot}`))
          .toEqual([expect.objectContaining({ type: 'conflict', target: `/profiles/${KEYS.pilot}` })]);
        expect(allUpdates(result)).not.toHaveProperty(`/profiles/${KEYS.pilot}`);
      });

      it('never refreshes without a mark (an entry under the key copy did not write): a conflict', () => {
        delete copied[MARKS].profiles[UIDS.pilot];

        const result = plan('copy', copied);

        expect(problemsAt(result, `/profiles/${UIDS.pilot}`)).toEqual([expect.objectContaining({ type: 'conflict' })]);
      });

      it('never refreshes after the switch (copiedBefore given): the entry under the key is session mode\'s', () => {
        const result = plan('copy', copied, users(), []);

        expect(result.counts.actions.refresh).toBe(0);
        expect(problemsAt(result, `/profiles/${UIDS.pilot}`)).toEqual([expect.objectContaining({ type: 'conflict' })]);
        expect(allUpdates(result)).not.toHaveProperty(`/profiles/${KEYS.pilot}`);
      });
    });

    describe('a user disabled after the copy (disabledAfterCopy)', () => {
      const disabledPilot = () => parseUsersExport(JSON.stringify({
        users: USERS_EXPORT.users.map(user => (user.localId === UIDS.pilot ? { ...user, disabled: true } : user)),
      }));
      let copied;

      beforeEach(async () => {
        const before = databaseBefore();
        copied = await applied(plan('copy', before), before);
      });

      it('is reported by a copy run again, naming the e-mail-key entries the copy wrote', () => {
        const result = plan('copy', copied, disabledPilot());

        expect(problemsAt(result, `/profiles/${UIDS.pilot}`)).toEqual([{
          type: 'disabledAfterCopy', uid: UIDS.pilot, path: `/profiles/${UIDS.pilot}`, target: `/profiles/${KEYS.pilot}`,
        }]);
        expect(problemsAt(result, `/logins/${UIDS.pilot}`)).toEqual([expect.objectContaining({
          type: 'disabledAfterCopy', target: `/logins/${KEYS.pilot}`,
        })]);
        expect(result.counts.problemTypes.disabledAfterCopy).toBe(2);
        expect(operationsOf(result, UIDS.pilot)).toEqual([]);
      });

      it('is reported by a copy after the switch, also for a uid of the first export', () => {
        const result = plan('copy', copied, disabledPilot(), USERS_EXPORT.users.map(user => user.localId));

        expect(result.counts.problemTypes.disabledAfterCopy).toBe(2);
        expect(decisionOf(result, `/profiles/${UIDS.pilot}`)).toEqual(expect.objectContaining({
          action: 'skip', problem: 'disabledAfterCopy', target: `/profiles/${KEYS.pilot}`,
        }));
      });

      it('stays a plain disabled problem where no copy wrote anything for the user (no mark)', () => {
        delete copied[MARKS].profiles[UIDS.pilot];
        delete copied[MARKS].logins[UIDS.pilot];

        const result = plan('copy', copied, disabledPilot());

        expect(problemsAt(result, `/profiles/${UIDS.pilot}`)).toEqual([expect.objectContaining({ type: 'disabled' })]);
      });
    });

    describe('after the switch (copiedBefore: the uids of the first export)', () => {
      const LATE_UID = 'uLate4Gh7Jk0Lz3Xc6Vb9Nm2Qw5Er';
      const LATE_KEY = 'late@example%2Ecom';
      const lateUsers = () => parseUsersExport(JSON.stringify({
        users: [...USERS_EXPORT.users, { localId: LATE_UID, email: 'late@example.com', emailVerified: true }],
      }));
      const firstUids = USERS_EXPORT.users.map(user => user.localId);
      let switched;

      beforeEach(async () => {
        const before = databaseBefore();
        switched = await applied(plan('copy', before), before);
        // Session mode since the switch: an admin revoked by removing the
        // key's entry, another by setting it false, a profile cleared
        delete switched.admins[KEYS.admin];
        switched.admins[KEYS.conflict] = false;
        delete switched.profiles[KEYS.pilot];
        // A user created between the first export and the switch
        switched.profiles[LATE_UID] = { firstname: 'Lea' };
        switched.admins[LATE_UID] = true;
      });

      it('copies only the users that were not in the first export', () => {
        const result = plan('copy', switched, lateUsers(), firstUids);

        expect(result.operations.map(operation => operation.create && operation.create.path).sort())
          .toEqual([`/admins/${LATE_KEY}`, `/profiles/${LATE_KEY}`]);
      });

      it('never brings back what session mode removed or changed for a user copied before', () => {
        const result = plan('copy', switched, lateUsers(), firstUids);
        const updates = allUpdates(result);

        [`/admins/${KEYS.admin}`, `/admins/${KEYS.conflict}`, `/profiles/${KEYS.pilot}`]
          .forEach(path => expect(updates).not.toHaveProperty(path));
        [`/admins/${UIDS.admin}`, `/admins/${UIDS.conflict}`, `/profiles/${UIDS.pilot}`, `/admins/${UIDS.merge}`]
          .forEach(path => expect(decisionOf(result, path)).toEqual(expect.objectContaining({ action: 'copiedBefore' })));
        // Only the static login, which is in no export, is reported again
        expect(result.problems.map(problem => problem.uid)).toEqual([STATIC_LOGIN, STATIC_LOGIN]);
      });

      it('without copiedBefore it would bring them back (what the CLI refuses after the switch)', () => {
        const updates = allUpdates(plan('copy', switched, lateUsers()));

        expect(updates).toHaveProperty(`/admins/${KEYS.admin}`, true);
        expect(updates).toHaveProperty(`/profiles/${KEYS.pilot}`, PILOT_PROFILE);
      });

      it('is for the copy phase alone', () => {
        expect(() => plan('prune', switched, lateUsers(), firstUids)).toThrow(/copy/);
      });
    });

    it('carries nothing of the export but the e-mail keys into the plan', () => {
      const text = JSON.stringify(plan('copy'));

      expect(text).not.toContain(PASSWORD_HASH);
      expect(text).not.toContain('c2FsdA==');
    });
  });

  describe('prune', () => {
    let copied;

    beforeEach(async () => {
      const before = databaseBefore();
      copied = await applied(plan('copy', before), before);
    });

    it('removes the uid entries (and their marks) of a user copied before, in one update', () => {
      const result = plan('prune', copied);

      expect(operationOf(result, UIDS.pilot).updates).toEqual({
        [`/logins/${UIDS.pilot}`]: null,
        [markPath('logins', UIDS.pilot)]: null,
        [`/profiles/${UIDS.pilot}`]: null,
        [markPath('profiles', UIDS.pilot)]: null,
        '/card-payments/-PayPilot0000000001/owner': KEYS.pilot,
      });
      expect(operationOf(result, UIDS.admin).updates).toEqual({
        [`/admins/${UIDS.admin}`]: null,
        [markPath('admins', UIDS.admin)]: null,
        [`/logins/${UIDS.admin}`]: null,
        [markPath('logins', UIDS.admin)]: null,
        [`/profiles/${UIDS.admin}`]: null,
        [markPath('profiles', UIDS.admin)]: null,
        '/card-payments/-PayAdmin0000000006/owner': KEYS.admin,
      });
      expect(operationOf(result, UIDS.merge).updates).toEqual({
        [`/profiles/${UIDS.merge}`]: null,
        [markPath('profiles', UIDS.merge)]: null,
      });
    });

    it('rewrites only the owner field of the card payments of mapped users', () => {
      const updates = allUpdates(plan('prune', copied));
      const paymentPaths = Object.keys(updates).filter(path => path.startsWith('/card-payments/'));

      expect(paymentPaths.sort()).toEqual([
        '/card-payments/-PayAdmin0000000006/owner', '/card-payments/-PayPilot0000000001/owner',
      ]);
    });

    it('keeps the owners guest, kiosk and of the central login', () => {
      const result = plan('prune', copied);

      ['-PayKiosk0000000002', '-PayGuest0000000003', '-PayLogin0000000004'].forEach(id => {
        expect(decisionOf(result, `/card-payments/${id}/owner`)).toEqual(expect.objectContaining({ action: 'keep' }));
      });
    });

    it('reports the owner that is in no export and leaves it', () => {
      const result = plan('prune', copied);

      expect(problemsAt(result, '/card-payments/-PayGone00000000005/owner'))
        .toEqual([expect.objectContaining({ type: 'unknownUid', uid: UIDS.gone })]);
    });

    it('drops the nodes of Firebase Authentication alone, one update each', () => {
      const result = plan('prune', copied);

      DROPPED_NODES.forEach(node => {
        expect(result.operations).toContainEqual({ subject: `node:${node}`, updates: { [`/${node}`]: null } });
        expect(decisionOf(result, `/${node}`)).toEqual(expect.objectContaining({ action: 'drop' }));
      });
    });

    it('removes a uid entry still as copied, whatever session mode did with the key\'s entry since', () => {
      // A central sign-in took the profile over, an admin was revoked by
      // false, another by removing the key's entry, a login record cleared
      copied.profiles[KEYS.pilot] = { ...PILOT_PROFILE, phone: '+41790000009', centralProfileSyncedAt: '2026-12-21' };
      copied.admins[KEYS.conflict] = false;
      delete copied.admins[KEYS.admin];
      delete copied.logins[KEYS.admin];

      const result = plan('prune', copied);

      const paths = [`/profiles/${UIDS.pilot}`, `/admins/${UIDS.conflict}`, `/admins/${UIDS.admin}`,
        `/logins/${UIDS.admin}`];
      expect(result.problems.filter(problem => paths.includes(problem.path))).toEqual([]);
      expect(allUpdates(result)).toEqual(expect.objectContaining({
        [`/profiles/${UIDS.pilot}`]: null, [`/admins/${UIDS.conflict}`]: null, [`/admins/${UIDS.admin}`]: null,
        [`/logins/${UIDS.admin}`]: null,
      }));
      [`/profiles/${KEYS.pilot}`, `/admins/${KEYS.conflict}`, `/admins/${KEYS.admin}`]
        .forEach(path => expect(allUpdates(result)).not.toHaveProperty(path));
    });

    it('leaves a uid entry changed after the copy (in Firebase mode, before the switch) and reports it', () => {
      copied.profiles[UIDS.pilot] = { ...PILOT_PROFILE, phone: '+41790000008' };
      copied.admins[UIDS.admin] = false;

      const result = plan('prune', copied);

      expect(problemsAt(result, `/profiles/${UIDS.pilot}`))
        .toEqual([expect.objectContaining({ type: 'changedAfterCopy', uid: UIDS.pilot })]);
      expect(problemsAt(result, `/admins/${UIDS.admin}`))
        .toEqual([expect.objectContaining({ type: 'changedAfterCopy', uid: UIDS.admin })]);
      expect(operationOf(result, UIDS.pilot).updates).toEqual({
        [`/logins/${UIDS.pilot}`]: null,
        [markPath('logins', UIDS.pilot)]: null,
        '/card-payments/-PayPilot0000000001/owner': KEYS.pilot,
      });
      expect(allUpdates(result)).not.toHaveProperty(`/admins/${UIDS.admin}`);
    });

    it('reports a user mapped at copy and disabled in the prune export, naming the key entries to remove', () => {
      const exportedUsers = parseUsersExport(JSON.stringify({
        users: USERS_EXPORT.users.map(user => (user.localId === UIDS.admin ? { ...user, disabled: true } : user)),
      }));

      const result = plan('prune', copied, exportedUsers);

      expect(result.problems.filter(problem => problem.uid === UIDS.admin)).toEqual([
        {
          type: 'disabledAfterCopy', uid: UIDS.admin, path: `/admins/${UIDS.admin}`, target: `/admins/${KEYS.admin}`,
        },
        {
          type: 'disabledAfterCopy', uid: UIDS.admin, path: `/logins/${UIDS.admin}`, target: `/logins/${KEYS.admin}`,
        },
        {
          type: 'disabledAfterCopy', uid: UIDS.admin, path: `/profiles/${UIDS.admin}`,
          target: `/profiles/${KEYS.admin}`,
        },
        // Its pending card payment keeps its owner (no mark there)
        { type: 'disabled', uid: UIDS.admin, path: '/card-payments/-PayAdmin0000000006/owner' },
      ]);
      expect(operationOf(result, UIDS.admin)).toBeUndefined();
      [`/admins/${KEYS.admin}`, `/admins/${UIDS.admin}`, markPath('admins', UIDS.admin)]
        .forEach(path => expect(allUpdates(result)).not.toHaveProperty(path));
    });

    it('leaves a uid entry whose mark names another key (the address changed since the copy)', () => {
      const exportedUsers = parseUsersExport(JSON.stringify({
        users: USERS_EXPORT.users.map(user => (user.localId === UIDS.pilot
          ? { ...user, email: 'pia@example.com' } : user)),
      }));
      copied.profiles['pia@example%2Ecom'] = PILOT_PROFILE;

      const result = plan('prune', copied, exportedUsers);

      expect(problemsAt(result, `/profiles/${UIDS.pilot}`)).toEqual([expect.objectContaining({ type: 'changedAfterCopy' })]);
    });

    it('without a mark, removes a uid entry only where the key\'s entry is equal; else a conflict', () => {
      const result = plan('prune', copied);

      expect(problemsAt(result, `/profiles/${UIDS.conflict}`)).toEqual([expect.objectContaining({ type: 'conflict' })]);
      expect(problemsAt(result, `/admins/${UIDS.merge}`)).toEqual([expect.objectContaining({ type: 'conflict' })]);
      [`/profiles/${UIDS.conflict}`, `/admins/${UIDS.merge}`]
        .forEach(path => expect(allUpdates(result)).not.toHaveProperty(path));
    });

    it('removes nothing of a user that was not copied (notCopied)', () => {
      const result = plan('prune', databaseBefore());

      expect(problemsAt(result, `/profiles/${UIDS.pilot}`)).toEqual([expect.objectContaining({ type: 'notCopied' })]);
      expect(problemsAt(result, `/admins/${UIDS.admin}`)).toEqual([expect.objectContaining({ type: 'notCopied' })]);
      const updates = allUpdates(result);
      [`/admins/${UIDS.admin}`, `/logins/${UIDS.admin}`, `/profiles/${UIDS.admin}`, `/logins/${UIDS.pilot}`,
        `/profiles/${UIDS.pilot}`, `/admins/${UIDS.conflict}`].forEach(path => expect(updates).not.toHaveProperty(path));
      // The merge user's profile under its key was there, equal, before any copy
      expect(updates).toEqual(expect.objectContaining({ [`/profiles/${UIDS.merge}`]: null }));
    });

    it('forgets the marks whose uid entry is gone (removed by hand)', () => {
      delete copied.logins[UIDS.pilot];

      const result = plan('prune', copied);

      expect(decisionOf(result, markPath('logins', UIDS.pilot))).toEqual(expect.objectContaining({ action: 'forget' }));
      expect(operationOf(result, UIDS.pilot).updates).toHaveProperty(markPath('logins', UIDS.pilot), null);
    });

    it('reports again what copy could not map, and leaves it', () => {
      const result = plan('prune', copied);

      expect(result.counts.problemTypes).toEqual({
        disabled: 2, disabledAfterCopy: 0, unverified: 1, noEmail: 1, invalidEmail: 1, unknownUid: 3,
        sharedAddress: 2, conflict: 2, changedAfterCopy: 0, notCopied: 0,
      });
      expect(result.counts.problems).toBe(12);
      [`/profiles/${UIDS.unverified}`, `/logins/${UIDS.noEmail}`, `/admins/${STATIC_LOGIN}`, `/logins/${STATIC_LOGIN}`,
        `/profiles/${UIDS.twinA}`, `/profiles/${UIDS.twinB}`, `/profiles/${UIDS.invalid}`, `/admins/${UIDS.disabled}`,
        `/profiles/${UIDS.disabled}`]
        .forEach(path => expect(allUpdates(result)).not.toHaveProperty(path));
    });

    it('keeps guest, kiosk and the e-mail-key entries', () => {
      const updates = allUpdates(plan('prune', copied));

      ['/admins/kiosk', '/logins/guest', '/logins/kiosk', `/profiles/${KEYS.known}`, `/admins/${KEYS.admin}`,
        `/profiles/${KEYS.pilot}`].forEach(path => expect(updates).not.toHaveProperty(path));
    });

    it('counts the operations: one per user with changes and one per dropped node', () => {
      const { counts } = plan('prune', copied);

      expect(counts.operations).toBe(4 + DROPPED_NODES.length);
      expect(counts.actions).toEqual(expect.objectContaining({
        remove: 7, rewriteOwner: 2, drop: DROPPED_NODES.length, copy: 0, forget: 0,
      }));
    });

    it('is idempotent: a second prune plans no operation', async () => {
      const pruned = await applied(plan('prune', copied), copied);

      const again = plan('prune', pruned);

      expect(again.operations).toEqual([]);
      expect(again.counts.actions.remove + again.counts.actions.rewriteOwner + again.counts.actions.drop).toBe(0);
    });

    it('leaves the data of session mode where it is after prune', async () => {
      const pruned = await applied(plan('prune', copied), copied);

      expect(pruned.admins).toEqual({
        [KEYS.admin]: true, [UIDS.merge]: true, [KEYS.merge]: false, [KEYS.conflict]: true, [STATIC_LOGIN]: true,
        kiosk: false, [UIDS.disabled]: true,
      });
      expect(Object.keys(pruned.logins).sort())
        .toEqual([KEYS.pilot, KEYS.admin, UIDS.noEmail, STATIC_LOGIN, 'guest', 'kiosk'].sort());
      expect(Object.keys(pruned.profiles).sort()).toEqual([
        KEYS.pilot, KEYS.admin, KEYS.merge, UIDS.conflict, KEYS.conflict, UIDS.unverified, UIDS.invalid,
        UIDS.twinA, UIDS.twinB, KEYS.known, UIDS.disabled,
      ].sort());
      expect(pruned).not.toHaveProperty(MARKS);
      expect(pruned).not.toHaveProperty(`profiles.${KEYS.disabled}`);
      expect(pruned['card-payments']['-PayPilot0000000001'])
        .toEqual({ ...copied['card-payments']['-PayPilot0000000001'], owner: KEYS.pilot });
      DROPPED_NODES.forEach(node => expect(pruned).not.toHaveProperty(node));
      ['pprRateLimits', 'movementCounterpartRateLimits', 'centralSignInTokens', 'departures', 'status', 'settings']
        .forEach(node => expect([node, pruned[node]]).toEqual([node, copied[node]]));
    });
  });

  describe('withConflictsWhenWriting (an entry written by someone else while copying)', () => {
    it('turns the creates that found their entry written into conflicts', () => {
      const result = plan('copy');

      const after = withConflictsWhenWriting(result, [`/profiles/${UIDS.pilot}`]);

      expect(decisionOf(after, `/profiles/${UIDS.pilot}`)).toEqual(expect.objectContaining({
        action: 'skip', problem: 'conflict', whenWriting: true, target: `/profiles/${KEYS.pilot}`,
      }));
      expect(problemsAt(after, `/profiles/${UIDS.pilot}`)).toEqual([{
        type: 'conflict', uid: UIDS.pilot, path: `/profiles/${UIDS.pilot}`, target: `/profiles/${KEYS.pilot}`,
        whenWriting: true,
      }]);
      expect(after.counts.problems).toBe(result.counts.problems + 1);
      expect(after.counts.actions.copy).toBe(result.counts.actions.copy - 1);
    });

    it('turns the refreshes that found their entry changed into conflicts', async () => {
      const before = databaseBefore();
      const copied = await applied(plan('copy', before), before);
      copied.profiles[UIDS.pilot] = { ...PILOT_PROFILE, phone: '+41790000008' };
      const result = plan('copy', copied);

      const after = withConflictsWhenWriting(result, [`/profiles/${UIDS.pilot}`]);

      expect(decisionOf(after, `/profiles/${UIDS.pilot}`)).toEqual(expect.objectContaining({
        action: 'skip', problem: 'conflict', whenWriting: true, target: `/profiles/${KEYS.pilot}`,
      }));
      expect(problemsAt(after, `/profiles/${UIDS.pilot}`)).toEqual([expect.objectContaining({
        type: 'conflict', target: `/profiles/${KEYS.pilot}`, whenWriting: true,
      })]);
      expect(after.counts.actions.refresh).toBe(result.counts.actions.refresh - 1);
    });

    it('answers the plan as it is when nothing raced', () => {
      const result = plan('copy');

      expect(withConflictsWhenWriting(result, [])).toBe(result);
    });
  });

  describe('whether the database fits the phase (its instance sessions)', () => {
    it('counts the personal and the shared instance sessions, only under session keys', () => {
      expect(instanceSessionsIn({ ...personalSessions(), ...kioskSessions(), notAKey: { kind: 'personal' } }))
        .toEqual({ personal: 1, shared: 1 });
      expect(instanceSessionsIn(null)).toEqual({ personal: 0, shared: 0 });
      expect(SESSION_KEYS.personal).toMatch(/^[0-9a-f]{64}$/);
    });

    it.each([
      ['copy before the switch', 'copy', null, false, null],
      ['copy once the switch is live', 'copy', 'kiosk', false, 'switched'],
      ['copy after the switch, of new users', 'copy', 'personal', true, null],
      ['copy of new users before the switch', 'copy', null, true, 'notSwitched'],
      ['prune before the switch', 'prune', null, false, 'notVerified'],
      ['prune with only a kiosk session', 'prune', 'kiosk', false, 'notVerified'],
      ['prune after a central sign-in in session mode', 'prune', 'personal', false, null],
    ])('%s: %s', (_, phase, sessions, afterSwitch, expected) => {
      const value = { personal: personalSessions(), kiosk: kioskSessions() }[sessions] || null;

      expect(phaseRefusal({ phase, sessions: value, afterSwitch })).toBe(expected);
    });
  });
});
