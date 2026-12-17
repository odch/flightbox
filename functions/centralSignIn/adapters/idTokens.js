'use strict';

const jwt = require('jsonwebtoken');
const { createKeySource } = require('../../api/http/loginTokens');
const { CentralSignInRejected } = require('../domain/errors');

// ID tokens of the login for this instance's web app: ES256 (the login's
// id_token_signed_response_alg), issued for the web client (aud), with the
// nonce the web app sent. The login issues them for an hour.
const ALGORITHMS = ['ES256'];
const CLOCK_TOLERANCE_SECONDS = 30;
const SUBJECT = /^[A-Za-z0-9-]{1,128}$/;

const reject = reason => {
  throw new CentralSignInRejected(`ID token: ${reason}`);
};

/**
 * verify(idToken, {nonce}) → {sub, email, email_verified} (the e-mail
 * claims as the token has them, undefined otherwise: the login puts them
 * in only when the access token is not for userinfo), or rejects with
 * CentralSignInRejected (bad token) or another error (the login's keys not
 * reachable).
 */
function createIdTokenVerifier({ issuer, jwksUri, clientId, fetchImpl = (...args) => fetch(...args), now = Date.now }) {
  const getKey = createKeySource({ jwksUri, fetchImpl, now });

  async function verify(idToken, { nonce }) {
    const decoded = jwt.decode(idToken, { complete: true });
    if (!decoded || !decoded.header || typeof decoded.payload !== 'object' || decoded.payload === null) {
      reject('malformed');
    }
    const { header } = decoded;
    if (!ALGORITHMS.includes(header.alg)) {
      reject('algorithm');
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
      payload = jwt.verify(idToken, key, {
        algorithms: ALGORITHMS,
        issuer,
        audience: clientId,
        clockTolerance: CLOCK_TOLERANCE_SECONDS,
      });
    } catch (error) {
      reject(error.name === 'TokenExpiredError' ? 'expired' : `invalid: ${error.message}`);
    }
    // No audience but this client (jwt.verify checked that it is one): as an
    // array only [clientId], with this client as the authorized party (azp).
    if (Array.isArray(payload.aud) && (payload.aud.length !== 1 || payload.azp !== clientId)) {
      reject('audience');
    }
    if (typeof payload.nonce !== 'string' || payload.nonce !== nonce) {
      reject('nonce');
    }
    if (typeof payload.sub !== 'string' || !SUBJECT.test(payload.sub)) {
      reject('subject');
    }
    return { sub: payload.sub, email: payload.email, email_verified: payload.email_verified };
  }

  return { verify };
}

module.exports = { createIdTokenVerifier };
