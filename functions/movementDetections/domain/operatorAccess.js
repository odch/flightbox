'use strict';

// Who may use the operator check ("Abgleich"): an admin (`/admins/<uid>`)
// of a personal Firebase login whose login has the operator check turned on
// (`/logins/<uid>/movementDetectionVisible`), exactly as the database rule
// of the detection day allowed before the reads moved to the API. Shared
// sessions (guest, kiosk) never pass, even when listed in /admins. Plain
// values only; the use cases read the flag and ask here.

const REASONS = Object.freeze({
  adminRequired: 'admin-required',
  sharedSession: 'shared-session',
  notVisible: 'movement-detection-not-visible',
});

// null when the actor may go on to the flag check, else the reason. Actors
// of the central login (with `scopes`) are never admins.
function operatorRefusal(actor) {
  if (!actor || actor.isAdmin !== true || Array.isArray(actor.scopes)) {
    return REASONS.adminRequired;
  }
  if (actor.isGuest === true || actor.isKiosk === true) {
    return REASONS.sharedSession;
  }
  return null;
}

// Only a stored `true` turns the operator check on.
const visibilityRefusal = flag => (flag === true ? null : REASONS.notVisible);

module.exports = { REASONS, operatorRefusal, visibilityRefusal };
