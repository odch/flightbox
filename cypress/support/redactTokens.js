// Firebase ID tokens and custom tokens are JSON Web Tokens: three base64url
// parts separated by dots, the first one starting with `eyJ` (`{"`).
const JWT = /eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g;

// The credential of an Authorization header, whatever its form
// (cy.request lists the request headers of a request that failed on its
// status)
const BEARER = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi;

// A token in a JSON body, e.g. the sign-in's {"sessionToken": "..."} or the
// guest sign-in's {"token": "..."}, quoted or not as Cypress prints it
const TOKEN_FIELD = /(["']?(?:sessionToken|token)["']?\s*:\s*)(["'])[^"']*\2/g;

// A session token on its own (functions/sessions/domain/sessionToken.js):
// 43 base64url characters
const SESSION_TOKEN = /(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/g;

// The text with every token in it replaced by a placeholder. Anything that
// is not a string comes back unchanged.
export const redactTokens = text => (
  typeof text === 'string'
    ? text
      .replace(JWT, '<token>')
      .replace(BEARER, '$1<token>')
      .replace(TOKEN_FIELD, '$1$2<token>$2')
      .replace(SESSION_TOKEN, '<token>')
    : text
);

// Removes the tokens from the message and the stack of a failing test's
// error, in place. cy.request prints the full URL of a request that failed
// at the network level (DNS, TLS, timeout), and the URL of a request to the
// database carries the ID token; a request that failed on its status is
// printed with its headers and bodies, which carry session tokens. Cypress
// shows that message in the run's output and in the screenshot of the
// failure.
export const redactErrorTokens = error => {
  if (error && typeof error === 'object') {
    ['message', 'stack'].forEach(field => {
      if (typeof error[field] === 'string') {
        error[field] = redactTokens(error[field]);
      }
    });
  }
  return error;
};
