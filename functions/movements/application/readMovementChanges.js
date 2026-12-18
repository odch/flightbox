'use strict';

const { isSharedSession } = require('../domain/decideDelete');

// Use case: the change marker of the web app's movement list (GET
// /app/movements/version), which the app polls to know when to read its
// list again. Port changeMarker.read() -> version (number). Not for the
// shared guest and kiosk sessions, which have no list.

async function readMovementChanges({ changeMarker }, { actor }) {
  if (isSharedSession(actor)) {
    return { ok: false, code: 'permission-denied', reason: 'shared-session' };
  }
  return { ok: true, version: await changeMarker.read() };
}

module.exports = { readMovementChanges };
