'use strict';

const { onRequest: v2OnRequest } = require('firebase-functions/v2/https');
const { getAuth } = require('firebase-admin/auth');
const cors = require('cors')({
  origin: true,
});

const modes = require('./modes');
const requestHelper = require('./util/requestHelper');
const errors = require('./util/errors');
const { AUTH_MODES, configuredAuthMode } = require('../api/http/authMode');

// The guest, kiosk and static sign-ins of the web app. How they sign in
// follows the project config's firebaseAuth (api/http/authMode.js),
// decided once when the function loads:
//  - Firebase Authentication (the default): a custom token of the mode's
//    uid, {token} ({token: null} for a wrong token), as always;
//  - firebaseAuth: false: guest and kiosk instance sessions, static
//    refused (sessionSignIn.js); Firebase Authentication is never called.

const sendToken = (res, token) => {
  res.send({
    token: token
  })
};

const createAndSendToken = (req, res, uid) => {
  return getAuth().createCustomToken(uid)
    .then(customToken => {
      sendToken(res, customToken)
    });
};

const onRequest = (allowed, handler) =>
  v2OnRequest({ region: 'europe-west1' }, (req, res) =>
    cors(req, res, () => {
      if (allowed.includes(req.method)) {
        return handler(req, res);
      } else if (req.method === 'OPTIONS') {
        res.send();
      } else {
        res.status(405).send();
      }
    })
  );

const firebaseSignIn = (req, res) => {
  try {
    const mode = requestHelper.requireBodyProperty(req, 'mode');
    const handler = modes[mode];
    if (!handler) {
      const availableModes = Object.keys(modes).join(', ');
      throw new errors.ClientError('Invalid mode "' + mode + '" given. Available modes: ' + availableModes + '.');
    }

    // A check that fails (the database cannot be read) is answered 500;
    // it used to leave the request without an answer.
    return handler(req, res).then((uid) => {
      if (uid) {
        return createAndSendToken(req, res, uid);
      } else {
        sendToken(res, null)
      }
    }, (err) => {
      errors.sendServerError(res, 'Failed to execute authentication', err);
    });
  } catch (err) {
    if (err instanceof errors.ClientError) {
      errors.sendClientError(res, err.message);
    } else {
      errors.sendServerError(res, 'Failed to execute authentication', err);
    }
  }
};

function sessionSignIn() {
  const { createSessionAuthHandler } = require('./sessionSignIn');
  const { createInstanceSessions } = require('../sessions');
  return createSessionAuthHandler({ modes, issue: createInstanceSessions().issue });
}

const authMode = configuredAuthMode();

module.exports = onRequest(['POST'], authMode === AUTH_MODES.SESSION ? sessionSignIn() : firebaseSignIn);
