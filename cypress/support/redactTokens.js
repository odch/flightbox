// Firebase ID tokens and custom tokens are JSON Web Tokens: three base64url
// parts separated by dots, the first one starting with `eyJ` (`{"`).
const TOKEN = /eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g;

// The text with every token in it replaced by a placeholder. Anything that
// is not a string comes back unchanged.
export const redactTokens = text => (
  typeof text === 'string' ? text.replace(TOKEN, '<token>') : text
);

// Removes the tokens from the message and the stack of a failing test's
// error, in place. cy.request prints the full URL of a request that failed
// at the network level (DNS, TLS, timeout), and the URL of a request to the
// database carries the ID token; Cypress shows that message in the run's
// output and in the screenshot of the failure.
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
