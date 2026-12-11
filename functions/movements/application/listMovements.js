'use strict';

const { toReadView, isOwnMovement } = require('../domain/readView');
const { readAccess } = require('../domain/readAccess');
const { associatedRefOf, associatedMovementView, refId } = require('../domain/associatedMovementView');

// Use case: the movements of a period for a caller (GET /app/movements),
// for API clients such as the Open Digital MCP hub; the app reads the
// database directly.
//
// Repository port (functions/movements/adapters/rtdbMovementRepository.js):
//   loadReaderFacts(actor)    -> {appUid, admin, onReadAccessList}
//   listMovements(type, {fromMs, toMs, owner, limit},
//                 caller {uid, email, emailVerified})
//                             -> [[key, movement]], newest first
//   loadMovementAssociations([{type, key}], caller)
//                             -> Map refId -> stored /movementAssociations
//                                entry (absent: none stored or unread)
//   findMovementOwners([{type, key}], caller)
//                             -> Map refId -> createdBy, of those the
//                                caller may read (others left out)
//
// As in the app: pilots get their own movements; admins and the logins
// with read access (and everyone where access is shared) all of them, those
// of others without personal data (domain/readView.js). Each with its
// `associatedMovement` (domain/associatedMovementView.js): whether
// Flightbox paired it, and with which movement if the caller may read
// that one.

const MAX_PER_TYPE = 200;
const TYPES = Object.freeze(['departure', 'arrival']);

const timestampOf = (movement) => -movement.negativeTimestamp;

/**
 * from, to: ms since the epoch (from <= to); types: subset of TYPES.
 * Resolves with {movements: [view], truncated}, views sorted by dateTime.
 */
async function listMovements({ repository, policy, actor, fromMs, toMs, types = TYPES, limit = MAX_PER_TYPE }) {
  const reader = readAccess(actor, policy, await repository.loadReaderFacts(actor));
  // Without the right to see all, only movements created with the caller's
  // e-mail; a caller without one (guest, kiosk) has none.
  if (!reader.all && !actor.email) {
    return { movements: [], truncated: false };
  }
  const owner = reader.all ? null : actor.email;
  const caller = { uid: reader.uid, email: actor.email, emailVerified: actor.emailVerified === true };

  let truncated = false;
  const lists = await Promise.all(types.map(async (type) => {
    const entries = await repository.listMovements(type, { fromMs, toMs, owner, limit: limit + 1 }, caller);
    if (entries.length > limit) {
      truncated = true;
    }
    return entries
      .slice(0, limit)
      // The query bounds already do this; a second check costs nothing.
      .filter(([, movement]) => typeof movement.negativeTimestamp === 'number'
        && timestampOf(movement) >= fromMs && timestampOf(movement) <= toMs
        && (reader.all || isOwnMovement(movement, actor.email)))
      .map(([key, movement]) => ({ type, key, movement }));
  }));

  const listed = lists.flat();
  const associations = listed.length > 0
    ? await repository.loadMovementAssociations(listed.map(({ type, key }) => ({ type, key })), caller)
    : new Map();
  const owners = reader.all ? null : await associatedOwners(repository, listed, associations, caller);
  const movements = listed
    .map(({ type, key, movement }) => {
      const view = toReadView(type, key, movement, actor.email);
      const associatedMovement = associatedMovementView(
        associations.get(refId({ type, key })), { reader, email: actor.email, owners });
      return associatedMovement === null ? view : { ...view, associatedMovement };
    })
    .sort((a, b) => String(a.dateTime).localeCompare(String(b.dateTime)));
  return { movements, truncated };
}

// For a caller who may not see all: who created the associated movements
// of the listed ones. Those in the list are known (the caller's own); the
// others are read as the caller, one small read each (the repository
// bounds how many run at once). Those the caller may not read stay
// unknown, which the domain takes as not readable.
async function associatedOwners(repository, listed, associations, caller) {
  const owners = new Map(listed.map(({ type, key, movement }) => [refId({ type, key }), movement.createdBy]));
  const missing = new Map();
  associations.forEach(stored => {
    const ref = associatedRefOf(stored);
    if (ref !== null && !owners.has(refId(ref))) {
      missing.set(refId(ref), ref);
    }
  });
  if (missing.size > 0) {
    const found = await repository.findMovementOwners([...missing.values()], caller);
    found.forEach((createdBy, id) => owners.set(id, createdBy));
  }
  return owners;
}

module.exports = { listMovements, MAX_PER_TYPE, TYPES };
