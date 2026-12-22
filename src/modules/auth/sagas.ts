import {all, call, cancel, delay, fork, join, put, race, select, take, takeEvery, takeLeading} from 'redux-saga/effects'
import * as actions from './actions';
import {loadCredentialsToken, loadGuestToken, loadKioskToken} from '../../util/auth';
import createChannel from '../../util/createChannel';
import {
  authenticate as fbAuth,
  requestSignInCode as fbRequestSignInCode,
  verifyOtpCode as fbVerifyOtpCode,
  unauth as fbUnauth,
  watchAuthState,
  getIdToken,
  currentUid
} from '../../util/firebase';
import * as remote from './remote';
import {SessionFlags} from './remote';
import {
  registerPasskey as fbRegisterPasskey,
  authenticateWithPasskey as fbAuthenticateWithPasskey,
  removePasskey as fbRemovePasskey,
  isEmailNotVerifiedError,
} from '../../util/webauthn';
import {error as logError} from '../../util/log';
import {getKioskAuthQueryToken} from '../../util/getAuthQueryToken'
import {
  allowCentralSignIn,
  askCentralSignIn,
  askForCentralProfile,
  CentralSignInCode,
  CentralSignInResult,
  exchangeCentralSignInCode,
  isRememberedAccount,
  redeemCentralSignInToken,
  rememberSignedInAccount,
  shouldAskForCentralProfile,
  shouldStartCentralSignIn,
  startCentralSignIn,
  takeCentralProfileCallback,
  takeCentralSignInCallback,
  linkTokenEmail,
  takeCentralSignInToken,
  takeOverCentralProfile,
  turnOffCentralSignIn,
  centralLoginOnly
} from '../../util/centralSignIn'
import {needsEmailConfirmation} from '../../util/emailConfirmation'
import {updateEmail} from '../ui/loginPage/actions'
import {scrubAuthParamsFromUrl} from '../../util/scrubAuthParams'
import i18n from '../../i18n'

// The flags of a login without record, and of every session whose flags
// cannot be loaded
export const DEFAULT_SESSION_FLAGS: SessionFlags = Object.freeze({
  admin: false,
  readAccess: false,
  links: true,
  hintsDismissable: true,
  movementDetectionVisible: false,
});

// The flags of the kiosk when its own cannot be loaded: its login record
// hides the menu with the sign-out (links: false), so a failed or slow
// request must not let a passer-by sign the public terminal out. Every
// other session keeps the defaults.
const KIOSK_FALLBACK_FLAGS: SessionFlags = Object.freeze({...DEFAULT_SESSION_FLAGS, links: false});

const fallbackFlagsOf = (uid: string): SessionFlags =>
  uid === 'kiosk' ? KIOSK_FALLBACK_FLAGS : DEFAULT_SESSION_FLAGS;

/**
 * The session flags of `uid` from the API (GET /users/me/session): the UI
 * admin flag, links, hints and detections of its login record, and whether
 * its login has read access to all movements. Any failure, the timeout of
 * the request included, gives the defaults (for the kiosk without links)
 * and is logged.
 */
export async function loadSessionFlags(uid: string): Promise<SessionFlags | null> {
  // The flags of `uid`, or null when another sign-in or a sign-out overtook
  // its event: the flags of one user never go into another's authData.
  if (currentUid() !== uid) {
    return null;
  }
  let flags: SessionFlags;
  try {
    // getIdToken() takes the current user synchronously, right after the check
    flags = await remote.loadSession(await getIdToken());
  } catch (e) {
    logError('Failed to load the session', e);
    flags = fallbackFlagsOf(uid);
  }
  return currentUid() === uid ? flags : null;
}

export function* doUsernamePasswordAuthentication(action: any) {
  try {
    yield put(actions.setSubmitting());
    const { username, password } = action.payload;
    if (isNotEmptyString(username) && isNotEmptyString(password)) {
      const credentials = {username, password};
      const credentialsToken = yield call(loadCredentialsToken, credentials);
      if (credentialsToken) {
        yield put(actions.requestFirebaseAuthentication(
          credentialsToken,
          actions.usernamePasswordAuthenticationFailure()
        ));
      } else {
        yield put(actions.usernamePasswordAuthenticationFailure());
      }
    } else {
      yield put(actions.usernamePasswordAuthenticationFailure());
    }
  } catch(e) {
    logError('Failed to execute credentials authentication', e);
    yield put(actions.usernamePasswordAuthenticationFailure());
  }
}

export function* sendAuthenticationEmail(action: any) {
  try {
    yield put(actions.setSubmitting());
    const { email, local } = action.payload;

    if (isNotEmptyString(email)) {
      window.localStorage.setItem('isLocalSignIn', String(local));

      const airportName = __CONF__.aerodrome.name;
      const theme = require(`../../../theme/${__CONF__.theme}`);

      yield call(fbRequestSignInCode, email, airportName, theme.colors.main, i18n.language);

      yield put(actions.sendAuthenticationEmailSuccess());
    }
  } catch(e: any) {
    logError('Failed to send authentication email', e);
    // A 429 means the per-email rate limit (cooldown / hourly cap) was hit;
    // surface a distinct "too many requests" message (with the retry time)
    // instead of "Login failed".
    const rateLimited = !!(e && e.status === 429);
    yield put(actions.sendAuthenticationEmailFailure(rateLimited, rateLimited ? e.retryAfterSeconds : undefined));
  }
}

export function* doVerifyOtpCode(action: any) {
  try {
    yield put(actions.setSubmitting());
    const { email, code } = action.payload;
    const token = yield call(fbVerifyOtpCode, email, code);
    yield put(actions.requestFirebaseAuthentication(token, actions.otpVerificationFailure()));
  } catch(e) {
    logError('Failed to verify OTP code', e);
    yield put(actions.otpVerificationFailure());
  }
}

export function* doGuestTokenAuthentication(action: any) {
  try {
    const queryToken = action.payload.token
    const guestToken = yield call(loadGuestToken, queryToken);
    if (guestToken) {
      yield put(actions.requestFirebaseAuthentication(
        guestToken,
        actions.guestTokenAuthenticationFailure(),
        true // shared device: use non-persistent session
      ));
      // Remove the guest access token from the URL now that it has been used.
      yield call(scrubAuthParamsFromUrl);
    } else {
      yield put(actions.guestTokenAuthenticationFailure());
    }
  } catch (e) {
    logError('Login with guest token failed', e)
    yield put(actions.guestTokenAuthenticationFailure())
  }
}

export function* doKioskTokenAuthentication(action: any) {
  try {
    const queryToken = action.payload.token
    const kioskToken = yield call(loadKioskToken, queryToken);
    if (kioskToken) {
      yield put(actions.requestFirebaseAuthentication(
        kioskToken,
        actions.kioskTokenAuthenticationFailure(),
        true // shared device: use non-persistent session
      ));
      // Remove the kiosk access token from the URL now that it has been used.
      yield call(scrubAuthParamsFromUrl);
    } else {
      yield put(actions.kioskTokenAuthenticationFailure());
    }
  } catch (e) {
    logError('Login with kiosk token failed', e)
    yield put(actions.kioskTokenAuthenticationFailure())
  }
}

// Signs in with the token of a sign-in's answer through util/firebase.ts:
// Firebase Authentication, or in session mode (firebaseAuth: false) the
// instance's session, which the server must know.
export function* doFirebaseAuthentication(action: any) {
  const shared = !!action.payload.shared;
  try {
    yield call(fbAuth, action.payload.token, shared);
  } catch (e) {
    logError('Firebase authentication failed', e);
    yield put(action.payload.failureAction);
    return;
  }
  // A personal sign-in (not the shared guest and kiosk sessions): the
  // silent sign-in may run again after a sign-out. Here and not on every
  // authentication event: a tab restoring its session while another one
  // signs out would allow it again and undo the sign-out.
  if (!shared) {
    yield call(allowCentralSignIn);
  }
}

export const authDataSelector = (state: any) => state.auth && state.auth.data;
// Whether the page shows more than its loading state
export const initializedSelector = (state: any) => Boolean(state.auth) && state.auth.initialized === true;

export function* doLoginWithPasskey(action: any) {
  try {
    const email = action.payload && action.payload.email;
    window.localStorage.setItem('isLocalSignIn', 'true');
    const token = yield call(fbAuthenticateWithPasskey, email);
    yield put(actions.requestFirebaseAuthentication(token, actions.loginWithPasskeyFailure()));
  } catch (e) {
    logError('Passkey login failed', e);
    yield put(actions.loginWithPasskeyFailure(isEmailNotVerifiedError(e)));
  }
}

export function* doRegisterPasskey() {
  try {
    yield call(fbRegisterPasskey);
    yield put(actions.registerPasskeySuccess());
    yield put(actions.loadPasskeys());
  } catch (e) {
    logError('Passkey registration failed', e);
    const message = e && (e as Error).message ? (e as Error).message : undefined;
    yield put(actions.registerPasskeyFailure(message));
  }
}

export function* doLoadPasskeys() {
  try {
    const authData = yield select(authDataSelector);
    // The shared guest and kiosk sessions have no passkeys of their own
    if (!authData || !authData.uid || authData.guest || authData.kiosk) {
      yield put(actions.loadPasskeysSuccess([]));
      return;
    }
    const token = yield call(getIdToken);
    const passkeys = yield call(remote.loadPasskeys, token);
    yield put(actions.loadPasskeysSuccess(passkeys));
  } catch (e) {
    logError('Failed to load passkeys', e);
    yield put(actions.loadPasskeysSuccess([]));
  }
}

export function* doRemovePasskey(action: any) {
  const { credentialId } = action.payload;
  try {
    yield call(fbRemovePasskey, credentialId);
    yield put(actions.removePasskeySuccess(credentialId));
  } catch (e) {
    logError('Failed to remove passkey', e);
    const message = e && (e as Error).message ? (e as Error).message : undefined;
    yield put(actions.removePasskeyFailure(credentialId, message));
  }
}

const signedOut = (action: any) =>
  action.type === actions.FIREBASE_AUTHENTICATION_EVENT && !action.payload.authData;

export function* waitForSignOut() {
  yield take(signedOut);
}

/**
 * The notice of a session whose address is not verified where logins are
 * personal (util/emailConfirmation): signs the pilot out and sends a code
 * to the session's own address, so that the login page asks for it; the
 * code sign-in verifies the address. Where the central login is the only
 * one, its sign-in verifies it instead. Only the pilot's own personal
 * session, on their request; never a shared one.
 */
export function* doConfirmEmailWithCode() {
  const authData = yield select(authDataSelector);
  if (!needsEmailConfirmation(authData)) {
    return;
  }
  const email = authData.email;
  const central = yield call(centralLoginOnly);
  // Started before the sign-out: its event resets the login page
  const signOut = yield fork(waitForSignOut);
  try {
    if (!central) {
      // No silent sign-in through the central login while the login page
      // waits for the code; the code sign-in allows it again.
      yield call(turnOffCentralSignIn);
    }
    yield call(fbUnauth);
  } catch (e) {
    logError('Sign-out to confirm the address failed', e);
    yield cancel(signOut);
    return;
  }
  yield join(signOut);
  if (central) {
    return;
  }
  yield put(updateEmail(email));
  yield call(sendAuthenticationEmail, actions.sendAuthenticationEmail(email, authData.local === true));
}

/**
 * One confirmation at a time: the notice stays clickable until the
 * sign-out event arrives, and a second click in that time would request a
 * second code, which the cooldown of the sign-in codes refuses; that
 * failure would hide the form for the code the pilot already has.
 */
export function* watchConfirmEmailWithCode() {
  yield takeLeading(actions.CONFIRM_EMAIL_WITH_CODE, doConfirmEmailWithCode);
}

export function* doLogout() {
  // Signed out on purpose: no silent sign-in through the central login
  // until the next personal sign-in here.
  yield call(turnOffCentralSignIn);
  yield call(fbUnauth);
  window.location.href = '/'
}

// The login's answers for a visitor not signed in there (prompt=none) or
// who cancelled there: the login page, without a failure.
const NOT_SIGNED_IN_ERRORS = [
  'login_required',
  'interaction_required',
  'consent_required',
  'account_selection_required',
  'access_denied',
];

/**
 * The login's answer to the silent sign-in (util/centralSignIn): redeems its
 * code for a session (Firebase, or the instance's own in session mode; not
 * on-site: no card terminal). Without a code the login page shows as
 * before; when anything else fails, too, with the failure (shown where the
 * central login is the only one).
 */
export function* doCompleteCentralSignIn(result: CentralSignInResult) {
  if (!('code' in result)) {
    yield put(NOT_SIGNED_IN_ERRORS.includes(result.error)
      ? actions.markAuthenticationInitialized()
      : actions.centralSignInFailure());
    return;
  }
  try {
    window.localStorage.setItem('isLocalSignIn', 'false');
    const token = yield call(exchangeCentralSignInCode, result);
    yield put(actions.requestFirebaseAuthentication(token, actions.centralSignInFailure()));
  } catch (e) {
    logError('Central sign-in failed', e);
    yield put(actions.centralSignInFailure());
  }
}

/**
 * The login page's button where the central login is the only one
 * (util/centralSignIn, centralLoginOnly): leaves the page for the login,
 * which sends the visitor back signed in.
 */
export function* doRequestCentralSignIn() {
  try {
    yield call(askCentralSignIn);
  } catch (e) {
    logError('Central sign-in could not start', e);
    yield put(actions.centralSignInFailure());
  }
}

/**
 * The pilot app's sign-in token (util/centralSignIn): redeems it for a
 * session, as doCompleteCentralSignIn (not on-site). Whether it got a token
 * to sign in with; false when the function refused it or could not be
 * reached.
 */
export function* doSignInWithCentralToken(signInToken: string) {
  try {
    const token = yield call(redeemCentralSignInToken, signInToken);
    window.localStorage.setItem('isLocalSignIn', 'false');
    yield put(actions.requestFirebaseAuthentication(token, actions.markAuthenticationInitialized()));
    return true;
  } catch (e) {
    logError('Sign-in with the pilot app\'s token failed', e);
    return false;
  }
}

// A session came up meanwhile, e.g. signed in in another tab.
const signedInMeanwhile = (action: any) =>
  action.type === actions.FIREBASE_AUTHENTICATION_EVENT && !!action.payload.authData;

/**
 * The pilot app's sign-in token (util/centralSignIn): signs in at once when
 * this browser last signed in here with the token's account; else asks the
 * visitor first to continue as its address, as a link with someone else's
 * token would sign them in to that account. Whether the visitor is dealt
 * with: signed in, declined (then the login page shows) or signed in
 * meanwhile; false when the token holds no address or the function refused
 * it.
 */
export function* signInWithCentralToken(signInToken: string) {
  const email = yield call(linkTokenEmail, signInToken);
  if (!email) {
    return false;
  }
  if (!(yield call(isRememberedAccount, email))) {
    yield put(actions.askCentralSignInConfirmation(email));
    const answer = yield race({
      confirmed: take(actions.CONFIRM_CENTRAL_SIGN_IN),
      declined: take(actions.DECLINE_CENTRAL_SIGN_IN),
      signedIn: take(signedInMeanwhile),
    });
    if (answer.declined) {
      yield put(actions.markAuthenticationInitialized());
      return true;
    }
    if (!answer.confirmed) {
      return true;
    }
  }
  return yield call(doSignInWithCentralToken, signInToken);
}

/**
 * No session here: the login's answer if the page is one, else the pilot
 * app's sign-in token if the page was opened with one, else (or when that
 * fails) the silent sign-in once per tab where it applies, else the login
 * page.
 */
export function* signInWithoutSession() {
  const result = yield call(takeCentralSignInCallback);
  if (result) {
    yield call(doCompleteCentralSignIn, result);
    return;
  }
  const signInToken = yield call(takeCentralSignInToken);
  if (signInToken && (yield call(signInWithCentralToken, signInToken))) {
    return;
  }
  if (yield call(shouldStartCentralSignIn)) {
    try {
      // Leaves the page; the login sends the visitor back.
      yield call(startCentralSignIn);
      return;
    } catch (e) {
      logError('Central sign-in could not start', e);
    }
  }
  yield put(actions.markAuthenticationInitialized());
}

// The start of the page waits at most this long for the pilot app's
// profile. It takes a second or two, longer the first time, when the pilot
// app makes it of the pilot's profiles at the aerodromes.
export const CENTRAL_PROFILE_TIMEOUT_MS = 15000;

export function* takeOverAnsweredProfile(code: CentralSignInCode) {
  const idToken = yield call(getIdToken);
  yield call(takeOverCentralProfile, idToken, code);
}

/**
 * A pilot signed in here whose profile is empty, before the page shows
 * anything (util/centralSignIn askForCentralProfile): asks the login for
 * the pilot app's profile, which leaves the page, or takes it over when the
 * page is the login's answer. Whether it leaves. A failure is logged only,
 * and the page starts with the profile as it is; the function, when it was
 * not waited for, still takes the profile over only if it is empty by then.
 */
export function* bringCentralProfile() {
  try {
    const answer: CentralSignInResult | null = yield call(takeCentralProfileCallback);
    if (answer === null) {
      return (yield call(shouldAskForCentralProfile)) && (yield call(askForCentralProfile));
    }
    if ('code' in answer) {
      const {late} = yield race({
        taken: call(takeOverAnsweredProfile, answer),
        late: delay(CENTRAL_PROFILE_TIMEOUT_MS),
      });
      if (late) {
        logError('Taking the pilot app\'s profile over takes long: not waited for');
      }
    }
  } catch (e) {
    logError('Taking the pilot app\'s profile over failed', e);
  }
  return false;
}

export function* doListenFirebaseAuthentication(action: any) {
  const authenticated = !!action.payload.authData;

  let authData: any = null;

  if (authenticated) {
    const { uid, expires, token, email, emailVerified } = action.payload.authData;

    const flags: SessionFlags | null = yield call(loadSessionFlags, uid)
    if (flags === null) {
      // A later sign-in or sign-out overtook this event; its own event puts
      // the current state
      return
    }
    const guest = uid === 'guest'
    const kiosk = uid === 'kiosk'
    if (flags.centralProfileWanted && !guest && !kiosk && !(yield select(initializedSelector))) {
      // Before the auth event: the page then loads the profile taken over
      const leaves = yield call(bringCentralProfile);
      if (leaves || (yield call(currentUid)) !== uid) {
        // Overtaken while it waited: as above
        return
      }
    }
    const local = guest || kiosk || window.localStorage.getItem('isLocalSignIn') === 'true'
    authData = {
      uid,
      expiration: expires * 1000,
      token,
      // The UI admin flag: rights are checked by the server (/admins)
      admin: flags.admin,
      readAccess: flags.readAccess,
      guest,
      kiosk,
      local,
      // Set by hand in the console (/logins/<uid>)
      links: flags.links,
      hintsDismissable: flags.hintsDismissable,
      movementDetectionVisible: flags.movementDetectionVisible,
      email,
      // Where logins are personal only a verified address owns movements
      // (util/emailConfirmation)
      emailVerified: emailVerified === true
    }
  }

  yield put(actions.firebaseAuthenticationEvent(authData));

  // A personal account with a verified address: the pilot app's sign-in
  // token for it signs in without asking in this browser.
  if (authData && !authData.guest && !authData.kiosk && action.payload.authData.emailVerified === true) {
    yield call(rememberSignedInAccount, authData.email);
  }

  if (!authenticated) {
    if (isSignInWithKioskAccessToken()) {
      yield put(actions.authenticateAsKiosk(getKioskAuthQueryToken(window.location)!))
    } else {
      yield call(signInWithoutSession);
    }
  }
}

function isSignInWithKioskAccessToken() {
  return !!getKioskAuthQueryToken(window.location)
}

function isNotEmptyString(str: unknown): str is string {
  return typeof str === 'string' && str.length > 0;
}

function* monitorFirebaseAuthentication(channel: any) {
  while (true) {
    const authData = yield call(channel.take);
    yield put(actions.firebaseAuthentication(authData));
  }
}

export function createFbAuthenticationChannel() {
  try {
    const channel = createChannel();
    watchAuthState(channel.put);
    return channel;
  } catch(e) {
    logError('Failed to create authentication watch channel', e);
    const channel = createChannel();
    channel.put(null);
    return channel;
  }
}

export default function* sagas() {
  yield all([
    takeEvery(actions.REQUEST_USERNAME_PASSWORD_AUTHENTICATION, doUsernamePasswordAuthentication),
    takeEvery(actions.REQUEST_GUEST_TOKEN_AUTHENTICATION, doGuestTokenAuthentication),
    takeEvery(actions.REQUEST_KIOSK_TOKEN_AUTHENTICATION, doKioskTokenAuthentication),
    takeEvery(actions.SEND_AUTHENTICATION_EMAIL, sendAuthenticationEmail),
    takeEvery(actions.VERIFY_OTP_CODE, doVerifyOtpCode),
    takeEvery(actions.REQUEST_FIREBASE_AUTHENTICATION, doFirebaseAuthentication),
    takeEvery(actions.LOGOUT, doLogout),
    takeEvery(actions.FIREBASE_AUTHENTICATION, doListenFirebaseAuthentication),
    takeEvery(actions.LOGIN_WITH_PASSKEY, doLoginWithPasskey),
    takeEvery(actions.REGISTER_PASSKEY, doRegisterPasskey),
    takeEvery(actions.LOAD_PASSKEYS, doLoadPasskeys),
    takeEvery(actions.REMOVE_PASSKEY, doRemovePasskey),
    takeEvery(actions.REQUEST_CENTRAL_SIGN_IN, doRequestCentralSignIn),
    fork(watchConfirmEmailWithCode),
    fork(monitorFirebaseAuthentication, createFbAuthenticationChannel()),
  ])
}
