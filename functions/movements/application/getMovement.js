'use strict';

const { readAccess, ownsMovements, isCreatedBy } = require('../domain/readAccess');
const { isSharedSession } = require('../domain/decideDelete');
const { viewsOf } = require('./listMovements');

// Use case: one movement by its key for a caller with a token of the
// central login (GET /app/movements/<type>/<key>), as GET /app/movements
// would list it (listMovements.js): pilots get their own, admins and the
// logins with read access any, those of others without personal data, each
// with its associatedMovement. The pilot app opens a flight's page by the
// key of its movement and learns from it when the flight was. The web
// app's read (Firebase ID tokens) is getFullMovement.js.
//
// The movement is read by the server (Admin SDK), whoever created it; the
// database rules filter nothing, so this use case alone decides, exactly
// as the rules' item read decided while the API read as the caller: any
// movement for a caller who may see all (domain/readAccess.js), else only
// one created with exactly the caller's address (isCreatedBy), and only
// for a caller who can own movements (ownsMovements: where logins are
// personal a verified address). Guest and kiosk get none, as on the list:
// their sessions are shared.
//
// Repository port (adapters/rtdbMovementRepository.js), besides
// listMovements':
//   readMovement(type, key) -> the stored movement, whoever created it, or
//                              null (none, or no movement)

/**
 * type: 'departure' | 'arrival'; key: a valid movement key. Resolves with
 * {movement: view}, or null when there is none the caller may read (the
 * same answer, after the same reads, as for no movement at all, so a key
 * tells nothing about others' movements).
 */
async function getMovement({ repository, policy, actor, type, key }) {
  if (isSharedSession(actor)) {
    return null;
  }
  const reader = readAccess(actor, policy, await repository.loadReaderFacts(actor));
  if (!reader.all && !ownsMovements(actor, policy)) {
    return null;
  }
  const movement = await repository.readMovement(type, key);
  if (movement === null || (!reader.all && !isCreatedBy(movement, actor.email))) {
    return null;
  }
  const [view] = await viewsOf({ repository, policy, reader, actor, listed: [{ type, key, movement }] });
  return { movement: view };
}

module.exports = { getMovement };
