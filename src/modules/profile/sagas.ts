import * as actions from './actions'
import * as remote from './remote'
import { migrateProfile, toAircraftsArray } from './migration'
import {FIREBASE_AUTHENTICATION_EVENT} from '../auth'
import {all, call, put, select, take, takeEvery} from 'redux-saga/effects'
import {channel, Channel} from 'redux-saga'
import i18n from '../../i18n'
import {
  centralLoginOnly,
  isLinkTokenFor,
  takeCentralProfileToken,
  takeOverCentralProfile,
} from '../../util/centralSignIn'
import {currentUid, getIdToken} from '../../util/firebase'
import {error as logError} from '../../util/log'

// The own profile goes through the app API (./remote, functions/account).
// Each answer is the whole profile after the request: the sagas put it as
// it is (the aircraft as a list), the server sorts the aircraft, skips a
// registration listed already and migrates a legacy profile on a write.
// The put carries the account of the session it was loaded for; the
// reducer drops the profile when another account is shown and ignores an
// answer for another account than the one shown.

const str = (value: unknown): string | null =>
  typeof value === 'string' && value.trim().length > 0 ? value : null;

export const authSelector = (state: any) => state.auth.data;
export const privacyPolicyUrlSelector = (state: any) => state.settings.privacyPolicyUrl.url;
export const profileSelector = (state: any) => state.profile.profile;

// Guest and kiosk share one session and have no profile (the API refuses
// them); without a session there is none either.
const hasOwnProfile = (auth: any) => Boolean(auth) && !auth.guest && !auth.kiosk;

const logFailure = (message: string, e: unknown) => {
  if (console && typeof console.error === 'function') {
    console.error(message, e);
  }
};

export function* loadProfile() {
  try {
    const auth = yield select(authSelector)
    if (!hasOwnProfile(auth)) {
      return;
    }
    const token = yield call(getIdToken);
    const answer = yield call(remote.load, token);
    const { profile } = migrateProfile(answer);

    yield put(actions.profileLoaded(profile, auth.uid));
    if (profile.language && profile.language !== i18n.language) {
      i18n.changeLanguage(profile.language as string);
    }
    yield call(recordPrivacyPolicyAcceptance, auth, profile);
  } catch(e) {
    logFailure('Failed to load profile', e);
  }
}

// The login page asks to accept the aerodrome's privacy policy with the
// sign-in; not where the central login is the only one, whose own policy
// the pilot accepts there (the aerodrome's is in the footer here). The
// server sets the time of the acceptance; its answer is not put (the
// profile shown has no use for it). A failure goes to loadProfile.
export function* recordPrivacyPolicyAcceptance(auth: any, profile: any) {
  if (auth.guest || auth.kiosk || centralLoginOnly()) {
    return;
  }
  const privacyPolicyUrl = yield select(privacyPolicyUrlSelector);
  if (!privacyPolicyUrl) {
    return;
  }
  if (!profile.privacyPolicyAcceptedAt) {
    const token = yield call(getIdToken);
    yield call(remote.acceptPrivacyPolicy, token);
  }
}

export function* saveProfile(action: any) {
  try {
    const values = action.payload.values;

    const auth = yield select(authSelector);

    if (!hasOwnProfile(auth)) {
      throw new Error('Current user not allowed to save profile');
    }

    // A blank field is sent as null, which removes it
    const valuesToSave = {
      memberNr: str(values.memberNr),
      email: str(values.email),
      firstname: str(values.firstname),
      lastname: str(values.lastname),
      phone: str(values.phone),
    }

    const token = yield call(getIdToken);
    const answer = yield call(remote.save, token, valuesToSave);
    yield put(actions.profileLoaded(migrateProfile(answer).profile, auth.uid));
    yield put(actions.saveProfileSuccess());
  } catch(e) {
    logFailure('Failed to save profile', e);
    yield put(actions.saveProfileFailure());
  }
}

export function* addAircraftSaga(action: any) {
  try {
    const auth = yield select(authSelector);
    if (!hasOwnProfile(auth)) {
      return;
    }
    const token = yield call(getIdToken);
    const answer = yield call(remote.addAircraft, token, action.payload.aircraft);
    yield put(actions.profileLoaded(migrateProfile(answer).profile, auth.uid));
  } catch (e) {
    logFailure('Failed to add aircraft', e);
  }
}

// `immatriculation` is the registration of the action's index in the list
// the page showed when it was dispatched (queueProfileRequest), null if
// there was none.
export function* updateAircraftSaga(action: any, immatriculation: string | null) {
  try {
    const auth = yield select(authSelector);
    if (!hasOwnProfile(auth)) {
      return;
    }
    if (immatriculation === null) {
      logFailure('Failed to update aircraft', new Error(`No aircraft at index ${action.payload.index}`));
      return;
    }
    const token = yield call(getIdToken);
    const answer = yield call(remote.updateAircraft, token, immatriculation, action.payload.aircraft);
    yield put(actions.profileLoaded(migrateProfile(answer).profile, auth.uid));
  } catch (e) {
    logFailure('Failed to update aircraft', e);
  }
}

// As updateAircraftSaga
export function* removeAircraftSaga(action: any, immatriculation: string | null) {
  try {
    const auth = yield select(authSelector);
    if (!hasOwnProfile(auth)) {
      return;
    }
    if (immatriculation === null) {
      logFailure('Failed to remove aircraft', new Error(`No aircraft at index ${action.payload.index}`));
      return;
    }
    const token = yield call(getIdToken);
    const answer = yield call(remote.removeAircraft, token, immatriculation);
    yield put(actions.profileLoaded(migrateProfile(answer).profile, auth.uid));
  } catch (e) {
    logFailure('Failed to remove aircraft', e);
  }
}

// The answer is not put: an open profile form is not reset by it
export function* saveLanguage(action: any) {
  try {
    const auth = yield select(authSelector);
    if (!hasOwnProfile(auth)) {
      return;
    }
    const token = yield call(getIdToken);
    yield call(remote.save, token, { language: action.payload.language });
  } catch (e) {
    logFailure('Failed to save language preference', e);
  }
}

/*
 * The request queue. The API answers concurrent requests in any
 * order (the database socket kept them in order): one click of
 * SaveProfilePrompt saves the profile and adds an aircraft, and an older
 * answer arriving last would drop the new aircraft from the page. So the
 * profile requests go out one at a time, in dispatch order, and each
 * answer holds every earlier write. A write waits for the answer of the
 * one before (at most the function timeout).
 *
 * The load at sign-in (onAuthentication) stays outside: it runs before
 * any write of that user.
 *
 * A request runs only while the account it was made for is the one signed
 * in and the one the page shows. Firebase shares the sign-in across the
 * tabs, so another account can sign in while a request waits; run then,
 * it would go out with that account's token, e.g. one pilot's name and
 * phone saved into the other's profile. Once the page shows another
 * session, the reducer has dropped the profile the request was made
 * from. The account of a request is the session the page shows
 * (state.auth.data) when it is made, not the Firebase user of that
 * moment: Firebase switches at once, the page only once the new session's
 * flags are loaded (auth/sagas.ts doListenFirebaseAuthentication).
 */
const PROFILE_REQUESTS = [
  actions.LOAD_PROFILE,
  actions.SAVE_PROFILE,
  actions.SAVE_LANGUAGE,
  actions.ADD_PROFILE_AIRCRAFT,
  actions.UPDATE_PROFILE_AIRCRAFT,
  actions.REMOVE_PROFILE_AIRCRAFT,
];

// `uid`: the account of the session the page showed when the request was
// made (null: none)
type ProfileRequest = { action: any; immatriculation: string | null; uid: string | null };

const HANDLERS: Record<string, (action: any, immatriculation: string | null) => Generator<any, any, any>> = {
  [actions.LOAD_PROFILE]: loadProfile,
  [actions.SAVE_PROFILE]: saveProfile,
  [actions.SAVE_LANGUAGE]: saveLanguage,
  [actions.ADD_PROFILE_AIRCRAFT]: addAircraftSaga,
  [actions.UPDATE_PROFILE_AIRCRAFT]: updateAircraftSaga,
  [actions.REMOVE_PROFILE_AIRCRAFT]: removeAircraftSaga,
};

const handlerOf = (type: string) => HANDLERS[type];

// The account of a session (state.auth.data), null for none
const uidOf = (auth: any): string | null => auth && typeof auth.uid === 'string' ? auth.uid : null;

// The registration of an index in the list the page shows now (null if
// none)
export function* registrationAt(index: number) {
  const profile = yield select(profileSelector);
  const aircrafts: any[] = toAircraftsArray(profile && profile.aircrafts) || [];
  const entry = aircrafts[index];
  const immatriculation = entry ? entry.immatriculation : undefined;
  return typeof immatriculation === 'string' && immatriculation.length > 0 ? immatriculation : null;
}

// Runs when the action is dispatched (takeEvery forks at once; select and
// a put to a channel do not block), so an index is resolved against the
// list the user clicked in, before an earlier answer replaces it. Resolved
// when the request runs instead, two quick removes of the same list would
// remove the wrong second aircraft. The account of the session shown goes
// with the request.
export function* queueProfileRequest(queue: Channel<ProfileRequest>, action: any) {
  const uid = uidOf(yield select(authSelector));
  const indexed = action.type === actions.UPDATE_PROFILE_AIRCRAFT
    || action.type === actions.REMOVE_PROFILE_AIRCRAFT;
  const immatriculation = indexed ? yield call(registrationAt, action.payload.index) : null;
  yield put(queue, { action, immatriculation, uid });
}

// The handlers catch their own failures; this guard keeps the queue
// running whatever happens.
//
// A request runs only while its account is both the one signed in and the
// one the page shows; otherwise it is dropped and logged by its type only.
// The check comes right before the handler, which takes the token without
// waiting before it (select and the call of getIdToken run at once, and
// getIdToken takes the user of that moment), as auth/sagas.ts
// loadSessionFlags checks right before its token. So the session the
// handler selects is the token's account, and the profile it puts carries
// the right uid.
//
// A dropped save ends like a failed one while the page that made it is
// still shown (the new session's flags load), so its form is not left
// 'saving'. Once another session is shown, the reducer has reset the
// saving state already, and a put would end that of the new account's save.
export function* runProfileRequests(queue: Channel<ProfileRequest>): Generator<any, void, any> {
  while (true) {
    const { action, immatriculation, uid } = yield take(queue);
    try {
      const signedIn = yield call(currentUid);
      const shown = uidOf(yield select(authSelector));
      if (signedIn !== uid || shown !== uid) {
        logError('Profile request dropped: the signed-in account changed', action.type);
        if (action.type === actions.SAVE_PROFILE && shown === uid) {
          yield put(actions.saveProfileFailure());
        }
        continue;
      }
      yield call(handlerOf(action.type), action, immatriculation);
    } catch (e) {
      logError('Profile request failed', e);
    }
  }
}

/**
 * The pilot app's link brought the pilot here with a profile token
 * (util/centralSignIn): signed in with the token's account (by the link or
 * before), the pilot app's profile becomes this one (POST
 * /auth/central/profile), changed in the pilot app from then on
 * (centralProfileEditUrl). The token is taken at the first personal session
 * and dropped for another account. A failure is logged only: the profile
 * stays as it was.
 */
export function* takeOverLinkedProfile(authData: any) {
  const token = yield call(takeCentralProfileToken);
  if (!token || !isLinkTokenFor(token, authData.email)) {
    return;
  }
  try {
    const idToken = yield call(getIdToken);
    yield call(takeOverCentralProfile, idToken, token);
  } catch (e) {
    logError('Taking the pilot app\'s profile over failed', e);
  }
}

// The profile is loaded once the link's profile is taken over: the page
// never shows the one it replaces.
export function* onAuthentication(action: any) {
  if (typeof __CONF__ !== 'undefined' && __CONF__.profileEnabled === false) {
    return;
  }
  const authData = action.payload.authData;
  if (authData && authData.guest === false && authData.kiosk === false) {
    yield call(takeOverLinkedProfile, authData);
    yield call(loadProfile);
  }
}

export default function* sagas() {
  // an unbounded buffer: no request is dropped
  const queue = yield call(channel);
  yield all([
    takeEvery(PROFILE_REQUESTS, queueProfileRequest, queue),
    call(runProfileRequests, queue),
    takeEvery(FIREBASE_AUTHENTICATION_EVENT, onAuthentication),
  ])
}
