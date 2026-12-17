'use strict';

const { profileView } = require('../domain/profileView');

// Use case: the caller's own Flightbox profile (GET /app/profile), so the
// pilot app can take it over.
//
// Store port (functions/pilotApp/adapters/rtdbProfileStore.js):
//   appUserUidOf(actor) -> the app user whose profile is the caller's: the
//                          Firebase uid; for a caller of the central login
//                          the app user with the same verified e-mail, or
//                          null
//   loadProfile(uid)    -> the stored /profiles/<uid>, or null
//
// The shared guest and kiosk sessions have no profile of their own: refused.

/**
 * Resolves with {ok: true, profile} (profile null when there is none) or
 * {ok: false, code, reason}.
 */
async function getOwnProfile({ store, actor }) {
  if (actor.isGuest === true || actor.isKiosk === true) {
    return { ok: false, code: 'permission-denied', reason: 'shared-session' };
  }
  const uid = await store.appUserUidOf(actor);
  if (!uid) {
    return { ok: true, profile: null };
  }
  return { ok: true, profile: profileView(await store.loadProfile(uid)) };
}

module.exports = { getOwnProfile };
