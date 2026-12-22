'use strict';

const { CATEGORIES } = require('../../aircraftCategories');
const { EMAIL_PATTERN } = require('../../auth/signInEmail');

// The own profile of a login (/profiles/<uid>), as the web app reads and
// changes it through the API (GET, PATCH /users/me/profile and the routes
// below it). The database rules lock the node for clients, so the checks
// here are the only gate for what a user writes into it.
//
// Stored keys: the texts memberNr, email (on some instances the address of
// the sign-in, signInEmailOf), firstname, lastname, phone; the language;
// privacyPolicyAcceptedAt (set by the server, once);
// centralProfileSyncedAt (set by the central sign-in and by the pilot app's
// PUT /app/profile, functions/pilotApp/application/updateOwnProfile.js;
// never here); and the favourite aircraft `aircrafts`, a list of
// {immatriculation, aircraftType?, mtow?, aircraftCategory?}. The database
// returns a list with gaps as an object. Profiles from before the list hold
// one aircraft in the top-level fields immatriculation, aircraftType, mtow
// and aircraftCategory (the single-aircraft shape); they are read as a list
// of one and migrated by the next aircraft write. Keys the API does not know
// are kept as they are.

const LIMITS = Object.freeze({
  memberNr: 50,
  email: 254,
  name: 100,
  phone: 30,
  immatriculation: 20,
  // as for movements and the central profile
  aircraftType: 20,
  // favourite aircraft per profile
  aircrafts: 50,
});

// Stable, machine-readable reasons of refused requests. API clients may
// branch on them, so existing values must not change.
const REASONS = Object.freeze({
  sharedSession: 'shared-session',
  aircraftNotFound: 'aircraft-not-found',
  tooManyAircraft: 'too-many-aircraft',
  unsupportedUid: 'unsupported-uid',
});

// Reasons of the validationErrors [{field, reason}]
const FIELD_REASONS = Object.freeze({
  unknownField: 'unknown-field',
  notAString: 'not-a-string',
  tooLong: 'too-long',
  invalid: 'invalid',
  notAllowed: 'not-allowed',
  required: 'required',
});

const LANGUAGES = Object.freeze(['de', 'en']);

const TEXT_LIMITS = Object.freeze({
  memberNr: LIMITS.memberNr,
  email: LIMITS.email,
  firstname: LIMITS.name,
  lastname: LIMITS.name,
  phone: LIMITS.phone,
});
const TEXT_FIELDS = Object.freeze(Object.keys(TEXT_LIMITS));
const TIMESTAMP_FIELDS = Object.freeze(['privacyPolicyAcceptedAt', 'centralProfileSyncedAt']);
const LEGACY_AIRCRAFT_FIELDS = Object.freeze(['immatriculation', 'aircraftType', 'mtow', 'aircraftCategory']);

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isSet = value => value !== undefined && value !== null;
const stringOrNull = value => (typeof value === 'string' ? value : null);
const finiteOrNull = value => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

// Deep equality of database values (plain objects, lists, primitives),
// regardless of the order of the keys
function sameValue(a, b) {
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length
      && a.every((value, index) => sameValue(value, b[index]));
  }
  if (isObject(a) && isObject(b)) {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length
      && keys.every(key => hasOwn(b, key) && sameValue(a[key], b[key]));
  }
  return a === b;
}

// ---------------------------------------------------------------------------
// Reading

// The stored entries of the favourite aircraft: the list, the values of an
// object (a list with gaps), else the single-aircraft shape when any of its
// fields is set. The same selection as pilotApp/domain/profileView.js and
// src/modules/profile/migration.ts.
function storedEntries(profile) {
  const { aircrafts } = profile;
  if (Array.isArray(aircrafts)) {
    return aircrafts;
  }
  if (isObject(aircrafts)) {
    return Object.values(aircrafts);
  }
  return LEGACY_AIRCRAFT_FIELDS.some(field => isSet(profile[field])) ? [profile] : [];
}

const hasRegistration = entry => isObject(entry)
  && typeof entry.immatriculation === 'string' && entry.immatriculation !== '';

function aircraftView(entry) {
  return {
    immatriculation: entry.immatriculation,
    aircraftType: stringOrNull(entry.aircraftType),
    mtow: finiteOrNull(entry.mtow),
    aircraftCategory: stringOrNull(entry.aircraftCategory),
  };
}

// An aircraft as it is stored: the fields of its view that are not null
function storedAircraft(entry) {
  return Object.fromEntries(Object.entries(aircraftView(entry)).filter(([, value]) => value !== null));
}

/**
 * Pure. The view of a stored profile (anything that is no object counts as
 * none), a whitelist: the texts as stored (untrimmed, as the app shows
 * them), language when de or en, the two timestamps when strings, and
 * `aircrafts` when at least one aircraft has a registration, each exactly
 * {immatriculation, aircraftType, mtow, aircraftCategory} with null for what
 * is not set or of another type. Never the fields of the single-aircraft
 * shape nor any other key. With a `signInEmail` (signInEmailOf) `email` is
 * that address, whatever is stored, also without a profile.
 */
function profileView(stored, signInEmail = null) {
  const view = storedView(isObject(stored) ? stored : {});
  return signInEmail === null ? view : { ...view, email: signInEmail };
}

function storedView(stored) {
  const view = {};
  TEXT_FIELDS.filter(field => typeof stored[field] === 'string').forEach(field => {
    view[field] = stored[field];
  });
  if (LANGUAGES.includes(stored.language)) {
    view.language = stored.language;
  }
  TIMESTAMP_FIELDS.filter(field => typeof stored[field] === 'string').forEach(field => {
    view[field] = stored[field];
  });
  const aircrafts = storedEntries(stored).filter(hasRegistration).map(aircraftView);
  if (aircrafts.length > 0) {
    view.aircrafts = aircrafts;
  }
  return view;
}

/**
 * Pure. The address the actor (of appAuth) signs in with where the profile
 * has no other: on an instance that takes the pilot app's profile over
 * (`policy.takesAppProfile`), as the pilot app has none and the takeover
 * writes this one. Null elsewhere, where a pilot may enter any.
 */
function signInEmailOf(actor, policy) {
  return policy.takesAppProfile === true && !isBlank(actor.email) ? actor.email : null;
}

const isBlank = value => typeof value !== 'string' || value.trim() === '';

/**
 * Pure. Whether the pilot app's profile may take the place of the stored
 * one (anything that is no object counts as none) without the pilot doing
 * anything: the web app then asks for it (the session flag
 * centralProfileWanted, src/util/centralSignIn.ts askForCentralProfile),
 * and POST /auth/central/profile writes it (functions/centralSignIn). The
 * stored one is empty, so nothing the pilot saved here alone gets lost: no
 * name, phone or aircraft, which the takeover replaces, and it is not the
 * pilot app's copy (centralProfileSyncedAt).
 */
function wantsCentralProfile(stored) {
  const profile = isObject(stored) ? stored : {};
  return typeof profile.centralProfileSyncedAt !== 'string'
    && [profile.firstname, profile.lastname, profile.phone].every(isBlank)
    && !storedEntries(profile).some(hasRegistration);
}

// ---------------------------------------------------------------------------
// Request bodies and parameters

const refused = reason => ({ reason });
const accepted = value => ({ value });

// A text of the profile: null or blank removes it
function textOf(field) {
  return value => {
    if (value === null) {
      return accepted(null);
    }
    if (typeof value !== 'string') {
      return refused(FIELD_REASONS.notAString);
    }
    const trimmed = value.trim();
    if (trimmed === '') {
      return accepted(null);
    }
    if (trimmed.length > TEXT_LIMITS[field]) {
      return refused(FIELD_REASONS.tooLong);
    }
    if (field === 'email' && !EMAIL_PATTERN.test(trimmed)) {
      return refused(FIELD_REASONS.invalid);
    }
    return accepted(trimmed);
  };
}

// One of the languages as it is (no trimming of an enum value); null
// removes it
function languageOf(value) {
  if (value === null || LANGUAGES.includes(value)) {
    return accepted(value);
  }
  return refused(FIELD_REASONS.notAllowed);
}

// A lookup that finds no field of Object.prototype (JSON.parse makes even
// __proto__ an own key of a body)
const PROFILE_FIELDS = new Map([
  ...TEXT_FIELDS.map(field => [field, textOf(field)]),
  ['language', languageOf],
]);

// A registration of dots only ('.', '..') is a dot segment in the path of
// PUT and DELETE, which URLs drop (also as %2E): such an aircraft could
// never be addressed again, so none is taken.
const DOTS_ONLY = /^\.+$/;

// Required: null names no aircraft, like a blank one
function registrationOf(value) {
  if (value !== null && typeof value !== 'string') {
    return refused(FIELD_REASONS.notAString);
  }
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (trimmed === '') {
    return refused(FIELD_REASONS.required);
  }
  if (trimmed.length > LIMITS.immatriculation) {
    return refused(FIELD_REASONS.tooLong);
  }
  return DOTS_ONLY.test(trimmed) ? refused(FIELD_REASONS.invalid) : accepted(trimmed);
}

// Null or blank means none; at most `limit` characters
function aircraftTypeWithin(limit) {
  return value => {
    if (value === null) {
      return accepted(null);
    }
    if (typeof value !== 'string') {
      return refused(FIELD_REASONS.notAString);
    }
    const trimmed = value.trim();
    if (trimmed.length > limit) {
      return refused(FIELD_REASONS.tooLong);
    }
    return accepted(trimmed === '' ? null : trimmed);
  };
}

// In kg; null means none
function mtowOf(value) {
  if (value === null) {
    return accepted(null);
  }
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? accepted(value)
    : refused(FIELD_REASONS.invalid);
}

// One of the app's categories (functions/aircraftCategories.js); null
// means none
function aircraftCategoryOf(value) {
  if (value === null || CATEGORIES.includes(value)) {
    return accepted(value);
  }
  return refused(FIELD_REASONS.notAllowed);
}

const AIRCRAFT_FIELDS = new Map([
  ['immatriculation', registrationOf],
  ['aircraftType', aircraftTypeWithin(LIMITS.aircraftType)],
  ['mtow', mtowOf],
  ['aircraftCategory', aircraftCategoryOf],
]);

// The type of a replacement is checked against the replaced aircraft
// (withAircraftUpdated): the former rules let a favourite's type be of
// any length, and the edit form sends it back as it is.
const REPLACEMENT_FIELDS = new Map([
  ...AIRCRAFT_FIELDS,
  ['aircraftType', aircraftTypeWithin(Infinity)],
]);

// Each field of the body by its parser; each invalid one reported once, in
// body key order, a field the parsers do not know as unknown-field
function parseFields(body, parsers) {
  const values = {};
  const validationErrors = [];
  Object.keys(body).forEach(field => {
    const parse = parsers.get(field);
    const result = parse ? parse(body[field]) : refused(FIELD_REASONS.unknownField);
    if (result.reason) {
      validationErrors.push({ field, reason: result.reason });
    } else {
      values[field] = result.value;
    }
  });
  return { values, validationErrors };
}

/**
 * Pure. The changes of a PATCH body (a plain object) with any of memberNr,
 * email, firstname, lastname, phone and language: {changes} with each given
 * field as a trimmed text, or null to remove it (null or blank), or
 * {validationErrors: [{field, reason}]}. Any other field, also the ones only
 * the server writes (privacyPolicyAcceptedAt, centralProfileSyncedAt) and
 * the aircraft, is an unknown-field. With a `signInEmail` (signInEmailOf)
 * that address takes the place of an email in the body, which counts for
 * nothing: it is the locked one of the profile page, or one entered for a
 * movement whose details the web app offers to save.
 */
function profileChangesOf(body, signInEmail = null) {
  const parsers = signInEmail === null
    ? PROFILE_FIELDS
    : new Map([...PROFILE_FIELDS, ['email', () => accepted(signInEmail)]]);
  const { values, validationErrors } = parseFields(body, parsers);
  return validationErrors.length > 0 ? { validationErrors } : { changes: values };
}

/**
 * Pure. The aircraft of a POST or PUT body (a plain object) {immatriculation,
 * aircraftType?, mtow?, aircraftCategory?}: {aircraft} as it is stored
 * (texts trimmed, fields that are null, blank or absent left out), or
 * {validationErrors: [{field, reason}]}.
 */
function aircraftOf(body) {
  return aircraftWith(body, AIRCRAFT_FIELDS);
}

/**
 * Pure. The aircraft of a PUT body: as aircraftOf, but with a type of any
 * length (trimmed). withAircraftUpdated takes a type above 20 characters
 * only when the replaced aircraft has it already.
 */
function aircraftReplacementOf(body) {
  return aircraftWith(body, REPLACEMENT_FIELDS);
}

function aircraftWith(body, parsers) {
  const { values, validationErrors } = parseFields(body, parsers);
  if (!hasOwn(body, 'immatriculation')) {
    validationErrors.push({ field: 'immatriculation', reason: FIELD_REASONS.required });
  }
  return validationErrors.length > 0 ? { validationErrors } : { aircraft: storedAircraft(values) };
}

/**
 * Pure. The registration of a path parameter (as Express decoded it): a
 * string of 1 to 20 characters, not of dots only (as registrationOf), taken
 * exactly as it is, for the comparison with the stored registrations only
 * (it is never part of a database path). {immatriculation} or
 * {validationErrors}.
 */
function immatriculationOf(param) {
  return typeof param === 'string' && param.length >= 1 && param.length <= LIMITS.immatriculation
    && !DOTS_ONLY.test(param)
    ? { immatriculation: param }
    : { validationErrors: [{ field: 'immatriculation', reason: FIELD_REASONS.invalid }] };
}

// ---------------------------------------------------------------------------
// Changes of the stored profile
//
// Each transform takes the stored value (null or anything that is no object
// counts as an empty profile) and answers {value, outcome}: `value` is the
// whole new value of the node, null when nothing is left (the database then
// removes the node). They never fail, as a transaction runs them first with
// null and again with the stored value.

const profileOf = stored => (isObject(stored) ? stored : {});
const storedOrNull = stored => (stored === undefined ? null : stored);
const nodeValue = profile => (Object.keys(profile).length > 0 ? profile : null);

/**
 * Pure. The profile with the `changes` of profileChangesOf: a field set to
 * null is removed, every other stored key kept.
 */
function withChanges(stored, changes) {
  const next = { ...profileOf(stored) };
  Object.keys(changes).forEach(field => {
    if (changes[field] === null) {
      delete next[field];
    } else {
      next[field] = changes[field];
    }
  });
  return { value: nodeValue(next), outcome: { ok: true } };
}

// The favourite aircraft as the view selects them, each in the form it is
// stored in, in the stored order
const baseAircrafts = profile => storedEntries(profile).filter(hasRegistration).map(storedAircraft);

const sortByImmatriculation = list =>
  [...list].sort((a, b) => a.immatriculation.localeCompare(b.immatriculation, 'de'));

const indexOfRegistration = (list, immatriculation) =>
  list.findIndex(aircraft => aircraft.immatriculation === immatriculation);

function withoutLegacy(profile) {
  const next = { ...profile };
  LEGACY_AIRCRAFT_FIELDS.forEach(field => delete next[field]);
  return next;
}

// Every aircraft write stores the list in its plain form (a list of stored
// aircraft, without the single-aircraft fields; aircrafts removed when the
// list is empty). When that is what is stored already, the stored value is
// answered as it is; otherwise the migration is written, also when the list
// itself stays the same.
function withAircraftList(stored, list) {
  const next = withoutLegacy(profileOf(stored));
  if (list.length > 0) {
    next.aircrafts = list;
  } else {
    delete next.aircrafts;
  }
  const value = nodeValue(next);
  return sameValue(value, storedOrNull(stored)) ? storedOrNull(stored) : value;
}

/**
 * Pure. The profile with the aircraft added and the list sorted by
 * registration. A registration that is listed already (exactly equal)
 * changes nothing (changed: false); a 51st aircraft is refused with the
 * stored value unchanged.
 */
function withAircraftAdded(stored, aircraft) {
  const list = baseAircrafts(profileOf(stored));
  if (indexOfRegistration(list, aircraft.immatriculation) >= 0) {
    return { value: withAircraftList(stored, list), outcome: { ok: true, changed: false } };
  }
  if (list.length >= LIMITS.aircrafts) {
    return {
      value: storedOrNull(stored),
      outcome: { ok: false, code: 'failed-precondition', reason: REASONS.tooManyAircraft },
    };
  }
  return {
    value: withAircraftList(stored, sortByImmatriculation([...list, storedAircraft(aircraft)])),
    outcome: { ok: true, changed: true },
  };
}

// A type above the limit is taken only as the replaced aircraft has it
// (stored before the limit; compared trimmed, as it is sent)
const keepsOrFitsType = (aircraft, replaced) =>
  typeof aircraft.aircraftType !== 'string'
  || aircraft.aircraftType.length <= LIMITS.aircraftType
  || (typeof replaced.aircraftType === 'string' && replaced.aircraftType.trim() === aircraft.aircraftType);

/**
 * Pure. The profile with the first aircraft of the registration
 * `immatriculation` replaced as a whole and the list sorted. When none has
 * it, not-found with the stored value unchanged; a type above 20
 * characters (aircraftReplacementOf) that the replaced aircraft does not
 * have is refused as invalid-argument with validationErrors, the stored
 * value unchanged; when another aircraft has the new registration,
 * nothing changes (changed: false).
 */
function withAircraftUpdated(stored, immatriculation, aircraft) {
  const list = baseAircrafts(profileOf(stored));
  const index = indexOfRegistration(list, immatriculation);
  if (index < 0) {
    return {
      value: storedOrNull(stored),
      outcome: { ok: false, code: 'not-found', reason: REASONS.aircraftNotFound },
    };
  }
  if (!keepsOrFitsType(aircraft, list[index])) {
    return {
      value: storedOrNull(stored),
      outcome: {
        ok: false,
        code: 'invalid-argument',
        validationErrors: [{ field: 'aircraftType', reason: FIELD_REASONS.tooLong }],
      },
    };
  }
  const collides = list.some((other, position) =>
    position !== index && other.immatriculation === aircraft.immatriculation);
  if (collides) {
    return { value: withAircraftList(stored, list), outcome: { ok: true, changed: false } };
  }
  const next = sortByImmatriculation(list.map((other, position) =>
    (position === index ? storedAircraft(aircraft) : other)));
  return { value: withAircraftList(stored, next), outcome: { ok: true, changed: !sameValue(list, next) } };
}

/**
 * Pure. The profile without the first aircraft of the registration, the
 * order of the others kept. No match changes nothing (changed: false).
 */
function withAircraftRemoved(stored, immatriculation) {
  const list = baseAircrafts(profileOf(stored));
  const index = indexOfRegistration(list, immatriculation);
  const next = index < 0 ? list : list.filter((_, position) => position !== index);
  return { value: withAircraftList(stored, next), outcome: { ok: true, changed: index >= 0 } };
}

/**
 * Pure. The profile with privacyPolicyAcceptedAt at `nowMs` (ISO string),
 * unless an acceptance is recorded already (recorded: false).
 */
function withPrivacyPolicyAccepted(stored, nowMs) {
  const profile = profileOf(stored);
  if (typeof profile.privacyPolicyAcceptedAt === 'string') {
    return { value: storedOrNull(stored), outcome: { ok: true, recorded: false } };
  }
  return {
    value: { ...profile, privacyPolicyAcceptedAt: new Date(nowMs).toISOString() },
    outcome: { ok: true, recorded: true },
  };
}

module.exports = {
  LIMITS,
  REASONS,
  profileView,
  signInEmailOf,
  wantsCentralProfile,
  profileChangesOf,
  aircraftOf,
  aircraftReplacementOf,
  immatriculationOf,
  withChanges,
  withAircraftAdded,
  withAircraftUpdated,
  withAircraftRemoved,
  withPrivacyPolicyAccepted,
};
