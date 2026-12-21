// FA5: the central sign-in (POST /auth/central, /auth/central/token of
// the api function) answers by the mode of the functions: a custom token
// ({token}) in Firebase mode, a personal session ({sessionToken,
// expiresAt, absoluteExpiresAt, kind: 'personal'}, no `token`) in session
// mode. exchangeCentralSignInCode and redeemCentralSignInToken resolve
// with what the build's mode signs in with (util/firebase.ts
// authenticate) and reject an answer of the other mode as answering no
// token. The messages name the answer, never a token.

import {setAuthMode} from '../../test/authMode';

const CODE = {code: 'the-code', codeVerifier: 'the-verifier', nonce: 'the-nonce'};
const LINK_TOKEN = 'eyJhbGciOiJSUzI1NiJ9.eyJlbWFpbCI6InBpbG90QGV4YW1wbGUuY29tIn0.c2ln';
const SESSION_ANSWER = {
  sessionToken: 'cEnTrAlSeSsIoNtOkEn0123456789abcdefghijklm',
  expiresAt: 1800000000000,
  absoluteExpiresAt: 1802000000000,
  kind: 'personal',
};
const CUSTOM_TOKEN_ANSWER = {token: 'eyJhbGciOiJSUzI1NiJ9.eyJ1aWQiOiJwaWxvdCJ9.Y3VzdG9t'};

const answering = (answer: object) => jest.fn().mockResolvedValue({
  ok: true,
  status: 200,
  json: () => Promise.resolve(answer),
});

function loadCentralSignIn(mode: 'session' | 'firebase'): any {
  setAuthMode(mode);
  (global as any).__FIREBASE_PROJECT_ID__ = 'lspl-test';
  let module: any;
  jest.isolateModules(() => {
    module = require('./centralSignIn');
  });
  return module;
}

describe('util/centralSignIn by mode', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  describe.each([
    ['exchangeCentralSignInCode', (module: any) => module.exchangeCentralSignInCode(CODE), '/api/auth/central'],
    ['redeemCentralSignInToken', (module: any) => module.redeemCentralSignInToken(LINK_TOKEN), '/api/auth/central/token'],
  ])('%s', (_, redeem, path) => {
    it('resolves with the session token in session mode', async () => {
      global.fetch = answering(SESSION_ANSWER);

      await expect(redeem(loadCentralSignIn('session'))).resolves.toBe(SESSION_ANSWER.sessionToken);
      expect((global.fetch as jest.Mock).mock.calls[0][0]).toBe(`https://europe-west1-lspl-test.cloudfunctions.net${path}`);
    });

    it('rejects a custom token in session mode, without it in the message', async () => {
      global.fetch = answering(CUSTOM_TOKEN_ANSWER);

      const error = await redeem(loadCentralSignIn('session')).catch((e: any) => e);

      expect(error).toBeInstanceOf(Error);
      expect(error.message).toMatch(/no token/);
      expect(error.message).not.toContain(CUSTOM_TOKEN_ANSWER.token);
    });

    it('resolves with the custom token in Firebase mode, as before', async () => {
      global.fetch = answering(CUSTOM_TOKEN_ANSWER);

      await expect(redeem(loadCentralSignIn('firebase'))).resolves.toBe(CUSTOM_TOKEN_ANSWER.token);
    });

    it('rejects a session in Firebase mode, without it in the message', async () => {
      global.fetch = answering(SESSION_ANSWER);

      const error = await redeem(loadCentralSignIn('firebase')).catch((e: any) => e);

      expect(error.message).toMatch(/no token/);
      expect(error.message).not.toContain(SESSION_ANSWER.sessionToken);
    });
  });
});
