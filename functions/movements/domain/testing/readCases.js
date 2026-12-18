'use strict';

// Test helper: the single-read and delete cases of the movement domain (GET
// and DELETE /app/movements/<type>/<key> with a Firebase ID token), one
// table per project policy. Each case says what the domain must decide:
//  - read:   whether the caller may read the movement in full
//            (fullView.js mayReadInFull with readAccess.js), true or false;
//  - delete: the decision of decideDelete.js, {ok: true} or
//            {ok: false, code, reason}.
// The same table feeds test/rules/movementReadDeleteParity.rules.js, which
// asserts that the built database rules decide the same today (a read: the
// item read rule, and something is stored; a delete: the write rule),
// except for the deletes marked `tightening: true`, which the API refuses
// while the rules accept them: guest and kiosk on shared access,
// anonymized movements and a dateTime in the locked period with a more
// recent negativeTimestamp.
//
// Case: {name, type, op ('read'|'delete'), actor, existing, settings,
//        expected, tightening?}
//
// The expectations are written from the access matrix of the database
// rules, not computed by the domain.

const { emailKey } = require('../../../settings/domain/emailKey');
const {
  ACTORS: WRITE_ACTORS,
  ADMIN_SEED,
  DATE_TIME,
  LOCK_DATE,
  LOCK_DATE_ISO,
  AT_THRESHOLD,
  BEFORE_LOCK,
  stored,
} = require('./movementCases');
const { toOrderKey } = require('../orderKey');

// As appAuth resolves a Firebase ID token: emailVerified where the token
// has an e-mail (signed in with an e-mail code) unless said otherwise.
const actorOf = ({ uid, email, isAdmin }, emailVerified = typeof email === 'string' && email !== '') =>
  Object.freeze({
    uid,
    email,
    emailVerified,
    isAdmin,
    isGuest: uid === 'guest',
    isKiosk: uid === 'kiosk',
  });

const ACTORS = Object.freeze({
  ...Object.fromEntries(Object.entries(WRITE_ACTORS).map(([name, actor]) => [name, actorOf(actor)])),
  // A login with read access: its verified address is on /settings/readAccess
  reader: actorOf({ uid: 'reader-uid', email: 'reader@example.com', isAdmin: false }),
  // On the list, but the address is not verified: counts as a pilot
  unverifiedReader: actorOf({ uid: 'unverified-uid', email: 'unverified@example.com', isAdmin: false }, false),
  // The pilot's address in other letter case (createdBy compares exactly)
  pilotOtherCase: actorOf({ uid: 'pilot2-uid', email: 'PILOT@example.com', isAdmin: false }),
  // Another account carrying the pilot's address unverified, e.g. one
  // registered with a password through the public API key: the address
  // proves nothing, so it owns nothing where logins are personal.
  unverifiedPilot: actorOf({ uid: 'unverified-pilot-uid', email: 'pilot@example.com', isAdmin: false }, false),
});

// /settings/readAccess as the database holds it for these actors.
const READ_ACCESS_SEED = Object.freeze({
  [emailKey('reader@example.com')]: true,
  [emailKey('unverified@example.com')]: true,
});

const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

/**
 * What repository.loadReaderFacts gives for the actor with the seeds above
 * (the address normalized as the sign-in does: trimmed, lower-cased).
 */
function factsFor(actor) {
  const email = typeof actor.email === 'string' ? actor.email.trim().toLowerCase() : null;
  return {
    appUid: actor.uid,
    admin: hasOwn(ADMIN_SEED, actor.uid) && ADMIN_SEED[actor.uid] === true,
    onReadAccessList: email !== null && hasOwn(READ_ACCESS_SEED, emailKey(email)) && READ_ACCESS_SEED[emailKey(email)] === true,
  };
}

// Personal access: who reads every movement (the rules' CAN_SEE_ALL_MOVEMENTS:
// /admins/<uid> === true, or a verified address on the read access list).
const SEES_ALL = Object.freeze(['admin', 'adminWithoutEmail', 'reader']);
// /admins/<uid> === true: may delete what they see (unless locked).
const ADMINS = Object.freeze(['admin', 'adminWithoutEmail']);
const SHARED_SESSIONS = Object.freeze(['guest', 'kiosk']);

// Nobody among the actors.
const FOREIGN_OWNER = 'someone@example.com';

// Removed by functions/anonymizeMovements.js, which sets anonymized: true.
const PII_FIELDS = Object.freeze([
  'firstname', 'lastname', 'email', 'phone', 'memberNr', 'immatriculation', 'remarks',
  'createdBy', 'createdBy_orderKey', 'customsFormId', 'customsFormUrl', 'privacyPolicyAcceptedAt',
]);

function anonymizedMovement(type, policy, createdBy = ACTORS.pilot.email) {
  const movement = stored(type, policy, { createdBy, phone: '+41 79 000 00 00', remarks: 'x' });
  PII_FIELDS.forEach(field => delete movement[field]);
  movement.anonymized = true;
  return movement;
}

// A movement at `dateTime` with negativeTimestamp and order key consistent
// with it, as the app and the API store it.
function consistentAt(type, policy, dateTime, createdBy, overrides = {}) {
  const negativeTimestamp = -Date.parse(dateTime);
  return stored(type, policy, {
    createdBy,
    dateTime,
    negativeTimestamp,
    ...(createdBy ? { createdBy_orderKey: toOrderKey(createdBy, negativeTimestamp) } : {}),
    ...overrides,
  });
}

const OK = Object.freeze({ ok: true });
const refused = (code, reason) => Object.freeze({ ok: false, code, reason });
const SHARED_SESSION = refused('permission-denied', 'shared-session');
const NOT_FOUND = refused('not-found', 'not-found');
const NOT_OWNER = refused('permission-denied', 'not-owner');
const LOCKED = refused('failed-precondition', 'movement-locked');

// The lock: lockDate (+ one day grace) and, with lockOnDateTime, lockDateIso.
const LOCK_SETTINGS = Object.freeze({ lockDate: LOCK_DATE, lockDateIso: LOCK_DATE_ISO });

function makeCase(name, props) {
  return { name, settings: {}, ...props };
}

// GET: who reads which movement in full today.
function readCases(type, policy) {
  const cases = [];
  const personal = policy.personalAccess;
  const add = (name, props) => cases.push(makeCase(`${type}: ${name}`, { type, op: 'read', ...props }));
  // Another's, an ownerless or an anonymized movement: only those who see all
  // (on shared access everybody).
  const seesOthers = name => !personal || SEES_ALL.includes(name);

  Object.entries(ACTORS).forEach(([name, actor]) => {
    if (typeof actor.email === 'string' && actor.email !== '') {
      // Where logins are personal, only a verified address owns movements;
      // on shared access everybody reads every movement.
      add(`${name} reads own`, {
        actor, existing: stored(type, policy, { createdBy: actor.email }), expected: !personal || actor.emailVerified,
      });
    }
    add(`${name} reads another's`, {
      actor, existing: stored(type, policy, { createdBy: FOREIGN_OWNER }), expected: seesOthers(name),
    });
    add(`${name} reads an ownerless one`, { actor, existing: stored(type, policy, {}), expected: seesOthers(name) });
    add(`${name} reads an anonymized one`, {
      actor, existing: anonymizedMovement(type, policy), expected: seesOthers(name),
    });
    add(`${name} reads none`, { actor, existing: null, expected: false });
  });

  // createdBy compares exactly, as the rule.
  add('pilot reads own with the address in other letter case', {
    actor: ACTORS.pilotOtherCase,
    existing: stored(type, policy, { createdBy: ACTORS.pilot.email }),
    expected: !personal,
  });
  // Anonymizing removes createdBy: no longer the pilot's own.
  add('pilot reads own anonymized movement', {
    actor: ACTORS.pilot, existing: anonymizedMovement(type, policy, ACTORS.pilot.email), expected: !personal,
  });
  // The lock does not restrict reading.
  add('pilot reads own locked movement', {
    actor: ACTORS.pilot,
    existing: consistentAt(type, policy, BEFORE_LOCK, ACTORS.pilot.email),
    settings: LOCK_SETTINGS,
    expected: true,
  });
  add('admin reads a locked movement', {
    actor: ACTORS.admin,
    existing: consistentAt(type, policy, BEFORE_LOCK, FOREIGN_OWNER),
    settings: LOCK_SETTINGS,
    expected: true,
  });
  return cases;
}

// DELETE of another's or an ownerless movement (unlocked).
function deleteOthersExpectation(name, personal) {
  if (SHARED_SESSIONS.includes(name)) {
    // No UI offers them a delete; the rules allow it on shared access.
    return { expected: SHARED_SESSION, tightening: !personal };
  }
  if (!personal || ADMINS.includes(name)) {
    return { expected: OK };
  }
  // A read-access login sees it but may not delete it; anybody else may not
  // see it (404, so a key tells nothing).
  return { expected: SEES_ALL.includes(name) ? NOT_OWNER : NOT_FOUND };
}

// DELETE of an anonymized movement (unlocked; createdBy removed).
function deleteAnonymizedExpectation(name, personal) {
  if (SHARED_SESSIONS.includes(name)) {
    return { expected: SHARED_SESSION, tightening: !personal };
  }
  if (!personal || ADMINS.includes(name)) {
    // The app shows it locked; the rules would allow the delete.
    return { expected: LOCKED, tightening: true };
  }
  return { expected: SEES_ALL.includes(name) ? NOT_OWNER : NOT_FOUND };
}

// DELETE: who deletes which movement, by the access matrix.
function deleteCases(type, policy) {
  const cases = [];
  const personal = policy.personalAccess;
  const add = (name, props) => cases.push(makeCase(`${type}: ${name}`, { type, op: 'delete', ...props }));

  Object.entries(ACTORS).forEach(([name, actor]) => {
    if (typeof actor.email === 'string' && actor.email !== '') {
      // An unverified address owns nothing where logins are personal: the
      // API answers as for a movement it may not see, and the write rule
      // refuses the delete too (it requires a verified address).
      const unprovenOwner = personal && !actor.emailVerified;
      add(`${name} deletes own`, {
        actor,
        existing: stored(type, policy, { createdBy: actor.email }),
        expected: unprovenOwner ? NOT_FOUND : OK,
      });
    }
    add(`${name} deletes another's`, {
      actor, existing: stored(type, policy, { createdBy: FOREIGN_OWNER }), ...deleteOthersExpectation(name, personal),
    });
    add(`${name} deletes an ownerless one`, {
      actor, existing: stored(type, policy, {}), ...deleteOthersExpectation(name, personal),
    });
    add(`${name} deletes an anonymized one`, {
      actor, existing: anonymizedMovement(type, policy), ...deleteAnonymizedExpectation(name, personal),
    });
  });

  add('pilot deletes own with the address in other letter case', {
    actor: ACTORS.pilotOtherCase,
    existing: stored(type, policy, { createdBy: ACTORS.pilot.email }),
    expected: personal ? NOT_FOUND : OK,
  });
  add('pilot deletes own anonymized movement', {
    actor: ACTORS.pilot,
    existing: anonymizedMovement(type, policy, ACTORS.pilot.email),
    expected: personal ? NOT_FOUND : LOCKED,
    tightening: !personal,
  });

  // The lock, numeric or (lsze-lockOnDateTime) ISO: for everybody, admins
  // included; ownership is checked first.
  const lockedOwn = () => consistentAt(type, policy, BEFORE_LOCK, ACTORS.pilot.email);
  add('pilot deletes own locked movement', { actor: ACTORS.pilot, existing: lockedOwn(), settings: LOCK_SETTINGS, expected: LOCKED });
  add('admin deletes a locked movement', { actor: ACTORS.admin, existing: lockedOwn(), settings: LOCK_SETTINGS, expected: LOCKED });
  add('admin without e-mail deletes a locked movement', {
    actor: ACTORS.adminWithoutEmail, existing: lockedOwn(), settings: LOCK_SETTINGS, expected: LOCKED,
  });
  add('pilot delete of another pilot locked movement', {
    actor: ACTORS.otherPilot, existing: lockedOwn(), settings: LOCK_SETTINGS, expected: personal ? NOT_FOUND : LOCKED,
  });
  add('read-access login deletes another\'s locked movement', {
    actor: ACTORS.reader, existing: lockedOwn(), settings: LOCK_SETTINGS, expected: personal ? NOT_OWNER : LOCKED,
  });
  // Shared session first, also for a locked one (the rules deny it either way).
  add('guest deletes a locked movement', {
    actor: ACTORS.guest, existing: consistentAt(type, policy, BEFORE_LOCK, null), settings: LOCK_SETTINGS, expected: SHARED_SESSION,
  });
  add('pilot deletes own locked movement while lockDateIso is absent', {
    actor: ACTORS.pilot, existing: lockedOwn(), settings: { lockDate: LOCK_DATE }, expected: LOCKED,
  });
  add('pilot deletes own movement at the end of the grace day', {
    actor: ACTORS.pilot,
    existing: consistentAt(type, policy, AT_THRESHOLD, ACTORS.pilot.email),
    settings: LOCK_SETTINGS,
    expected: LOCKED,
  });
  add('pilot deletes own movement after the lock', {
    actor: ACTORS.pilot,
    existing: consistentAt(type, policy, DATE_TIME, ACTORS.pilot.email),
    settings: LOCK_SETTINGS,
    expected: OK,
  });
  add('admin deletes a movement after the lock', {
    actor: ACTORS.admin,
    existing: consistentAt(type, policy, DATE_TIME, FOREIGN_OWNER),
    settings: LOCK_SETTINGS,
    expected: OK,
  });
  // Between the numeric threshold and a later lockDateIso: locked only
  // where the ISO lock applies.
  add('pilot deletes own movement between the numeric threshold and a later lockDateIso', {
    actor: ACTORS.pilot,
    existing: consistentAt(type, policy, '2026-06-05T10:00:00.000Z', ACTORS.pilot.email),
    settings: { lockDate: LOCK_DATE, lockDateIso: '2026-06-10T00:00:00.000Z' },
    expected: policy.lockOnDateTime ? LOCKED : OK,
  });

  // The stored movement of movementCases' "update of a tampered
  // backdated movement" (dateTime in the locked period, negativeTimestamp
  // recent): the numeric test of the rules (also the lockOnDateTime
  // fallback without lockDateIso) accepts the delete, the API refuses it.
  const tampered = () => stored(type, policy, {
    createdBy: ACTORS.pilot.email, dateTime: BEFORE_LOCK, negativeTimestamp: -Date.parse(DATE_TIME),
  });
  add('delete of a tampered backdated movement', {
    actor: ACTORS.pilot, existing: tampered(), settings: { lockDate: LOCK_DATE }, expected: LOCKED, tightening: true,
  });
  // With lockDateIso the ISO lock of lockOnDateTime refuses it already.
  add('delete of a tampered backdated movement with lockDateIso', {
    actor: ACTORS.pilot, existing: tampered(), settings: LOCK_SETTINGS, expected: LOCKED, tightening: !policy.lockOnDateTime,
  });
  add('admin delete of a tampered backdated movement', {
    actor: ACTORS.admin, existing: tampered(), settings: { lockDate: LOCK_DATE }, expected: LOCKED, tightening: true,
  });

  if (type === 'arrival') {
    // Paid or being paid: deletable as today.
    add('pilot deletes own paid arrival', {
      actor: ACTORS.pilot,
      existing: stored(type, policy, { createdBy: ACTORS.pilot.email, paymentMethod: { method: 'card', status: 'completed' } }),
      expected: OK,
    });
    add('pilot deletes own arrival with a pending payment', {
      actor: ACTORS.pilot,
      existing: stored(type, policy, { createdBy: ACTORS.pilot.email, paymentMethod: { method: 'checkout', status: 'pending' } }),
      expected: OK,
    });
    add('admin deletes a paid arrival', {
      actor: ACTORS.admin,
      existing: stored(type, policy, { createdBy: FOREIGN_OWNER, paymentMethod: { method: 'checkout', status: 'completed' } }),
      expected: OK,
    });
  }
  return cases;
}

/**
 * All read and delete cases for a policy (see projectPolicies.js). Names are
 * unique per policy; delete cases always have a stored movement (a delete of
 * nothing is a no-op for the rules).
 */
function buildReadCases(policy) {
  return [
    ...readCases('departure', policy),
    ...readCases('arrival', policy),
    ...deleteCases('departure', policy),
    ...deleteCases('arrival', policy),
  ];
}

module.exports = {
  ACTORS,
  ADMIN_SEED,
  READ_ACCESS_SEED,
  FOREIGN_OWNER,
  factsFor,
  anonymizedMovement,
  consistentAt,
  buildReadCases,
};
