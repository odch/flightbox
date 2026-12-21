// FA5: the guest and kiosk sign-ins of the `auth` function answer by the
// mode of the functions: Firebase mode a custom token ({token}), session
// mode a session ({sessionToken, expiresAt, absoluteExpiresAt, kind}, no
// `token`). loadGuestToken and loadKioskToken resolve with what the
// build's mode signs in with (util/firebase.ts authenticate): the
// sessionToken in session mode, the token in Firebase mode, and nothing
// usable from an answer of the other mode. They never log a token.

import {setAuthMode} from '../../test/authMode';

const SESSION_ANSWER = (kind: string) => ({
  sessionToken: 'gUeStSeSsIoNtOkEn0123456789abcdefghijklmno',
  expiresAt: 1800000000000,
  absoluteExpiresAt: 1802000000000,
  kind,
});
const CUSTOM_TOKEN_ANSWER = {token: 'eyJhbGciOiJSUzI1NiJ9.eyJ1aWQiOiJndWVzdCJ9.c2ln'};

const answering = (answer: object) => jest.fn().mockResolvedValue({
  ok: true,
  status: 200,
  json: () => Promise.resolve(answer),
});

function loadAuth(mode: 'session' | 'firebase'): any {
  setAuthMode(mode);
  (global as any).__FIREBASE_PROJECT_ID__ = 'test-project';
  let auth: any;
  jest.isolateModules(() => {
    auth = require('./auth');
  });
  return auth;
}

// Resolves with what it got, or undefined when it rejected
const outcome = (promise: Promise<unknown>) => promise.then(value => value, () => undefined);

describe('util/auth by mode', () => {
  let consoleSpies: jest.SpyInstance[];

  beforeEach(() => {
    consoleSpies = (['log', 'info', 'warn', 'error', 'debug'] as const)
      .map(method => jest.spyOn(console, method).mockImplementation(() => undefined));
  });

  afterEach(() => {
    consoleSpies.forEach(spy => spy.mockRestore());
  });

  describe.each([
    ['loadGuestToken', 'guest_token', 'guest'],
    ['loadKioskToken', 'kiosk_token', 'kiosk'],
  ])('%s', (name, mode, kind) => {
    it('resolves with the session token in session mode', async () => {
      global.fetch = answering(SESSION_ANSWER(kind));
      const auth = loadAuth('session');

      await expect(auth[name]('query-token')).resolves.toBe(SESSION_ANSWER(kind).sessionToken);
      expect(JSON.parse((global.fetch as jest.Mock).mock.calls[0][1].body)).toEqual({mode, token: 'query-token'});
    });

    it('takes no custom token in session mode', async () => {
      global.fetch = answering(CUSTOM_TOKEN_ANSWER);
      const auth = loadAuth('session');

      expect(await outcome(auth[name]('query-token'))).toBeFalsy();
    });

    it('resolves with the custom token in Firebase mode, as before', async () => {
      global.fetch = answering(CUSTOM_TOKEN_ANSWER);
      const auth = loadAuth('firebase');

      await expect(auth[name]('query-token')).resolves.toBe(CUSTOM_TOKEN_ANSWER.token);
    });

    it('takes no session token in Firebase mode', async () => {
      global.fetch = answering(SESSION_ANSWER(kind));
      const auth = loadAuth('firebase');

      expect(await outcome(auth[name]('query-token'))).toBeFalsy();
    });

    it('logs no token', async () => {
      global.fetch = answering(SESSION_ANSWER(kind));
      await outcome(loadAuth('session')[name]('query-token'));
      global.fetch = answering(CUSTOM_TOKEN_ANSWER);
      await outcome(loadAuth('session')[name]('query-token'));

      const texts = consoleSpies.flatMap(spy => spy.mock.calls.map(args => args.map(String).join(' ')));
      expect(texts.filter(text => text.includes(SESSION_ANSWER(kind).sessionToken)
        || text.includes(CUSTOM_TOKEN_ANSWER.token) || text.includes('query-token'))).toEqual([]);
    });
  });
});
