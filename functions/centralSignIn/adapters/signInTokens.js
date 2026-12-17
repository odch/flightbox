'use strict';

const { createLinkTokenVerifier, MAX_LIFETIME_SECONDS } = require('./linkTokens');

// Sign-in tokens of the pilot app ("Flightbox … öffnen", odch/flightbox-app):
// tokens of its link (linkTokens.js) for exactly this instance
// (aud = centralLogin.audience) with the scope `sign-in` alone. The API
// routes accept none of them (functions/api/http/loginTokens.js knows no
// `sign-in`), and this check accepts no other token of the login: not one
// with further scopes, nor one for another instance or the web client.

const SIGN_IN_SCOPE = 'sign-in';

/**
 * verify(token) → {sub, email, jti, exp} for a sign-in token of the pilot
 * app for this instance, or rejects with CentralSignInRejected (not such a
 * token, expired) or another error (the login's keys not reachable).
 */
function createSignInTokenVerifier({ issuer, jwksUri, audience, fetchImpl, now }) {
  return createLinkTokenVerifier({
    name: 'sign-in token',
    scope: SIGN_IN_SCOPE,
    issuer,
    jwksUri,
    audience,
    ...(fetchImpl ? { fetchImpl } : {}),
    ...(now ? { now } : {}),
  });
}

module.exports = { createSignInTokenVerifier, SIGN_IN_SCOPE, MAX_LIFETIME_SECONDS };
