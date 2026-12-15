'use strict';

const jwt = require('jsonwebtoken');
const { createKeySource } = require('../../api/http/loginTokens');
const { CentralSignInRejected } = require('../domain/errors');

// Sign-in tokens of the pilot app ("Flightbox … öffnen", odch/flightbox-app):
// access tokens the login issues to the pilot app by token exchange for
// exactly this instance (aud = centralLogin.audience) with the scope
// `sign-in` alone, for 2 minutes, with a jti (services/login,
// tokenExchange.js). Only the pilot app's own sign-in gets them, never an
// MCP client: the token names the pilot app acting for itself
// (act = {client_id} of its client_id, no nested act, which a token of an
// MCP client exchanged by the pilot app would carry). The API routes
// accept none of them (functions/api/http/loginTokens.js knows no
// `sign-in`), and this check accepts no other token of the login: not one
// with further scopes, nor one for another instance or the web client, nor
// one that lives longer than the login issues them.

const ALGORITHMS = ['ES256'];
const TOKEN_TYPES = new Set(['at+jwt', 'application/at+jwt']);
const SIGN_IN_SCOPE = 'sign-in';
// Google's clocks: a few seconds are plenty.
const CLOCK_TOLERANCE_SECONDS = 5;
// As the login issues them (SIGN_IN_TOKEN_TTL_SECONDS).
const MAX_LIFETIME_SECONDS = 2 * 60;
const SUBJECT = /^[A-Za-z0-9-]{1,128}$/;
// oidc-provider's token ids; also a valid database key.
const TOKEN_ID = /^[A-Za-z0-9_-]{16,128}$/;

const reject = reason => {
  throw new CentralSignInRejected(`sign-in token: ${reason}`);
};

/**
 * verify(token) → {sub, email, jti, exp} for a sign-in token of the pilot
 * app for this instance (above), or rejects with CentralSignInRejected (not
 * such a token, expired) or another error (the login's keys not reachable).
 * The e-mail as the token has it (verified by the login).
 */
function createSignInTokenVerifier({ issuer, jwksUri, audience, fetchImpl = (...args) => fetch(...args), now = Date.now }) {
  const getKey = createKeySource({ jwksUri, fetchImpl, now });

  async function verify(token) {
    const decoded = jwt.decode(token, { complete: true });
    if (!decoded || !decoded.header || typeof decoded.payload !== 'object' || decoded.payload === null) {
      reject('malformed');
    }
    const { header } = decoded;
    if (!ALGORITHMS.includes(header.alg)) {
      reject('algorithm');
    }
    if (typeof header.typ !== 'string' || !TOKEN_TYPES.has(header.typ.toLowerCase())) {
      reject('type');
    }
    if (typeof header.kid !== 'string' || header.kid === '') {
      reject('kid');
    }
    const key = await getKey(header.kid);
    if (!key) {
      reject('unknown key');
    }
    let payload;
    try {
      payload = jwt.verify(token, key, {
        algorithms: ALGORITHMS,
        issuer,
        audience,
        clockTolerance: CLOCK_TOLERANCE_SECONDS,
        clockTimestamp: Math.floor(now() / 1000),
      });
    } catch (error) {
      reject(error.name === 'TokenExpiredError' ? 'expired' : `invalid: ${error.message}`);
    }
    // For this instance alone (jwt.verify accepts it among others).
    if (payload.aud !== audience && !(Array.isArray(payload.aud) && payload.aud.length === 1 && payload.aud[0] === audience)) {
      reject('audience');
    }
    const nowSeconds = Math.floor(now() / 1000);
    if (!Number.isInteger(payload.exp) || !Number.isInteger(payload.iat)
      || payload.exp - payload.iat > MAX_LIFETIME_SECONDS
      || payload.iat > nowSeconds + CLOCK_TOLERANCE_SECONDS) {
      reject('lifetime');
    }
    if (payload.scope !== SIGN_IN_SCOPE) {
      reject('scope');
    }
    if (typeof payload.jti !== 'string' || !TOKEN_ID.test(payload.jti)) {
      reject('token id');
    }
    const { act } = payload;
    if (typeof payload.client_id !== 'string' || payload.client_id === ''
      || act === null || typeof act !== 'object' || Array.isArray(act)
      || act.client_id !== payload.client_id || act.act !== undefined) {
      reject('actor');
    }
    if (typeof payload.sub !== 'string' || !SUBJECT.test(payload.sub)) {
      reject('subject');
    }
    if (typeof payload.email !== 'string' || payload.email === '' || payload.email_verified !== true) {
      reject('no verified e-mail');
    }
    return { sub: payload.sub, email: payload.email, jti: payload.jti, exp: payload.exp };
  }

  return { verify };
}

module.exports = { createSignInTokenVerifier, SIGN_IN_SCOPE, MAX_LIFETIME_SECONDS };
