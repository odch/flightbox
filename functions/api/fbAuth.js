const { getAuth } = require('firebase-admin/auth')
const { getDatabase } = require('firebase-admin/database')
const { hasReadAccess } = require('../settings/adapters/rtdbReadAccessStore')
const { AUTH_MODES, requireAuthMode, configuredAuthMode } = require('./http/authMode')
const { loggableUid } = require('./sessionIdentity')
const { authenticateSession } = require('./http/sessionAuthentication')
const { createRtdbSessionStore } = require('../sessions/adapters/rtdbSessionStore')

// The token of an `Authorization: Bearer <token>` header (the scheme
// exactly 'Bearer'), or null after answering 401 Unauthorized.
function bearerOrRefuse(req, res) {
  const authHeader = req.headers.authorization

  if (!authHeader) {
    console.info(
      "Authorization header missing in request, returning 401 Unauthorized"
    )
    res.status(401).send('Unauthorized')
    return null
  }

  const [type, token] = authHeader.split(' ')

  if (type !== 'Bearer') {
    console.info(
      "Authorization header not of type 'Bearer', returning 401 Unauthorized"
    )
    res.status(401).send('Unauthorized')
    return null
  }
  return token
}

// The legacy middlewares of the customs, API key, report, movement
// detection and PPR routes. They leave the caller on the request:
// fbUserId, fbUserEmail, fbUserEmailVerified and fbSignInProvider.
//
// How they authenticate follows the switch firebaseAuth (http/authMode.js):
//  - 'firebase' (the default): the caller's Firebase ID token;
//  - 'session' (firebaseAuth: false): a session token of this instance
//    (functions/sessions), never Firebase Authentication. A personal
//    session is fbUserId = the e-mail key of its verified address
//    (sessionIdentity.js), fbUserEmail = the address,
//    fbUserEmailVerified = true; guest and kiosk keep their fixed uids,
//    without an address. fbSignInProvider is 'session' (the instance's
//    own sign-ins, as 'custom' is for the Firebase custom tokens).
//
// createFbAuth makes them for `authMode` (required; functions/api/index.js
// decides it once from the project config and hands the middlewares to
// the routes) and returns them with that mode. The module's own exports
// are a shim for code not given the composition's middlewares: made on
// first use with the project config's mode.
function createFbAuth({
  auth = getAuth,
  db = getDatabase,
  authMode,
  sessions = createRtdbSessionStore({ db }),
  now = Date.now,
} = {}) {
  requireAuthMode(authMode, 'createFbAuth')

  const firebaseAuth = async (req, res, next) => {
    const idToken = bearerOrRefuse(req, res)
    if (idToken === null) {
      return
    }

    try {
      // Pass checkRevoked=true so revoked sessions and disabled accounts are
      // rejected immediately (matches the WebAuthn path in webauthnHelpers.js),
      // rather than remaining valid until the ID token expires.
      const decodedToken = await auth().verifyIdToken(idToken, true);
      const uid = decodedToken.uid;
      console.log('Authenticated user:', uid);

      req.fbUserId = uid
      req.fbUserEmail = decodedToken.email
      // Whether Firebase knows the address as proven (a sign-in with an e-mail
      // code proves it); the list of logins with read access counts only those
      req.fbUserEmailVerified = decodedToken.email_verified === true
      // How the session was started, e.g. 'custom' for the app's own tokens
      // (all of its logins) or 'password'
      req.fbSignInProvider = decodedToken.firebase ? decodedToken.firebase.sign_in_provider : undefined
      return next()

    } catch (error) {
      console.error('Error verifying token:', error);
      res.status(401).send('Unauthorized');
    }
  }

  // Session mode. A refused token is answered 401 with WWW-Authenticate;
  // a session store that cannot be read 500, as an outage is no sign-out.
  // The logs name neither the token, its session key nor the address.
  const sessionAuth = async (req, res, next) => {
    const token = bearerOrRefuse(req, res)
    if (token === null) {
      return
    }

    const onWarning = (error) => console.warn('Session not updated:', error)
    let identity
    try {
      const result = await authenticateSession({ sessions, now, token, onWarning })
      if (result.rejected) {
        const reason = result.rejected.replace(/-/g, ' ')
        console.info(`Session token rejected (${reason}), returning 401 Unauthorized`)
        res.set('WWW-Authenticate', 'Bearer')
        res.status(401).send('Unauthorized')
        return
      }
      identity = result.identity
    } catch (error) {
      // A loggableStoreError, without session keys
      console.error('Error verifying session:', error.message)
      res.status(500).send('Internal Server Error')
      return
    }

    console.log('Authenticated session:', identity.email ? loggableUid(identity.uid) : identity.uid)
    req.fbUserId = identity.uid
    req.fbUserEmail = identity.email || undefined
    req.fbUserEmailVerified = identity.emailVerified
    req.fbSignInProvider = 'session'
    return next()
  }

  const fbAuth = authMode === AUTH_MODES.SESSION ? sessionAuth : firebaseAuth

  const fbAdminAuth = async (req, res, next) => {
    await fbAuth(req, res, async () => {
      const uid = req.fbUserId;
      try {
        const snapshot = await db().ref(`/admins/${uid}`).once('value');
        const isAdmin = snapshot.val() === true;

        if (!isAdmin) {
          console.info(`User ${loggableUid(uid)} is not an admin. Returning 403 Forbidden.`);
          return res.status(403).send('Forbidden: Admins only');
        }

        next();
      } catch (error) {
        console.error('Error checking admin status:', error);
        return res.status(500).send('Internal Server Error');
      }
    });
  }

  // Shared-access sessions (guest / kiosk) authenticate with a fixed uid. Some
  // routes must stay off-limits to them — e.g. driving the trusted customs
  // integration — even though they are otherwise authenticated.
  const SHARED_SESSION_UIDS = ['guest', 'kiosk']

  const fbAuthExcludingShared = async (req, res, next) => {
    await fbAuth(req, res, () => {
      if (SHARED_SESSION_UIDS.includes(req.fbUserId)) {
        console.info(`Shared session '${req.fbUserId}' rejected on restricted route. Returning 403 Forbidden.`)
        return res.status(403).send('Forbidden: not available to shared sessions')
      }
      return next()
    })
  }

  // Admins, and the logins with read access (/settings/readAccess, kept by the
  // admins), e.g. to list all PPR requests without answering them. As the
  // movement domain's hasReadAccess: the list counts only for a verified
  // address, and never for the shared guest and kiosk sessions, whose address
  // may be anybody's.
  const fbAdminOrReadAccessAuth = async (req, res, next) => {
    await fbAuth(req, res, async () => {
      const uid = req.fbUserId
      try {
        const database = db()
        const snapshot = await database.ref(`/admins/${uid}`).once('value')
        if (snapshot.val() === true) {
          return next()
        }
        const listed = !SHARED_SESSION_UIDS.includes(uid)
          && req.fbUserEmailVerified === true
          && typeof req.fbUserEmail === 'string'
          && await hasReadAccess(database, req.fbUserEmail)
        if (!listed) {
          console.info(`User ${loggableUid(uid)} is neither an admin nor has read access. Returning 403 Forbidden.`)
          return res.status(403).send('Forbidden: Admins and logins with read access only')
        }
        return next()
      } catch (error) {
        console.error('Error checking admin status or read access:', error)
        return res.status(500).send('Internal Server Error')
      }
    })
  }

  return { authMode, fbAuth, fbAdminAuth, fbAuthExcludingShared, fbAdminOrReadAccessAuth }
}

// The shim: the middlewares of the project config's mode, made on first
// use (so loading this module reads no config).
let configured = null
const configuredFbAuth = () => {
  if (configured === null) {
    configured = createFbAuth({ authMode: configuredAuthMode() })
  }
  return configured
}
const shim = name => (req, res, next) => configuredFbAuth()[name](req, res, next)
const fbAuth = shim('fbAuth')
const fbAdminAuth = shim('fbAdminAuth')
const fbAuthExcludingShared = shim('fbAuthExcludingShared')
const fbAdminOrReadAccessAuth = shim('fbAdminOrReadAccessAuth')

module.exports = {
  createFbAuth,
  fbAuth,
  fbAdminAuth,
  fbAuthExcludingShared,
  fbAdminOrReadAccessAuth
}
