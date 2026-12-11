'use strict';

const { isPlainObject } = require('./normalize');
const { isOwnMovement } = require('./readView');

// The associated movement as the movement API returns it (GET
// /app/movements, field `associatedMovement`): a view of what
// functions/associatedMovements stores for the movement in
// /movementAssociations/<departures|arrivals>/<key>, filtered by whether
// the caller may read the associated movement:
//
//   stored                          API
//   absent, null or malformed       field absent (not determined yet)
//   {type: 'none'}                  {type: 'none'}
//   {type, key}, readable           {type, key}
//   {type, key}, not readable       {type}, without the key
//
// Readable by the rules the list applies (readAccess.js, readView.js): all
// for a caller who may see all movements, otherwise the caller's own only.

const MOVEMENT_TYPES = Object.freeze(['departure', 'arrival']);
// The characters of push keys, as the API accepts them in paths.
const MOVEMENT_KEY = /^[-0-9A-Za-z_]{1,128}$/;

/**
 * Pure. The stored association as {type: 'none'}, {type, key} or null
 * (not determined, or nothing that could name a movement).
 */
function associationOf(stored) {
  if (!isPlainObject(stored)) {
    return null;
  }
  const { type, key } = stored;
  if (type === 'none') {
    return { type: 'none' };
  }
  if (!MOVEMENT_TYPES.includes(type) || typeof key !== 'string' || !MOVEMENT_KEY.test(key)) {
    return null;
  }
  return { type, key };
}

/** The associated movement ({type, key}) the stored value names, or null. */
function associatedRefOf(stored) {
  const association = associationOf(stored);
  return association !== null && association.type !== 'none' ? association : null;
}

/** The lookup key of a movement ({type, key}) in maps by movement. */
const refId = ref => `${ref.type}/${ref.key}`;

/**
 * Pure. The `associatedMovement` of a listed movement for a caller, or null
 * to leave the field out. stored: the movement's /movementAssociations
 * entry; reader: {all} as readAccess returns it; email: the caller's
 * e-mail or null; owners: Map of refId -> createdBy of the movements the
 * caller could read (absent: not readable or unknown).
 */
function associatedMovementView(stored, { reader, email, owners }) {
  const association = associationOf(stored);
  if (association === null || association.type === 'none') {
    return association;
  }
  const readable = reader.all === true
    || isOwnMovement({ createdBy: owners ? owners.get(refId(association)) : undefined }, email);
  return readable ? association : { type: association.type };
}

module.exports = { associationOf, associatedRefOf, associatedMovementView, refId };
