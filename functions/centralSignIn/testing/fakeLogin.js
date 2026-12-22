'use strict';

// Test helper (specs and test/rules only, never required by deployed
// code): the central login (odch/flightbox-app, services/login) as the
// sign-ins of functions/centralSignIn meet it, for one pilot. `fetchImpl`
// answers the login's keys (jwksUri), its token endpoint (/oidc/token:
// the code of `request`), userinfo (/oidc/me) and the pilot app's profile
// endpoint (profileUrl); any other URL resolves to null, for the caller
// to pass on. `signInToken()` makes a sign-in token of the pilot app
// ("Flightbox … öffnen"), each with a jti of its own. Only Node's own
// modules and jsonwebtoken: the emulator scripts of test/rules load it.
//
// `pilot` may be changed between calls: {sub, email, emailVerified}.
// `refuse = true` makes the token endpoint refuse the code (invalid_grant).
// `scope`: the access token's scope, 'pilot-profile:read' for the silent
// sign-in with the pilot app's profile.

const crypto = require('crypto');
const jwt = require('jsonwebtoken');

const SUB = '7f3c1a52-0d7e-4c43-9a55-2a1f1a0e8b11';
const CODE = 'Wq3l9lM0P0dJ7c3vXn1eYq8Hk2sT5uR4aB6cD8eF0gH';
const VERIFIER = 'v'.repeat(43);
const NONCE = 'n0nce-n0nce-n0nce';
const REQUEST = Object.freeze({ code: CODE, codeVerifier: VERIFIER, nonce: NONCE });
const ACCESS_TOKEN = 'login-access-token-0123456789';
const PROFILE_SCOPE = 'pilot-profile:read';

const APP_PROFILE = Object.freeze({
  givenName: 'Roland',
  familyName: 'Muster',
  phone: '+41 79 123 45 67',
  aircraft: [],
});

const jsonResponse = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

/**
 * `signInConfig`: the generated config's centralSignIn ({issuer, jwksUri,
 * clientId, redirectUri, profileUrl?}); `loginConfig`: its centralLogin
 * ({issuer, jwksUri, audience}), for the sign-in tokens.
 */
function createFakeLogin({ signInConfig, loginConfig }) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwks = { keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'ES256', use: 'sig' }] };
  const sign = (payload, typ) => jwt.sign(payload, privateKey, { algorithm: 'ES256', header: { typ, kid: 'k1', alg: 'ES256' } });

  const login = {
    pilot: { sub: SUB, email: 'Pilot@Example.com', emailVerified: true },
    refuse: false,
    scope: '',
    appProfile: APP_PROFILE,
    calls: [],
  };

  const emailClaims = () => ({ email: login.pilot.email, email_verified: login.pilot.emailVerified });

  function idToken() {
    const now = Math.floor(Date.now() / 1000);
    const withProfile = login.scope.split(' ').includes(PROFILE_SCOPE);
    return sign({
      iss: signInConfig.issuer,
      aud: signInConfig.clientId,
      sub: login.pilot.sub,
      nonce: NONCE,
      iat: now,
      exp: now + 3600,
      ...(withProfile ? emailClaims() : {}),
    }, 'JWT');
  }

  login.fetchImpl = async (resource, init = {}) => {
    const url = String(resource);
    if (url === signInConfig.jwksUri || (loginConfig && url === loginConfig.jwksUri)) {
      login.calls.push('jwks');
      return jsonResponse(200, jwks);
    }
    if (url === `${signInConfig.issuer}/oidc/token`) {
      login.calls.push('token');
      const form = Object.fromEntries(new URLSearchParams(String(init.body || '')));
      if (login.refuse || form.code !== CODE || form.code_verifier !== VERIFIER) {
        return jsonResponse(400, { error: 'invalid_grant' });
      }
      return jsonResponse(200, { id_token: idToken(), access_token: ACCESS_TOKEN, token_type: 'Bearer', scope: login.scope });
    }
    if (url === `${signInConfig.issuer}/oidc/me`) {
      login.calls.push('userinfo');
      return jsonResponse(200, { sub: login.pilot.sub, ...emailClaims() });
    }
    if (signInConfig.profileUrl && url === signInConfig.profileUrl) {
      login.calls.push('profile');
      return jsonResponse(200, { profile: login.appProfile });
    }
    return null;
  };

  login.signInToken = (claims = {}) => {
    const iat = Math.floor(Date.now() / 1000);
    return sign({
      iss: loginConfig.issuer,
      aud: loginConfig.audience,
      sub: login.pilot.sub,
      scope: 'sign-in',
      email: login.pilot.email,
      email_verified: login.pilot.emailVerified,
      jti: crypto.randomBytes(18).toString('base64url'),
      iat,
      exp: iat + 120,
      client_id: 'flightbox-app',
      act: { client_id: 'flightbox-app' },
      ...claims,
    }, 'at+jwt');
  };

  return login;
}

module.exports = { createFakeLogin, REQUEST, SUB, ACCESS_TOKEN, PROFILE_SCOPE, APP_PROFILE, jsonResponse };
