'use strict';

const { movementFieldNames } = require('./validateMovement');
const { isPlainObject, ownValue, hasOwn } = require('./normalize');

// The full view of one movement for the web app (GET
// /app/movements/<type>/<key> with a Firebase ID token): what the database
// rules let the caller read today (`departures/$id/.read`,
// tasks/processFirebaseRules.js processMovementItemRead), with exactly the
// fields the rules allow to be stored.

// As LOGIN_UID_PREFIX in api/http/appAuth.js (a test asserts they agree).
// Tokens of the central login get the view of application/getMovement.js.
const CENTRAL_LOGIN_UID_PREFIX = 'login:';

// Stored for the database's ordering and filtering only; the app derives
// both again when it saves the movement.
const NOT_DELIVERED = Object.freeze(['negativeTimestamp', 'createdBy_orderKey']);

// Set by functions/anonymizeMovements.js with the Admin SDK; the app shows
// the movement as locked.
const SERVER_FLAGS = Object.freeze(['anonymized']);

const fullViewFieldsOf = type => Object.freeze([
  ...movementFieldNames(type).filter(field => !NOT_DELIVERED.includes(field)),
  ...SERVER_FLAGS,
]);

const FULL_VIEW_FIELDS = Object.freeze({
  departure: fullViewFieldsOf('departure'),
  arrival: fullViewFieldsOf('arrival'),
});

const isFirebaseActor = actor =>
  actor !== null
  && typeof actor === 'object'
  && typeof actor.uid === 'string'
  && !actor.uid.startsWith(CENTRAL_LOGIN_UID_PREFIX);

/**
 * Pure. Whether `actor` (a Firebase actor of appAuth) may read `movement` in
 * full: as the rule, `reader.all` (shared access; admin; read access, see
 * readAccess.js) or own (createdBy === the token's verified e-mail, exact
 * case; an unverified address may be another pilot's, see listScope.js).
 * Never for a token of the central login, nor for anything but a stored
 * movement (a plain object).
 */
function mayReadInFull(actor, reader, movement) {
  if (!isFirebaseActor(actor) || !isPlainObject(movement)) {
    return false;
  }
  if (reader && reader.all === true) {
    return true;
  }
  return actor.emailVerified === true
    && typeof actor.email === 'string'
    && actor.email !== ''
    && ownValue(movement, 'createdBy') === actor.email;
}

/**
 * Pure. {type, key, ...the FULL_VIEW_FIELDS of the movement that are set},
 * values as stored. Own properties only; null and undefined are left out.
 */
function toFullView(type, key, movement) {
  const view = { type, key };
  FULL_VIEW_FIELDS[type].forEach(field => {
    if (hasOwn(movement, field) && movement[field] !== null && movement[field] !== undefined) {
      view[field] = movement[field];
    }
  });
  return view;
}

module.exports = { mayReadInFull, toFullView, FULL_VIEW_FIELDS, CENTRAL_LOGIN_UID_PREFIX };
