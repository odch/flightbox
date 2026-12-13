'use strict';

const { CentralSignInRejected } = require('../domain/errors');

// The login's token and userinfo endpoints (odch/flightbox-app,
// services/login: every endpoint under /oidc on the issuer's origin).
const TOKEN_PATH = '/oidc/token';
const USERINFO_PATH = '/oidc/me';
const FETCH_TIMEOUT_MS = 5000;

async function call(fetchImpl, url, init, what) {
  let response;
  try {
    response = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  } catch (e) {
    throw new Error(`${what} failed: ${e.name}: ${e.message}`);
  }
  let body = null;
  try {
    body = await response.json();
  } catch (e) {
    body = null;
  }
  return { status: response.status, body: body !== null && typeof body === 'object' ? body : {} };
}

/**
 * The web app's client at the login (a public client: no secret, the code
 * is bound to the web app's PKCE verifier):
 *  - redeemCode({code, codeVerifier}) → {idToken, accessToken, scope}, the
 *    scope being the access token's ('' when the response has none);
 *  - userinfo(accessToken) → the claims of /oidc/me.
 * A refusal by the login rejects with CentralSignInRejected (its OAuth
 * error code as the reason, never the code or a token); a login that does
 * not answer or answers otherwise rejects with a plain Error.
 */
function createLoginClient({ issuer, clientId, redirectUri, fetchImpl = (...args) => fetch(...args) }) {
  async function redeemCode({ code, codeVerifier }) {
    const { status, body } = await call(fetchImpl, `${issuer}${TOKEN_PATH}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
        client_id: clientId,
        code_verifier: codeVerifier,
      }).toString(),
    }, 'Token request');
    if (status === 400 || status === 401) {
      throw new CentralSignInRejected(`token request: ${typeof body.error === 'string' ? body.error : status}`);
    }
    if (status !== 200) {
      throw new Error(`Token request answered ${status}`);
    }
    if (typeof body.id_token !== 'string' || typeof body.access_token !== 'string') {
      throw new CentralSignInRejected('token response without ID or access token');
    }
    return {
      idToken: body.id_token,
      accessToken: body.access_token,
      scope: typeof body.scope === 'string' ? body.scope : '',
    };
  }

  async function userinfo(accessToken) {
    const { status, body } = await call(fetchImpl, `${issuer}${USERINFO_PATH}`, {
      headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
    }, 'Userinfo request');
    if (status === 401 || status === 403) {
      throw new CentralSignInRejected(`userinfo: ${status}`);
    }
    if (status !== 200) {
      throw new Error(`Userinfo request answered ${status}`);
    }
    return body;
  }

  return { redeemCode, userinfo };
}

module.exports = { createLoginClient, TOKEN_PATH, USERINFO_PATH };
