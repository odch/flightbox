'use strict';

const { normalizeEmail } = require('../../auth/signInEmail');
const { isGrant } = require('./sessionToken');

// An instance session (see ../README.md): who holds it and how long it
// lives. Stored as a record under the session key
//   {kind, email?, sub?, grant?, createdAt, lastUsedAt, expiresAt}
//   (times in ms)
// - personal: a pilot signed in with the central login; `email` is the
//   verified, normalized address (the identity), `sub` the login's
//   account id, for information only; no grant;
// - guest, kiosk: the shared sessions of the guest and kiosk sign-in; no
//   e-mail, no sub; `grant` (sessionToken.js grantOf) binds the session
//   to the access token its sign-in checked: it is live only while that
//   is the current one (verifySession, isCurrentGrant), so a rotation
//   ends them all at once, however many there are.
// expiresAt is derived (expiresAtOf) and stored only so that the cleanup
// can query by it; a record whose stored expiresAt is not the derived one
// is malformed, so the cleanup and verify never disagree.

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

const SESSION_KINDS = Object.freeze({ PERSONAL: 'personal', GUEST: 'guest', KIOSK: 'kiosk' });
const SHARED_KINDS = Object.freeze([SESSION_KINDS.GUEST, SESSION_KINDS.KIOSK]);
const KINDS = Object.freeze(Object.values(SESSION_KINDS));

// At most 30 days after creation, however often the session is used.
const ABSOLUTE_LIFETIME_MS = 30 * DAY_MS;
// Ends 7 days after the last use.
const IDLE_LIFETIME_MS = 7 * DAY_MS;
// The last use is written only once it is this old, so a session in use
// costs at most 24 writes a day instead of one per request. An hour is
// under 1.5 % of the idle lifetime: the idle end may come up to an hour
// early, which does not matter for a 7-day window.
const TOUCH_INTERVAL_MS = HOUR_MS;
// How far the clocks of two function instances may differ: a record
// written up to this far in the future (by an instance whose clock runs
// ahead) is still taken; one written later than that is malformed (a
// foreign or faulty writer, or times in another unit), so that it cannot
// outlive the absolute lifetime.
const MAX_CLOCK_SKEW_MS = 5 * MINUTE_MS;
// The login's sub is a UUID; anything up to this length is taken.
const MAX_SUB_LENGTH = 255;

const REASONS = Object.freeze({
  UNKNOWN_KIND: 'unknown-kind',
  INVALID_EMAIL: 'invalid-email',
  EMAIL_ON_SHARED: 'email-on-shared-session',
  SUB_ON_SHARED: 'sub-on-shared-session',
  INVALID_SUB: 'invalid-sub',
  NOT_SHARED_KIND: 'not-a-shared-kind',
  INVALID_GRANT: 'invalid-grant',
  GRANT_ON_PERSONAL: 'grant-on-personal-session',
});

const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isKnownKind = kind => typeof kind === 'string' && KINDS.includes(kind);
const isAbsent = value => value === undefined || value === null;
const isValidSub = sub => typeof sub === 'string' && sub.length > 0 && sub.length <= MAX_SUB_LENGTH;
const isTime = value => typeof value === 'number' && Number.isFinite(value);

const refused = reason => ({ ok: false, reason });

/**
 * The subject of a session request {kind, email?, sub?, grant?}:
 * {ok: true, subject} with the e-mail normalized as the sign-in does
 * (auth/signInEmail) and every other field dropped, or {ok: false,
 * reason} (REASONS). A personal session needs a valid e-mail, takes an
 * optional sub and no grant; a shared one needs a grant (sessionToken.js
 * grantOf) and takes neither e-mail nor sub (null counts as absent).
 */
function subjectOf(request) {
  if (!isPlainObject(request) || !isKnownKind(request.kind)) {
    return refused(REASONS.UNKNOWN_KIND);
  }
  const { kind, email, sub, grant } = request;
  if (kind !== SESSION_KINDS.PERSONAL) {
    if (!isAbsent(email)) {
      return refused(REASONS.EMAIL_ON_SHARED);
    }
    if (!isAbsent(sub)) {
      return refused(REASONS.SUB_ON_SHARED);
    }
    if (!isGrant(grant)) {
      return refused(REASONS.INVALID_GRANT);
    }
    return { ok: true, subject: { kind, grant } };
  }
  if (!isAbsent(grant)) {
    return refused(REASONS.GRANT_ON_PERSONAL);
  }
  const normalized = normalizeEmail(email);
  if (normalized === null) {
    return refused(REASONS.INVALID_EMAIL);
  }
  if (isAbsent(sub)) {
    return { ok: true, subject: { kind, email: normalized } };
  }
  if (!isValidSub(sub)) {
    return refused(REASONS.INVALID_SUB);
  }
  return { ok: true, subject: { kind, email: normalized, sub } };
}

/** Whether `kind` is a shared kind (guest, kiosk). */
const isSharedKind = kind => SHARED_KINDS.includes(kind);

/**
 * Whether a shared session's record was issued with `currentGrant`, the
 * grant of the access token of its kind now (null where none is set):
 * else its token was rotated after the sign-in, and the session ended.
 */
const isCurrentGrant = (record, currentGrant) => isGrant(currentGrant) && record.grant === currentGrant;

/**
 * The reason a kind cannot be revoked as a whole (only the shared kinds
 * can), or null.
 */
function sharedKindRefusal(kind) {
  if (!isKnownKind(kind)) {
    return REASONS.UNKNOWN_KIND;
  }
  return SHARED_KINDS.includes(kind) ? null : REASONS.NOT_SHARED_KIND;
}

/** The end of a session: the idle end, but never past the absolute end. */
const expiresAtOf = ({ createdAt, lastUsedAt }) => Math.min(
  createdAt + ABSOLUTE_LIFETIME_MS,
  lastUsedAt + IDLE_LIFETIME_MS,
);

const subjectFieldsOf = ({ kind, email, sub, grant }) => ({
  kind,
  ...(email === undefined ? {} : { email }),
  ...(sub === undefined ? {} : { sub }),
  ...(grant === undefined ? {} : { grant }),
});

/** The record of a new session of `subject` (from subjectOf) at `now`. */
function newRecord(subject, now) {
  return {
    ...subjectFieldsOf(subject),
    createdAt: now,
    lastUsedAt: now,
    expiresAt: expiresAtOf({ createdAt: now, lastUsedAt: now }),
  };
}

// Whether a stored record is one newRecord/touchOf could have written.
function isWellFormedRecord(record) {
  if (!isPlainObject(record) || !isKnownKind(record.kind)) {
    return false;
  }
  const { kind, email, sub, grant, createdAt, lastUsedAt, expiresAt } = record;
  if (!isTime(createdAt) || !isTime(lastUsedAt) || lastUsedAt < createdAt
    || expiresAt !== expiresAtOf({ createdAt, lastUsedAt })) {
    return false;
  }
  if (kind === SESSION_KINDS.PERSONAL) {
    return typeof email === 'string' && normalizeEmail(email) === email
      && (sub === undefined || isValidSub(sub)) && grant === undefined;
  }
  return email === undefined && sub === undefined && isGrant(grant);
}

// Whether the record was written later than `now` allows (more than
// MAX_CLOCK_SKEW_MS ahead).
const isFromTheFuture = ({ createdAt, lastUsedAt }, now) => createdAt > now + MAX_CLOCK_SKEW_MS
  || lastUsedAt > now + MAX_CLOCK_SKEW_MS;

/**
 * Whether the session has ended at `now` (from its end at expiresAtOf
 * on). A malformed record, also one written more than MAX_CLOCK_SKEW_MS
 * after `now`, counts as ended: it signs no one in.
 */
const isExpired = (record, now) => !isWellFormedRecord(record)
  || isFromTheFuture(record, now)
  || now >= expiresAtOf(record);

/** Whether the last use is to be written (TOUCH_INTERVAL_MS). */
const needsTouch = (record, now) => now - record.lastUsedAt >= TOUCH_INTERVAL_MS;

/** The fields a use at `now` changes: {lastUsedAt, expiresAt}. */
const touchOf = (record, now) => ({
  lastUsedAt: now,
  expiresAt: expiresAtOf({ createdAt: record.createdAt, lastUsedAt: now }),
});

/**
 * What the callers learn of a session: {kind, email?, sub?, createdAt,
 * lastUsedAt, expiresAt, absoluteExpiresAt}; never another field of the
 * record. The e-mail and sub only for a personal session. expiresAt is
 * the current end (it moves out with every touch); absoluteExpiresAt the
 * end no use extends, until which a client keeps the token.
 */
function sessionViewOf(record) {
  const personal = record.kind === SESSION_KINDS.PERSONAL;
  return {
    kind: record.kind,
    ...(personal && typeof record.email === 'string' ? { email: record.email } : {}),
    ...(personal && typeof record.sub === 'string' ? { sub: record.sub } : {}),
    createdAt: record.createdAt,
    lastUsedAt: record.lastUsedAt,
    expiresAt: expiresAtOf(record),
    absoluteExpiresAt: record.createdAt + ABSOLUTE_LIFETIME_MS,
  };
}

module.exports = {
  SESSION_KINDS,
  SHARED_KINDS,
  ABSOLUTE_LIFETIME_MS,
  IDLE_LIFETIME_MS,
  TOUCH_INTERVAL_MS,
  MAX_CLOCK_SKEW_MS,
  MAX_SUB_LENGTH,
  REASONS,
  subjectOf,
  sharedKindRefusal,
  isSharedKind,
  isCurrentGrant,
  newRecord,
  expiresAtOf,
  isExpired,
  needsTouch,
  touchOf,
  sessionViewOf,
};
