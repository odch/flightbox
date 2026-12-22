'use strict';

// The answer of every sign-in that issues an instance session
// (functions/sessions) where Firebase Authentication is off
// (firebaseAuth: false): the central sign-ins (functions/centralSignIn),
// the guest and kiosk sign-ins (functions/auth) and the Cypress test
// sign-in (auth/createTestEmailToken.js).
//
//   {sessionToken, expiresAt, absoluteExpiresAt, kind}   (times in ms)
//
// No `token` key, so a client of Firebase Authentication cannot take the
// session token for a custom token. Never cached: it carries the token.

/**
 * The answer body of `issued` ({token, session} of issueSession):
 * expiresAt is the current end (it moves out with every use),
 * absoluteExpiresAt the end no use extends.
 */
function sessionAnswerOf({ token, session }) {
  return {
    sessionToken: token,
    expiresAt: session.expiresAt,
    absoluteExpiresAt: session.absoluteExpiresAt,
    kind: session.kind,
  };
}

/** Sends sessionAnswerOf(issued), 200, Cache-Control: no-store. */
function sendSessionAnswer(res, issued) {
  res.set('Cache-Control', 'no-store');
  res.status(200).json(sessionAnswerOf(issued));
}

module.exports = { sessionAnswerOf, sendSessionAnswer };
