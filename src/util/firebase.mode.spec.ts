// FA5: src/util/firebase.ts picks its implementation by the build's auth
// mode (__FIREBASE_AUTH__, defined by webpack.config.js from the project's
// firebaseAuth), when it loads:
//
// - Firebase mode (true, and absent as in the older specs): Firebase
//   Authentication exactly as before (firebase.spec.ts stays as it is).
// - Session mode (false): the instance's sessions (firebase.session.spec.ts);
//   firebase/app and firebase/auth are not even evaluated, so webpack
//   drops them from such a build (test/sessionBundle.spec.js checks the
//   real output). The same functions either way, and the same Cypress
//   bridge (window.firebase) for cypress/support/commands.js.
// - Passkeys (util/webauthn.ts) are not available in session mode
//   (centralLoginOnly hides them): they reject without a request, and
//   loading them evaluates no Firebase either.

const mockEvaluated = {app: 0, auth: 0};

jest.mock('firebase/app', () => {
  mockEvaluated.app += 1;
  return {initializeApp: jest.fn(), getApps: jest.fn(() => [])};
});

jest.mock('firebase/auth', () => {
  mockEvaluated.auth += 1;
  const auth = {currentUser: null};
  return {
    getAuth: jest.fn(() => auth),
    onAuthStateChanged: jest.fn(),
    signInWithCustomToken: jest.fn(() => Promise.resolve({user: {uid: 'u1'}})),
    signOut: jest.fn(() => Promise.resolve()),
    setPersistence: jest.fn(() => Promise.resolve()),
    browserSessionPersistence: 'browserSessionPersistence',
  };
});

import {createHarness, settle, holds} from '../../test/sessionClientHarness';
import {authorizationOf} from '../../test/fakeSessionApi';
import {clearAuthMode} from '../../test/authMode';

const FACADE = [
  'authenticate',
  'currentUid',
  'getIdToken',
  'isSignedIn',
  'requestSignInCode',
  'unauth',
  'verifyOtpCode',
  'watchAuthState',
];

const BRIDGE = [
  'apiRequest',
  'authenticate',
  'changeSettingList',
  'getIdToken',
  'loadSetting',
  'loadSettingList',
  'saveSetting',
  'unauth',
];

const harness = createHarness();
let api: any;

const functionsOf = (module: any) => Object.keys(module).filter(name => typeof module[name] === 'function').sort();

describe('util/firebase: the implementation of the build\'s auth mode', () => {
  beforeEach(() => {
    api = harness.setUp();
    mockEvaluated.app = 0;
    mockEvaluated.auth = 0;
  });

  afterEach(() => {
    harness.tearDown();
    delete (window as any).Cypress;
    delete (window as any).firebase;
    clearAuthMode();
  });

  describe('session mode', () => {
    it('evaluates neither firebase/app nor firebase/auth', () => {
      harness.loadIn('session', () => require('./firebase'));

      expect(mockEvaluated).toEqual({app: 0, auth: 0});
    });

    it('has the functions of the Firebase mode', () => {
      const sessionMode = harness.loadIn('session', () => require('./firebase'));
      const firebaseMode = harness.loadIn('firebase', () => require('./firebase'));

      expect(functionsOf(sessionMode)).toEqual(expect.arrayContaining(FACADE));
      expect(functionsOf(sessionMode)).toEqual(functionsOf(firebaseMode));
    });

    it('signs in with the instance\'s session, never with Firebase', async () => {
      const client = harness.loadIn('session', () => require('./firebase'));
      const {sessionToken} = api.issue('personal');

      await client.authenticate(sessionToken);

      expect(holds(localStorage, sessionToken)).toBe(true);
      await expect(client.getIdToken()).resolves.toBe(sessionToken);
      expect(mockEvaluated).toEqual({app: 0, auth: 0});
    });

    it('hands Cypress the same bridge, on the session', async () => {
      (window as any).Cypress = {};
      harness.loadIn('session', () => require('./firebase'));
      const bridge = (window as any).firebase;
      expect(Object.keys(bridge).sort()).toEqual(BRIDGE);
      const {sessionToken} = api.issue('personal');

      await bridge.authenticate(sessionToken);
      await bridge.apiRequest('GET', 'messages');

      await expect(bridge.getIdToken()).resolves.toBe(sessionToken);
      expect(authorizationOf(api.callsTo('/messages')[0][1])).toBe(`Bearer ${sessionToken}`);
      await bridge.unauth();
      expect(api.callsTo('/auth/session/sign-out')).toHaveLength(1);
      expect(mockEvaluated).toEqual({app: 0, auth: 0});
    });

    describe('passkeys (util/webauthn)', () => {
      const loadWebauthn = (): any => harness.loadIn('session', () => require('./webauthn'));

      it('evaluate no Firebase', () => {
        loadWebauthn();

        expect(mockEvaluated).toEqual({app: 0, auth: 0});
      });

      it.each([
        ['registerPasskey', (webauthn: any) => webauthn.registerPasskey()],
        ['authenticateWithPasskey', (webauthn: any) => webauthn.authenticateWithPasskey('pilot@example.com')],
        ['removePasskey', (webauthn: any) => webauthn.removePasskey('Y3JlZDE')],
      ])('%s rejects without a request', async (_, use) => {
        const webauthn = loadWebauthn();
        const {sessionToken} = api.issue('personal');
        await harness.loadIn('session', () => require('./firebase')).authenticate(sessionToken);
        api.fetch.mockClear();

        await expect(use(webauthn)).rejects.toThrow(/not available/i);
        expect(api.fetch).not.toHaveBeenCalled();
      });
    });
  });

  describe('Firebase mode', () => {
    it('signs in with Firebase Authentication as before, and keeps no session itself', async () => {
      const {client, fbAuth} = harness.loadIn('firebase', () => ({
        client: require('./firebase'),
        fbAuth: require('firebase/auth'),
      }));
      const {signInWithCustomToken} = fbAuth;

      await client.authenticate('custom-token');

      expect(mockEvaluated.auth).toBeGreaterThan(0);
      expect(signInWithCustomToken).toHaveBeenCalledWith(expect.anything(), 'custom-token');
      expect(holds(localStorage, 'custom-token')).toBe(false);
      expect(holds(sessionStorage, 'custom-token')).toBe(false);
      expect(api.callsTo('/users/me/session')).toEqual([]);
    });

    it('is the mode without the constant (the older specs)', async () => {
      clearAuthMode();
      let client: any;
      let fbAuth: any;
      jest.isolateModules(() => {
        client = require('./firebase');
        fbAuth = require('firebase/auth');
      });
      const {signInWithCustomToken} = fbAuth;

      await client.authenticate('custom-token');

      expect(signInWithCustomToken).toHaveBeenCalledWith(expect.anything(), 'custom-token');
    });

    it('signs out with Firebase, without the sign-out route', async () => {
      const {client, fbAuth} = harness.loadIn('firebase', () => ({
        client: require('./firebase'),
        fbAuth: require('firebase/auth'),
      }));
      const {signOut} = fbAuth;

      await client.unauth();
      await settle();

      expect(signOut).toHaveBeenCalled();
      expect(api.callsTo('/auth/session/sign-out')).toEqual([]);
    });
  });
});
