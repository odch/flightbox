'use strict';

// The pilot app's profile endpoint for Flightbox instances (odch/flightbox-
// app, GET <APP_URL>/flightbox/profile): the signed-in pilot's name, phone
// and aircraft, for the login's access token of the silent sign-in (scope
// pilot-profile:read).

const FETCH_TIMEOUT_MS = 5000;

/**
 * fetchProfile(accessToken) → the pilot app's profile of the token's pilot
 * (an object), or null when the pilot has none. Any other answer rejects
 * with an Error that names the status, never the token.
 */
function createAppProfiles({ profileUrl, fetchImpl = (...args) => fetch(...args) }) {
  async function fetchProfile(accessToken) {
    let response;
    try {
      response = await fetchImpl(profileUrl, {
        headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
    } catch (e) {
      throw new Error(`Profile request failed: ${e.name}`);
    }
    if (response.status !== 200) {
      throw new Error(`Profile request answered ${response.status}`);
    }
    let body;
    try {
      body = await response.json();
    } catch (e) {
      throw new Error('Profile request answered no JSON');
    }
    if (body === null || typeof body !== 'object' || !('profile' in body)) {
      throw new Error('Profile request answered no profile');
    }
    return body.profile !== null && typeof body.profile === 'object' ? body.profile : null;
  }

  return { fetchProfile };
}

module.exports = { createAppProfiles };
