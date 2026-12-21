'use strict';

const { onValueWritten } = require('firebase-functions/v2/database');
const { logger } = require('firebase-functions/v2');
const { defineString } = require('firebase-functions/params');
const { getAuth } = require('firebase-admin/auth');
const { AUTH_MODES, configuredAuthMode } = require('../api/http/authMode');

const RTDB_INSTANCE = defineString('RTDB_INSTANCE');
const RTDB_REGION = defineString('RTDB_REGION', { default: 'europe-west1' });

const instanceOpt = `{{ params.${RTDB_INSTANCE.name} }}`;
const regionOpt = `{{ params.${RTDB_REGION.name} }}`;

// Kiosk and guest access use a fixed Firebase uid ('kiosk' / 'guest') and a
// shared access token stored in the database. Rotating that token stops it
// minting new sessions, but sessions already signed in keep working until their
// refresh token is revoked. Revoking on rotation is the whole point of rotating
// the token, so whenever the stored access token changes we revoke the fixed
// uid's refresh tokens; existing sessions then fail on their next (<=1h) token
// refresh.
//
// Where Firebase Authentication is off (firebaseAuth: false, see
// api/http/authMode.js configuredAuthMode; decided once when the module
// loads) the guest and kiosk sign-ins issue instance sessions of the
// kind 'guest' / 'kiosk' (functions/sessions) instead, each bound to the
// access token its sign-in checked: the rotation itself ends them all,
// as every verify compares that token with the current one. This
// trigger then removes the sessions of that kind from the store
// (revokeSessionsOfKind), as cleanup; Firebase Authentication is never
// called. Personal sessions and those of the other kind stay. A removal
// that does not finish fails the trigger (its error is logged); the
// sessions it left are refused all the same and expire within 7 days.

// Revokes what the shared sign-in `uid` ('guest' | 'kiosk') signed in,
// by the mode: Firebase refresh tokens, or the instance sessions of that
// kind (`createSessions()`: sessions/index.js createInstanceSessions,
// made only in session mode).
function sharedSessionRevoker(authMode, createSessions) {
  if (authMode !== AUTH_MODES.SESSION) {
    return async (uid) => {
      await getAuth().revokeRefreshTokens(uid);
      logger.info(`Access token for '${uid}' rotated; revoked existing refresh tokens.`);
    };
  }
  const sessions = createSessions();
  return async (uid) => {
    // The fixed uids are the session kinds
    const { removed } = await sessions.revokeKind(uid);
    logger.info(`Access token for '${uid}' rotated; revoked ${removed} instance session(s).`);
  };
}

const revoke = sharedSessionRevoker(configuredAuthMode(), () => {
  const { createInstanceSessions } = require('../sessions');
  return createInstanceSessions();
});

async function revokeIfTokenChanged(event, uid) {
  const before = event.data.before.val();
  const after = event.data.after.val();

  if (before === after) {
    logger.info(`Access token for '${uid}' unchanged; nothing to revoke.`);
    return;
  }

  await revoke(uid);
}

module.exports.revokeKioskSessionsOnTokenRotation = onValueWritten(
  { region: regionOpt, instance: instanceOpt, ref: '/settings/kioskAccessToken' },
  event => revokeIfTokenChanged(event, 'kiosk')
);

module.exports.revokeGuestSessionsOnTokenRotation = onValueWritten(
  { region: regionOpt, instance: instanceOpt, ref: '/settings/guestAccessToken' },
  event => revokeIfTokenChanged(event, 'guest')
);
