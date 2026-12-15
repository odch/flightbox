'use strict';

// The sign-in tokens of the pilot app this instance took, by their jti
// (/centralSignInTokens/<jti> = {expiry}: the token's expiry in ms), so each
// signs in once only. Written by the api function alone (admin SDK; the
// rules give clients no access). An entry is kept until well after its
// token expired, then removed: an expired token is refused anyway.

const PATH = 'centralSignInTokens';
// Longer than the verifier's clock tolerance.
const KEEP_AFTER_EXPIRY_MS = 60 * 1000;
const REMOVE_AT_ONCE = 50;

/**
 * takeOnce(jti, expSeconds) → true the first time a jti is taken, false
 * ever after (a database transaction: of two at once, one wins).
 * removeExpired() removes entries long expired (some at a time).
 */
function createUsedSignInTokens({ db, now = Date.now }) {
  const tokens = () => db().ref(PATH);

  return {
    async takeOnce(jti, expSeconds) {
      const result = await tokens().child(jti).transaction(current => (
        current === null ? { expiry: expSeconds * 1000 } : undefined
      ), undefined, false);
      return result.committed === true;
    },

    async removeExpired() {
      const expired = await tokens().orderByChild('expiry').endAt(now() - KEEP_AFTER_EXPIRY_MS)
        .limitToFirst(REMOVE_AT_ONCE).once('value');
      const updates = {};
      expired.forEach(entry => {
        updates[entry.key] = null;
      });
      if (Object.keys(updates).length > 0) {
        await tokens().update(updates);
      }
    },
  };
}

module.exports = { createUsedSignInTokens, PATH, KEEP_AFTER_EXPIRY_MS };
