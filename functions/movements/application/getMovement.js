'use strict';

const { isOwnMovement } = require('../domain/readView');
const { readAccess } = require('../domain/readAccess');
const { viewsOf } = require('./listMovements');

// Use case: one movement by its key for a caller with a token of the
// central login (GET /app/movements/<type>/<key>), as GET /app/movements
// would list it (listMovements.js): pilots get their own, admins and the
// logins with read access any, those of others without personal data, each
// with its associatedMovement. The pilot app opens a flight's page by the
// key of its movement and learns from it when the flight was. The web
// app's read (Firebase ID tokens) is getFullMovement.js.
//
// Repository port (adapters/rtdbMovementRepository.js), besides
// listMovements':
//   readMovement(type, key, caller) -> the stored movement, read as the
//                                      caller, or null (none, or the rules
//                                      deny it)

/**
 * type: 'departure' | 'arrival'; key: a valid movement key. Resolves with
 * {movement: view}, or null when there is none the caller may read (the
 * same answer as for no movement at all, so a key tells nothing about
 * others' movements).
 */
async function getMovement({ repository, policy, actor, type, key }) {
  const reader = readAccess(actor, policy, await repository.loadReaderFacts(actor));
  // Own movements are those created with the caller's e-mail; a caller
  // without one (guest, kiosk) has none.
  if (!reader.all && !actor.email) {
    return null;
  }
  const caller = { uid: reader.uid, email: actor.email, emailVerified: actor.emailVerified === true };
  const movement = await repository.readMovement(type, key, caller);
  // The rules already deny others' movements to a pilot; a second check
  // costs nothing.
  if (movement === null || (!reader.all && !isOwnMovement(movement, actor.email))) {
    return null;
  }
  const [view] = await viewsOf({ repository, policy, reader, actor, caller, listed: [{ type, key, movement }] });
  return { movement: view };
}

module.exports = { getMovement };
