'use strict';

// What the web app sends after the login sent the pilot back
// (src/util/centralSignIn): the authorization code, the PKCE verifier it
// kept and the nonce it sent. Checked for shape only; the login decides
// whether they are valid.

// RFC 7636: 43 to 128 characters of [A-Za-z0-9-._~].
const CODE_VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;
// The login's codes and the web app's nonces are base64url strings.
const CODE = /^[A-Za-z0-9_-]{16,256}$/;
const NONCE = /^[A-Za-z0-9_-]{16,128}$/;

/**
 * Returns {code, codeVerifier, nonce} when `body` is a well-formed request,
 * else null.
 */
function signInRequestOf(body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    return null;
  }
  const { code, codeVerifier, nonce } = body;
  if (typeof code !== 'string' || !CODE.test(code)
    || typeof codeVerifier !== 'string' || !CODE_VERIFIER.test(codeVerifier)
    || typeof nonce !== 'string' || !NONCE.test(nonce)) {
    return null;
  }
  return { code, codeVerifier, nonce };
}

module.exports = { signInRequestOf };
