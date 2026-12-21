// FA5: the auth sagas in a build of session mode (firebaseAuth: false).
// They stay as they are and work through the facade (util/firebase.ts)
// with the instance's sessions: run with redux-saga's runSaga against the
// fake functions of test/fakeSessionApi.js, the real facade, util/auth.ts
// and util/centralSignIn.ts of session mode.
//
// - guest and kiosk sign-ins keep a shared session (sessionStorage);
// - the central sign-in (the login's code, the pilot app's token) keeps a
//   personal one (localStorage) and allows the silent sign-in again;
// - the authentication events give the same authData as Firebase mode for
//   the same kind of user (guest, kiosk, personal pilot), without the
//   token;
// - logout signs out at the server, forgets the session and turns off
//   the silent sign-in, also when the server cannot be reached;
// - a session the server ended (401) gives the event without a user.

import {call} from 'redux-saga/effects';
import {runSaga} from 'redux-saga';
import {createHarness, settle, holds} from '../../../test/sessionClientHarness';
import {PERSONAL_EMAIL, PERSONAL_UID, authorizationOf} from '../../../test/fakeSessionApi';

jest.mock('../../util/log');
jest.mock('../../util/scrubAuthParams');
jest.mock('../../i18n', () => ({language: 'de'}));

// What doListenFirebaseAuthentication puts for a user, in both modes
// (sagas.spec.ts)
const AUTH_DATA_KEYS = [
  'admin',
  'email',
  'emailVerified',
  'expiration',
  'guest',
  'hintsDismissable',
  'kiosk',
  'links',
  'local',
  'movementDetectionVisible',
  'readAccess',
  'token',
  'uid',
].sort();

const OFF_KEY = 'flightbox_centralSignIn_off';

const harness = createHarness();
let api: any;

const loadTab = (): any => harness.loadIn('session', () => ({
  sagas: require('./sagas'),
  actions: require('./actions'),
  client: require('../../util/firebase'),
  appApi: require('../../util/appApi'),
  centralSignIn: require('../../util/centralSignIn'),
}));

// The actions a saga dispatches, once it is done
async function run(saga: any, ...args: any[]): Promise<any[]> {
  const dispatched: any[] = [];
  await runSaga({
    dispatch: (action: any) => {
      dispatched.push(action);
    },
    getState: () => ({auth: {data: null}}),
  }, saga, ...args).toPromise();
  return dispatched;
}

// The channel's next user, or a failure after `ms` (no hanging spec)
function next(channel: any, ms = 2000): Promise<any> {
  return Promise.race([
    channel.take(),
    new Promise((resolve, reject) => setTimeout(() => reject(new Error('No authentication event')), ms)),
  ]);
}

const ofType = (dispatched: any[], type: string) => dispatched.filter(action => action.type === type);

// The authData the app puts for `user`
async function authDataOf(tab: any, user: any) {
  const dispatched = await run(tab.sagas.doListenFirebaseAuthentication, tab.actions.firebaseAuthentication(user));
  const events = ofType(dispatched, tab.actions.FIREBASE_AUTHENTICATION_EVENT);
  expect(events).toHaveLength(1);
  return events[0].payload.authData;
}

const lastIssuedToken = () => Array.from(api.sessions.keys()).pop() as string;

describe('modules/auth/sagas in session mode', () => {
  beforeEach(() => {
    api = harness.setUp();
    delete (global as any).__CENTRAL_SIGN_IN__;
  });

  afterEach(() => {
    harness.tearDown();
  });

  describe.each([
    ['guest', 'authenticateAsGuest', 'doGuestTokenAuthentication',
      {links: false, hintsDismissable: true}],
    ['kiosk', 'authenticateAsKiosk', 'doKioskTokenAuthentication',
      {links: false, hintsDismissable: false}],
  ])('the %s sign-in', (kind, actionCreator, saga, flags) => {
    it('keeps a shared session and puts the authData of today\'s ' + kind, async () => {
      const tab = loadTab();
      const channel = tab.sagas.createFbAuthenticationChannel();
      expect(await next(channel)).toBeNull();

      const requested = await run(tab.sagas[saga], tab.actions[actionCreator]('the-access-token'));
      const [request] = ofType(requested, tab.actions.REQUEST_FIREBASE_AUTHENTICATION);
      const sessionToken = lastIssuedToken();
      expect(request.payload.token).toBe(sessionToken);
      expect(request.payload.shared).toBe(true);

      const failures = await run(tab.sagas.doFirebaseAuthentication, request);
      expect(failures).toEqual([]);
      expect(holds(sessionStorage, sessionToken)).toBe(true);
      expect(holds(localStorage, sessionToken)).toBe(false);

      const authData = await authDataOf(tab, await next(channel));
      expect(Object.keys(authData).sort()).toEqual(AUTH_DATA_KEYS);
      expect(authData).toEqual({
        uid: kind,
        expiration: expect.anything(),
        token: undefined,
        admin: false,
        readAccess: false,
        guest: kind === 'guest',
        kiosk: kind === 'kiosk',
        local: true,
        links: flags.links,
        hintsDismissable: flags.hintsDismissable,
        movementDetectionVisible: false,
        email: null,
        emailVerified: false,
      });
      expect(JSON.stringify(authData)).not.toContain(sessionToken);
    });
  });

  describe('the central sign-in', () => {
    const expectPersonalAuthData = (authData: any, sessionToken: string) => {
      expect(Object.keys(authData).sort()).toEqual(AUTH_DATA_KEYS);
      expect(authData).toEqual({
        uid: PERSONAL_UID,
        expiration: expect.anything(),
        token: undefined,
        admin: false,
        readAccess: false,
        guest: false,
        kiosk: false,
        local: false,
        links: true,
        hintsDismissable: true,
        movementDetectionVisible: false,
        email: PERSONAL_EMAIL,
        emailVerified: true,
      });
      expect(JSON.stringify(authData)).not.toContain(sessionToken);
    };

    it('redeems the login\'s code for a personal session', async () => {
      const tab = loadTab();
      localStorage.setItem(OFF_KEY, '1');
      const channel = tab.sagas.createFbAuthenticationChannel();
      expect(await next(channel)).toBeNull();

      const requested = await run(tab.sagas.doCompleteCentralSignIn,
        {code: 'the-code', codeVerifier: 'the-verifier', nonce: 'the-nonce'});
      const [request] = ofType(requested, tab.actions.REQUEST_FIREBASE_AUTHENTICATION);
      const sessionToken = lastIssuedToken();
      expect(request.payload.token).toBe(sessionToken);
      expect(request.payload.shared).toBe(false);

      expect(await run(tab.sagas.doFirebaseAuthentication, request)).toEqual([]);
      expect(holds(localStorage, sessionToken)).toBe(true);
      expect(holds(sessionStorage, sessionToken)).toBe(false);
      // A personal sign-in allows the silent sign-in again
      expect(localStorage.getItem(OFF_KEY)).toBeNull();

      expectPersonalAuthData(await authDataOf(tab, await next(channel)), sessionToken);
    });

    it('redeems the pilot app\'s sign-in token for a personal session', async () => {
      const tab = loadTab();
      const channel = tab.sagas.createFbAuthenticationChannel();
      expect(await next(channel)).toBeNull();

      const requested = await run(tab.sagas.doSignInWithCentralToken, 'the.sign-in.token');
      const [request] = ofType(requested, tab.actions.REQUEST_FIREBASE_AUTHENTICATION);
      expect(request.payload.token).toBe(lastIssuedToken());
      await run(tab.sagas.doFirebaseAuthentication, request);

      expectPersonalAuthData(await authDataOf(tab, await next(channel)), lastIssuedToken());
    });

    it('shows the failure when the session is refused', async () => {
      const tab = loadTab();
      const forged = tab.actions.requestFirebaseAuthentication('A'.repeat(43), tab.actions.centralSignInFailure());

      const dispatched = await run(tab.sagas.doFirebaseAuthentication, forged);

      expect(dispatched).toEqual([tab.actions.centralSignInFailure()]);
    });

    it('sends the visitor to the login with the button of the login page, as in Firebase mode', () => {
      const tab = loadTab();
      const generator = tab.sagas.doRequestCentralSignIn();

      expect(generator.next().value).toEqual(call(tab.centralSignIn.askCentralSignIn));
      expect(generator.next().done).toBe(true);
    });
  });

  describe('a restored session', () => {
    it('puts the authData of the kept personal session after a reload', async () => {
      const {sessionToken} = api.issue('personal');
      await loadTab().client.authenticate(sessionToken);
      const tab = loadTab();

      const channel = tab.sagas.createFbAuthenticationChannel();
      const authData = await authDataOf(tab, await next(channel));

      expect(authData).toEqual(expect.objectContaining({
        uid: PERSONAL_UID, email: PERSONAL_EMAIL, emailVerified: true, guest: false, kiosk: false,
      }));
    });

    it('puts the event without a user when the server ended the session', async () => {
      const tab = loadTab();
      const channel = tab.sagas.createFbAuthenticationChannel();
      expect(await next(channel)).toBeNull();
      const {sessionToken} = api.issue('personal');
      await tab.client.authenticate(sessionToken);
      expect(await next(channel)).not.toBeNull();
      api.revoke(sessionToken);

      await tab.appApi.appApiRequest('GET', 'messages', sessionToken).catch(() => undefined);
      const user = await next(channel);
      const dispatched = await run(tab.sagas.doListenFirebaseAuthentication, tab.actions.firebaseAuthentication(user));

      expect(user).toBeNull();
      expect(ofType(dispatched, tab.actions.FIREBASE_AUTHENTICATION_EVENT)).toEqual([
        tab.actions.firebaseAuthenticationEvent(null),
      ]);
    });
  });

  describe('logout', () => {
    async function signedIn(tab: any) {
      const channel = tab.sagas.createFbAuthenticationChannel();
      expect(await next(channel)).toBeNull();
      const {sessionToken} = api.issue('personal');
      await tab.client.authenticate(sessionToken);
      expect(await next(channel)).not.toBeNull();
      return {channel, sessionToken};
    }

    it('signs out at the server, forgets the session and turns off the silent sign-in', async () => {
      const tab = loadTab();
      const {channel, sessionToken} = await signedIn(tab);

      await run(tab.sagas.doLogout);
      await settle();

      const signOuts = api.callsTo('/auth/session/sign-out');
      expect(signOuts).toHaveLength(1);
      expect(authorizationOf(signOuts[0][1])).toBe(`Bearer ${sessionToken}`);
      expect(holds(localStorage, sessionToken)).toBe(false);
      expect(localStorage.getItem(OFF_KEY)).toBe('1');
      expect(await next(channel)).toBeNull();
    });

    it('forgets the session when the server cannot be reached', async () => {
      const tab = loadTab();
      const {channel, sessionToken} = await signedIn(tab);
      api.signOutFailure = 'network';

      await run(tab.sagas.doLogout);

      expect(holds(localStorage, sessionToken)).toBe(false);
      expect(await next(channel)).toBeNull();
    });
  });
});
