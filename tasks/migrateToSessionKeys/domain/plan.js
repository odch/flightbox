'use strict';

// The pure part of the migration of an instance's data from Firebase uids
// to the e-mail keys of session mode (firebaseAuth: false). See ../README.md
// for the decisions per path and the problem classes.
//
// No I/O, no clock, no packages (Node's crypto for the fingerprints): it
// gets the users of the Firebase Auth export (parseUsersExport) and the
// values of the nodes it reads (READ_NODES) and answers the operations
// that carry the phase out: multi-path updates (in prune one per user, all
// that user's changes at once, and one per dropped node) and, in copy, one
// create per e-mail-key entry, which is written only where that entry is
// still absent, or one refresh of an entry that is still what copy wrote
// (before the switch alone), which is written only where it is unchanged. Requires only the e-mail key, the address normalization
// and the session key and kinds of the functions, so the keys are exactly
// those the sessions use (functions/api/sessionIdentity.js).

const crypto = require('crypto');
const { emailKey } = require('../../../functions/settings/domain/emailKey');
const { normalizeEmail } = require('../../../functions/auth/signInEmail');
const { isSessionKey } = require('../../../functions/sessions/domain/sessionToken');
const { SESSION_KINDS } = require('../../../functions/sessions/domain/session');

const PHASES = Object.freeze(['copy', 'prune']);

// Keyed by the uid of the user: re-keyed to the e-mail key
const USER_NODES = Object.freeze(['admins', 'logins', 'profiles']);

// The owner field of each card payment is a uid: rewritten in prune
const CARD_PAYMENTS = 'card-payments';
// Card payment statuses that are final (any other counts as pending, as in
// functions/movements/domain/cardPayment.js)
const FINAL_PAYMENT_STATUSES = Object.freeze(['success', 'failure', 'cancelled']);

// The fingerprint of each uid entry copy copied (or found copied), with
// the e-mail key it went to: /sessionKeyMigration/<node>/<uid>. prune
// removes a uid entry that is still what copy saw (same value, same key),
// whatever the e-mail-key entry holds by then (it is the one session mode
// reads and changes), and removes its mark with it.
const MARKS = 'sessionKeyMigration';

// Data of Firebase Authentication alone (passkeys, e-mail codes, the
// static login's rate limit): nothing reads them in session mode
const DROPPED_NODES = Object.freeze([
  'webauthnCredentials',
  'webauthnCredentialOwners',
  'webauthnChallenges',
  'signInCodes',
  'signInRateLimits',
  'staticAuthRateLimits',
]);

const READ_NODES = Object.freeze([...USER_NODES, CARD_PAYMENTS, MARKS, ...DROPPED_NODES]);

// The instance sessions (functions/sessions): read only to tell whether
// the switch to session mode is live (phaseRefusal); only the functions of
// session mode write them
const SESSIONS = 'sessions';

const ACTIONS = Object.freeze([
  'copy', 'unchanged', 'refresh', 'copiedBefore', 'keep', 'skip', 'remove', 'forget', 'rewriteOwner', 'pendingOwner',
  'drop',
]);

const PROBLEM_TYPES = Object.freeze([
  'disabled', 'disabledAfterCopy', 'unverified', 'noEmail', 'invalidEmail', 'unknownUid', 'sharedAddress', 'conflict',
  'changedAfterCopy', 'notCopied',
]);

// The uids of the shared sessions, the same in both modes
const SHARED_UIDS = Object.freeze(['guest', 'kiosk']);
const CENTRAL_LOGIN_PREFIX = 'login:';

const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

class UsersExportError extends Error {}

/**
 * The users of a Firebase Auth export
 * (`firebase auth:export users.json --format=json`): `{users: [...]}`.
 * Answers for each user only what the migration needs (localId, email,
 * emailVerified, disabled); nothing else of the export (password hashes,
 * salts, providers) leaves this function. Throws for anything that is not
 * such an export; the message names no value of the export.
 */
function parseUsersExport(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    throw new UsersExportError('The users export is no JSON');
  }
  if (!isPlainObject(parsed)) {
    throw new UsersExportError('The users export is no JSON object');
  }
  if (!Array.isArray(parsed.users)) {
    throw new UsersExportError('The users export has no "users" array (firebase auth:export --format=json)');
  }
  const seen = new Set();
  return parsed.users.map((user, index) => {
    if (!isPlainObject(user)) {
      throw new UsersExportError(`User ${index} of the export is no object`);
    }
    if (typeof user.localId !== 'string' || user.localId === '') {
      throw new UsersExportError(`User ${index} of the export has no localId`);
    }
    if (seen.has(user.localId)) {
      throw new UsersExportError(`User ${index} of the export repeats the localId of an earlier user`);
    }
    if (user.disabled !== undefined && typeof user.disabled !== 'boolean') {
      throw new UsersExportError(`User ${index} of the export has a "disabled" that is no boolean`);
    }
    seen.add(user.localId);
    return {
      localId: user.localId, email: user.email, emailVerified: user.emailVerified, disabled: user.disabled === true,
    };
  });
}

// Keys that stay as they are in session mode: the shared sessions, the
// callers of the central login and keys that are e-mail keys already
// (set by hand or by an earlier copy). No Firebase uid contains '@'.
const isKept = key =>
  SHARED_UIDS.includes(key) || key.startsWith(CENTRAL_LOGIN_PREFIX) || key.includes('@');

const addressOf = user => (typeof user.email === 'string' && user.email.trim() !== '' ? user.email : null);

/**
 * How each key (an entry's key or a card payment's owner) is identified:
 * {kind: 'keep'}, {kind: 'problem', type} or {kind: 'mapped', key}.
 * A disabled user (blocked in Firebase mode) is never mapped: session mode
 * has no such flag, so their address would sign in again. Its problem
 * carries the e-mail key of its address where that is valid (`key`), so
 * that entries an earlier copy wrote there can be named.
 */
function identities(users) {
  const byUid = new Map(users.map(user => [user.localId, user]));
  const verifiedOwners = new Map();
  users.forEach((user) => {
    if (isKept(user.localId) || user.emailVerified !== true) {
      return;
    }
    const address = normalizeEmail(addressOf(user));
    if (address !== null) {
      verifiedOwners.set(address, (verifiedOwners.get(address) || 0) + 1);
    }
  });

  return (key) => {
    if (isKept(key)) {
      return { kind: 'keep' };
    }
    if (!byUid.has(key)) {
      return { kind: 'problem', type: 'unknownUid' };
    }
    const user = byUid.get(key);
    const email = addressOf(user);
    if (user.disabled !== false) {
      const disabledAddress = email === null ? null : normalizeEmail(email);
      return { kind: 'problem', type: 'disabled', ...(disabledAddress === null ? {} : { key: emailKey(disabledAddress) }) };
    }
    if (email === null) {
      return { kind: 'problem', type: 'noEmail' };
    }
    const address = normalizeEmail(email);
    if (address === null) {
      return { kind: 'problem', type: 'invalidEmail' };
    }
    if (user.emailVerified !== true) {
      return { kind: 'problem', type: 'unverified' };
    }
    if (verifiedOwners.get(address) > 1) {
      return { kind: 'problem', type: 'sharedAddress' };
    }
    return { kind: 'mapped', key: emailKey(address) };
  };
}

// Deep equality of database values; the order of keys does not matter
function sameValue(a, b) {
  if (a === b) {
    return true;
  }
  if (!isPlainObject(a) || !isPlainObject(b)) {
    if (Array.isArray(a) && Array.isArray(b)) {
      return a.length === b.length && a.every((value, index) => sameValue(value, b[index]));
    }
    return false;
  }
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key => hasOwn(b, key) && sameValue(a[key], b[key]));
}

// The JSON of a value with the keys of every object sorted
function canonicalJson(value) {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(',')}]`;
  }
  if (isPlainObject(value)) {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** The fingerprint of a database value, as copy marks it: 'sha256:<hex>'. */
const fingerprint = value => `sha256:${crypto.createHash('sha256').update(canonicalJson(value)).digest('hex')}`;

const present = value => value !== null && value !== undefined;
const entriesOf = node => (isPlainObject(node) ? Object.entries(node) : []);
const markPathOf = (node, uid) => `/${MARKS}/${node}/${uid}`;
const markOf = (marks, node, uid) => (isPlainObject(marks) && isPlainObject(marks[node]) ? marks[node][uid] : undefined);

// Collects decisions, problems and the operations, in order: multi-path
// updates grouped per subject, creates and refreshes (one each)
function createPlan() {
  const decisions = [];
  const problems = [];
  const operations = [];
  const updatesBySubject = new Map();
  const change = (subject, path, value) => {
    if (!updatesBySubject.has(subject)) {
      const operation = { subject, updates: {} };
      updatesBySubject.set(subject, operation);
      operations.push(operation);
    }
    updatesBySubject.get(subject).updates[path] = value;
  };
  return {
    decide(path, action, extra = {}) {
      decisions.push({ path, action, ...extra });
    },
    problem(type, uid, path, target) {
      problems.push({ type, uid, path, ...(target === undefined ? {} : { target }) });
      decisions.push({ path, action: 'skip', problem: type, ...(target === undefined ? {} : { target }) });
    },
    changeOfUser(uid, path, value) {
      change(`user:${uid}`, path, value);
    },
    changeOfNode(node, path, value) {
      change(`node:${node}`, path, value);
    },
    // Sets `target` to `value` only where it is still absent when written;
    // then (only then) the updates `then`
    create(uid, entry, target, value, then) {
      operations.push({ subject: `user:${uid}`, entry, create: { path: target, value }, updates: then });
    },
    // Sets `target` to `value` only where it still holds `expected` when
    // written; then (only then) the updates `then`
    refresh(uid, entry, target, expected, value, then) {
      operations.push({ subject: `user:${uid}`, entry, refresh: { path: target, expected, value }, updates: then });
    },
    result() {
      return { operations, decisions, problems, counts: countsOf(operations, decisions, problems) };
    },
  };
}

function countsOf(operations, decisions, problems) {
  const tally = (names, values) => {
    const counts = Object.fromEntries(names.map(name => [name, 0]));
    values.forEach((value) => {
      counts[value] += 1;
    });
    return counts;
  };
  return {
    entries: decisions.length,
    operations: operations.length,
    problems: problems.length,
    actions: tally(ACTIONS, decisions.map(decision => decision.action)),
    problemTypes: tally(PROBLEM_TYPES, problems.map(problem => problem.type)),
  };
}

// copy: creates the e-mail-key entry next to the uid entry where the key
// has none, never removes or changes a uid entry, never overwrites an
// entry under the key that copy did not write as it is. An equal entry
// there, or an admin true there (true wins), counts as copied. Before the
// switch (refreshable), an entry under the key that is still what copy
// marked (its fingerprint is the uid's mark) is brought up to date with
// the uid entry changed since in Firebase mode (a central sign-in rewrites
// the profile, an admin is revoked): nothing reads it yet. Anything else
// differing is a conflict: a true under the uid never overrides a false
// under the key, logins and profiles never merge. Marks the fingerprint of
// every uid entry it counts as copied.
function copyEntry(plan, { node, uid, value, existing, mark, path, target }, refreshable) {
  const markPath = markPathOf(node, uid);
  const print = fingerprint({ target, value });
  if (!present(existing)) {
    plan.decide(path, 'copy', { target });
    plan.create(uid, path, target, value, { [markPath]: print });
  } else if (sameValue(existing, value)) {
    plan.decide(path, 'unchanged', { target });
    if (mark !== print) {
      plan.changeOfUser(uid, markPath, print);
    }
  } else if (refreshable && present(mark) && mark === fingerprint({ target, value: existing })) {
    plan.decide(path, 'refresh', { target });
    plan.refresh(uid, path, target, existing, value, { [markPath]: print });
  } else if (node === 'admins' && existing === true) {
    plan.decide(path, 'unchanged', { target });
    if (mark !== print) {
      plan.changeOfUser(uid, markPath, print);
    }
  } else {
    plan.problem('conflict', uid, path, target);
  }
}

// prune: removes the uid entry (and its mark) when it is still what copy
// marked, whatever the e-mail-key entry holds now or whether it is still
// there: session mode reads and changes (or removes) that one since the
// switch. Without a mark (resolved by hand): once the key's entry is equal.
function pruneEntry(plan, { node, uid, value, existing, mark, path, target }) {
  if (present(mark)) {
    if (mark === fingerprint({ target, value })) {
      plan.decide(path, 'remove', { target });
      plan.changeOfUser(uid, path, null);
      plan.changeOfUser(uid, markPathOf(node, uid), null);
    } else {
      plan.problem('changedAfterCopy', uid, path, target);
    }
  } else if (!present(existing)) {
    plan.problem('notCopied', uid, path, target);
  } else if (sameValue(existing, value)) {
    plan.decide(path, 'remove', { target });
    plan.changeOfUser(uid, path, null);
  } else {
    plan.problem('conflict', uid, path, target);
  }
}

// A user disabled after an earlier copy wrote their e-mail-key entries
// (marked): those entries would give the address its rights back in
// session mode. A problem of its own, naming the key's entry (target).
const disabledAfterCopy = (identity, mark) => identity.kind === 'problem' && identity.type === 'disabled'
  && present(mark);

function planUserNodes(plan, { phase, data, identify, copiedBefore }) {
  USER_NODES.forEach((node) => {
    const entries = isPlainObject(data[node]) ? data[node] : {};
    Object.entries(entries).forEach(([uid, value]) => {
      const path = `/${node}/${uid}`;
      const identity = identify(uid);
      const mark = markOf(data[MARKS], node, uid);
      if (identity.kind === 'keep') {
        plan.decide(path, 'keep');
        return;
      }
      if (disabledAfterCopy(identity, mark)) {
        plan.problem('disabledAfterCopy', uid, path, identity.key === undefined ? undefined : `/${node}/${identity.key}`);
        return;
      }
      if (phase === 'copy' && copiedBefore !== null && copiedBefore.has(uid)) {
        plan.decide(path, 'copiedBefore');
        return;
      }
      if (identity.kind === 'problem') {
        plan.problem(identity.type, uid, path);
        return;
      }
      const entry = {
        node,
        uid,
        value,
        existing: entries[identity.key],
        mark,
        path,
        target: `/${node}/${identity.key}`,
      };
      if (phase === 'copy') {
        copyEntry(plan, entry, copiedBefore === null);
      } else {
        pruneEntry(plan, entry);
      }
    });
  });
}

// prune: the marks whose uid entry is gone (removed by hand) are removed
function planOrphanMarks(plan, data) {
  USER_NODES.forEach((node) => {
    const entries = isPlainObject(data[node]) ? data[node] : {};
    const marks = isPlainObject(data[MARKS]) ? data[MARKS][node] : null;
    entriesOf(marks).forEach(([uid]) => {
      if (!present(entries[uid])) {
        const markPath = markPathOf(node, uid);
        plan.decide(markPath, 'forget');
        plan.changeOfUser(uid, markPath, null);
      }
    });
  });
}

const paymentsWithOwner = data => entriesOf(data[CARD_PAYMENTS])
  .filter(([, payment]) => isPlainObject(payment) && typeof payment.owner === 'string' && payment.owner !== '');

// copy: the card payments of mapped users that are still pending; their
// owner is rewritten only in prune, so between the switch and prune only
// an admin can read or cancel them (counted, nothing written)
function planPendingOwners(plan, data, identify) {
  paymentsWithOwner(data).forEach(([id, payment]) => {
    if (!FINAL_PAYMENT_STATUSES.includes(payment.status) && identify(payment.owner).kind === 'mapped') {
      plan.decide(`/${CARD_PAYMENTS}/${id}/owner`, 'pendingOwner');
    }
  });
}

// prune: the owner of a card payment (the uid that started it) becomes the
// e-mail key; only the owner field is written
function planCardPayments(plan, data, identify) {
  paymentsWithOwner(data).forEach(([id, payment]) => {
    const { owner } = payment;
    const path = `/${CARD_PAYMENTS}/${id}/owner`;
    const identity = identify(owner);
    if (identity.kind === 'keep') {
      plan.decide(path, 'keep');
    } else if (identity.kind === 'problem') {
      plan.problem(identity.type, owner, path);
    } else {
      plan.decide(path, 'rewriteOwner', { target: identity.key });
      plan.changeOfUser(owner, path, identity.key);
    }
  });
}

function planDroppedNodes(plan, data) {
  DROPPED_NODES.forEach((node) => {
    if (present(data[node])) {
      plan.decide(`/${node}`, 'drop');
      plan.changeOfNode(node, `/${node}`, null);
    }
  });
}

/**
 * The plan of a phase: {operations, decisions, problems, counts}.
 * `users` from parseUsersExport, `data` the value of each of READ_NODES
 * (null where absent). `copiedBefore` (copy only): null (the default)
 * before the switch; after the switch the uids of the export the copy
 * before it ran with: their entries are not copied again (the e-mail-key
 * entries are session mode's now), and no entry is refreshed. Problem
 * entries are reported and left untouched.
 */
function planMigration({ phase, users, data, copiedBefore = null }) {
  if (!PHASES.includes(phase)) {
    throw new Error(`Unknown phase ${JSON.stringify(phase)}: must be one of ${PHASES.join(', ')}`);
  }
  if (!Array.isArray(users)) {
    throw new Error('planMigration needs the users of the export');
  }
  if (!isPlainObject(data)) {
    throw new Error('planMigration needs the values of the nodes it reads');
  }
  if (copiedBefore !== null && (phase !== 'copy' || !Array.isArray(copiedBefore))) {
    throw new Error('copiedBefore is for the copy phase alone, a list of uids');
  }
  const identify = identities(users);
  const plan = createPlan();
  planUserNodes(plan, { phase, data, identify, copiedBefore: copiedBefore === null ? null : new Set(copiedBefore) });
  if (phase === 'copy') {
    planPendingOwners(plan, data, identify);
  } else {
    planOrphanMarks(plan, data);
    planCardPayments(plan, data, identify);
    planDroppedNodes(plan, data);
  }
  return plan.result();
}

const guardedWriteOf = operation => operation.create || operation.refresh;

/**
 * The plan after its creates and refreshes were carried out: the entries
 * whose target was written by someone else between the read and the write
 * (`raced`, their source paths) become conflicts, as if copy had seen
 * that entry.
 */
function withConflictsWhenWriting(result, raced) {
  const racedPaths = new Set(raced);
  if (racedPaths.size === 0) {
    return result;
  }
  const decisions = result.decisions.map(decision => (racedPaths.has(decision.path)
    && ['copy', 'refresh'].includes(decision.action)
    ? { ...decision, action: 'skip', problem: 'conflict', whenWriting: true }
    : decision));
  const added = result.operations
    .filter(operation => guardedWriteOf(operation) && racedPaths.has(operation.entry))
    .map(operation => ({
      type: 'conflict', uid: operation.subject.slice('user:'.length), path: operation.entry,
      target: guardedWriteOf(operation).path, whenWriting: true,
    }));
  const problems = [...result.problems, ...added];
  return { ...result, decisions, problems, counts: countsOf(result.operations, decisions, problems) };
}

/**
 * The instance sessions in the value of /sessions: {personal, shared}.
 * Only records under a session key with a kind of functions/sessions.
 */
function instanceSessionsIn(sessions) {
  const counts = { personal: 0, shared: 0 };
  entriesOf(sessions).forEach(([key, record]) => {
    if (!isSessionKey(key) || !isPlainObject(record)) {
      return;
    }
    if (record.kind === SESSION_KINDS.PERSONAL) {
      counts.personal += 1;
    } else if (record.kind === SESSION_KINDS.GUEST || record.kind === SESSION_KINDS.KIOSK) {
      counts.shared += 1;
    }
  });
  return counts;
}

/**
 * Whether the database fits the phase, from its instance sessions (only
 * session mode writes them): null, or the reason it does not.
 *  - copy before the switch: no instance session yet;
 *  - copy after the switch (afterSwitch, with the export of the first
 *    copy): there are instance sessions;
 *  - prune: the switch is live and was verified, so at least one personal
 *    session (a central sign-in in session mode).
 */
function phaseRefusal({ phase, sessions, afterSwitch = false }) {
  const { personal, shared } = instanceSessionsIn(sessions);
  if (phase === 'copy' && !afterSwitch && personal + shared > 0) {
    return 'switched';
  }
  if (phase === 'copy' && afterSwitch && personal + shared === 0) {
    return 'notSwitched';
  }
  if (phase === 'prune' && personal === 0) {
    return 'notVerified';
  }
  return null;
}

module.exports = {
  planMigration,
  parseUsersExport,
  withConflictsWhenWriting,
  instanceSessionsIn,
  phaseRefusal,
  fingerprint,
  sameValue,
  PHASES,
  USER_NODES,
  DROPPED_NODES,
  READ_NODES,
  MARKS,
  SESSIONS,
  ACTIONS,
  PROBLEM_TYPES,
};
