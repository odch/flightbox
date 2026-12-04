const { getAuth } = require('firebase-admin/auth')
const { getDatabase } = require('firebase-admin/database')
const { hasReadAccess } = require('../settings/adapters/rtdbReadAccessStore')

const fbAuth = async (req, res, next) => {
  const authHeader = req.headers.authorization

  if (!authHeader) {
    console.info(
      "Authorization header missing in request, returning 401 Unauthorized"
    )
    res.status(401).send('Unauthorized')
    return
  }

  const [type, idToken] = authHeader.split(' ')

  if (type !== 'Bearer') {
    console.info(
      "Authorization header not of type 'Bearer', returning 401 Unauthorized"
    )
    res.status(401).send('Unauthorized')
    return
  }

  try {
    // Pass checkRevoked=true so revoked sessions and disabled accounts are
    // rejected immediately (matches the WebAuthn path in webauthnHelpers.js),
    // rather than remaining valid until the ID token expires.
    const decodedToken = await getAuth().verifyIdToken(idToken, true);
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

const fbAdminAuth = async (req, res, next) => {
  await fbAuth(req, res, async () => {
    const uid = req.fbUserId;
    try {
      const snapshot = await getDatabase().ref(`/admins/${uid}`).once('value');
      const isAdmin = snapshot.val() === true;

      if (!isAdmin) {
        console.info(`User ${uid} is not an admin. Returning 403 Forbidden.`);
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
// database rules' HAS_READ_ACCESS: the list counts only for a verified
// address, and never for the shared guest and kiosk sessions, whose address
// may be anybody's.
const fbAdminOrReadAccessAuth = async (req, res, next) => {
  await fbAuth(req, res, async () => {
    const uid = req.fbUserId
    try {
      const database = getDatabase()
      const snapshot = await database.ref(`/admins/${uid}`).once('value')
      if (snapshot.val() === true) {
        return next()
      }
      const listed = !SHARED_SESSION_UIDS.includes(uid)
        && req.fbUserEmailVerified === true
        && typeof req.fbUserEmail === 'string'
        && await hasReadAccess(database, req.fbUserEmail)
      if (!listed) {
        console.info(`User ${uid} is neither an admin nor has read access. Returning 403 Forbidden.`)
        return res.status(403).send('Forbidden: Admins and logins with read access only')
      }
      return next()
    } catch (error) {
      console.error('Error checking admin status or read access:', error)
      return res.status(500).send('Internal Server Error')
    }
  })
}

module.exports = {
  fbAuth,
  fbAdminAuth,
  fbAuthExcludingShared,
  fbAdminOrReadAccessAuth
}
