'use strict';

// The passkeys of a login as the app lists them (GET /users/me/passkeys).
// The stored credentials (/webauthnCredentials/<uid>/<credentialId>, written
// by functions/auth) also hold the public key, the counter, the transports
// and backup flags; none of these leaves.

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const timeOf = value => (typeof value === 'number' && Number.isFinite(value) ? value : null);

/**
 * Pure. The stored credentials of one login as
 * [{credentialId, deviceName, createdAt, lastUsedAt}] in the order of their
 * keys: deviceName a string or null, the times finite numbers (ms) or null.
 * Children that are no objects are skipped.
 */
function passkeysOf(stored) {
  if (!isObject(stored)) {
    return [];
  }
  return Object.keys(stored)
    .filter(credentialId => isObject(stored[credentialId]))
    .map(credentialId => {
      const credential = stored[credentialId];
      return {
        credentialId,
        deviceName: typeof credential.deviceName === 'string' ? credential.deviceName : null,
        createdAt: timeOf(credential.createdAt),
        lastUsedAt: timeOf(credential.lastUsedAt),
      };
    });
}

module.exports = { passkeysOf };
