'use strict';

const {
  isExpired, isSharedKind, isCurrentGrant, needsTouch, touchOf, sessionViewOf,
} = require('../domain/session');
const { isWellFormedToken, sessionKeyOf } = require('../domain/sessionToken');

// Use case: the session a presented token stands for (the API's
// authentication under firebaseAuth: false, api/http/appAuth.js and
// api/fbAuth.js). Ports (../README.md, Ports): store (get, touch,
// remove, currentGrant), now, and onFailure(error), which hears of a
// failed best-effort write (the API logs it as a warning; without one it
// is dropped).

// onFailure must not turn a verified session into an error: what it
// throws is dropped.
function reportTo(onFailure, error) {
  try {
    onFailure(error);
  } catch (ignored) {
    // nothing to do: the failure was best effort already
  }
}

// A guest or kiosk session is live only while the access token of its
// kind is the one its sign-in checked (domain/session.js isCurrentGrant):
// a rotation ends them all at once, also those the revocation by kind
// did not reach or that a sign-in wrote after it. One read of the store
// (currentGrant) per verify of a shared session; a personal one needs
// none.
async function isLiveGrant(store, record) {
  if (!isSharedKind(record.kind)) {
    return true;
  }
  return isCurrentGrant(record, await store.currentGrant(record.kind));
}

/**
 * The view of the live session `token` stands for, or null: for a
 * malformed token (without reading the store), an unknown one, or one
 * whose session expired, whose record is malformed, or (guest, kiosk)
 * whose access token was rotated since its sign-in (that record is
 * removed, best effort). Writes the last use only every
 * TOUCH_INTERVAL_MS; a failing write still gives the session. Rejects
 * only when the store cannot be read: an outage is no sign-out.
 */
async function verifySession({ store, now, token, onFailure = () => {} }) {
  if (!isWellFormedToken(token)) {
    return null;
  }
  const key = sessionKeyOf(token);
  const record = await store.get(key);
  if (record === null || record === undefined) {
    return null;
  }
  const at = now();
  if (isExpired(record, at) || !(await isLiveGrant(store, record))) {
    try {
      await store.remove(key);
    } catch (error) {
      reportTo(onFailure, error);
    }
    return null;
  }
  if (!needsTouch(record, at)) {
    return sessionViewOf(record);
  }
  const touch = touchOf(record, at);
  try {
    await store.touch(key, touch);
    return sessionViewOf({ ...record, ...touch });
  } catch (error) {
    reportTo(onFailure, error);
    return sessionViewOf(record);
  }
}

module.exports = { verifySession };
