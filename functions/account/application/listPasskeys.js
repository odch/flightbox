'use strict';

const { isRecordKey } = require('../domain/recordKey');
const { passkeysOf } = require('../domain/passkeys');
const { REASONS } = require('../domain/profile');

// Use case: the caller's own passkeys (GET /users/me/passkeys) for the
// passkey list of the profile page; registering and removing them stay
// with functions/auth.
//
// Port passkeyStore (adapters/rtdbPasskeyStore.js):
//   loadPasskeys(uid) -> the stored /webauthnCredentials/<uid> | null
//
// The shared guest and kiosk sessions have no passkeys of their own:
// refused without a read.

/**
 * Resolves with {ok: true, passkeys: [{credentialId, deviceName, createdAt,
 * lastUsedAt}]} or {ok: false, code, reason}; rejects when the store fails.
 */
async function listPasskeys({ actor, passkeyStore }) {
  if (actor.isGuest === true || actor.isKiosk === true) {
    return { ok: false, code: 'permission-denied', reason: REASONS.sharedSession };
  }
  if (!isRecordKey(actor.uid)) {
    return { ok: true, passkeys: [] };
  }
  return { ok: true, passkeys: passkeysOf(await passkeyStore.loadPasskeys(actor.uid)) };
}

module.exports = { listPasskeys };
