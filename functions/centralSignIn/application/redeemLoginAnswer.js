'use strict';

const { hasPilotProfileScope } = require('../domain/pilotProfileScope');

/**
 * Redeems the login's answer to the web app, `request` ({code,
 * codeVerifier, nonce}): the code with the PKCE verifier
 * (login.redeemCode), then checks the ID token (signature, issuer, this
 * client, nonce). Resolves {claims, accessToken, forProfile}: the ID
 * token's claims, and whether the access token is for the pilot app's
 * profile (pilot-profile:read), the claims then having the address.
 * Rejects with CentralSignInRejected when the login refuses the code or the
 * ID token does not hold, with another error when the login does not
 * answer.
 */
async function redeemLoginAnswer({ request, login, idTokens }) {
  const { idToken, accessToken, scope } = await login.redeemCode({
    code: request.code,
    codeVerifier: request.codeVerifier,
  });
  const claims = await idTokens.verify(idToken, { nonce: request.nonce });
  return { claims, accessToken, forProfile: hasPilotProfileScope(scope) };
}

module.exports = { redeemLoginAnswer };
