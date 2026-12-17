'use strict';

const { createLinkTokenVerifier } = require('./linkTokens');

// Profile tokens of the pilot app ("Flightbox … öffnen", odch/flightbox-app):
// tokens of its link (linkTokens.js) for the pilot app's profile endpoint
// for Flightbox (aud = centralSignIn.profileUrl, the same the silent
// sign-in reads) with the scope `pilot-profile:read` alone. Good for
// nothing here but reading the pilot's profile there; the pilot app's
// endpoint checks it again. This check accepts no other token of the
// login: not the web client's own (no act), nor one with further scopes,
// nor one for another audience.

const PILOT_PROFILE_SCOPE = 'pilot-profile:read';

/**
 * verify(token) → {sub, email, jti, exp} for a profile token of the pilot
 * app's link, or rejects with CentralSignInRejected (not such a token,
 * expired) or another error (the login's keys not reachable).
 */
function createProfileTokenVerifier({ issuer, jwksUri, profileUrl, fetchImpl, now }) {
  return createLinkTokenVerifier({
    name: 'profile token',
    scope: PILOT_PROFILE_SCOPE,
    issuer,
    jwksUri,
    audience: profileUrl,
    ...(fetchImpl ? { fetchImpl } : {}),
    ...(now ? { now } : {}),
  });
}

module.exports = { createProfileTokenVerifier, PILOT_PROFILE_SCOPE };
