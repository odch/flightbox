/** @jest-environment node */
'use strict';

jest.mock('firebase-functions/logger', () => ({ error: jest.fn(), info: jest.fn(), warn: jest.fn() }));
jest.mock('firebase-admin/auth', () => ({ getAuth: jest.fn() }));

const crypto = require('crypto');
const express = require('express');
const jwt = require('jsonwebtoken');
const logger = require('firebase-functions/logger');
const { signInRequestOf } = require('./domain/signInRequest');
const { CentralSignInRejected } = require('./domain/errors');
const { signInWithCentralLogin } = require('./application/signInWithCentralLogin');
const { createLoginClient } = require('./adapters/loginClient');
const { createIdTokenVerifier } = require('./adapters/idTokens');
const { createFirebaseUsers } = require('./adapters/firebaseUsers');
const { registerCentralSignInRoutes, centralSignInConfigOf } = require('./http/centralSignInRoutes');
const { listen } = require('../api/http/testing/listen');

// The generated config's centralSignIn (tasks/generateServerConfig.js).
const CONFIG = Object.freeze({
  issuer: 'https://app.example.ch',
  jwksUri: 'https://app.example.ch/oidc/jwks',
  clientId: 'flightbox-web-lsxy-test',
  redirectUri: 'https://lsxy-test.web.app/central-sign-in',
});
const SUB = '7f3c1a52-0d7e-4c43-9a55-2a1f1a0e8b11';
const CODE = 'Wq3l9lM0P0dJ7c3vXn1eYq8Hk2sT5uR4aB6cD8eF0gH';
const VERIFIER = 'v'.repeat(43);
const NONCE = 'n0nce-n0nce-n0nce';
const REQUEST = Object.freeze({ code: CODE, codeVerifier: VERIFIER, nonce: NONCE });

const keyPair = () => crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
const publicJwk = (publicKey, kid) => ({ ...publicKey.export({ format: 'jwk' }), kid, alg: 'ES256', use: 'sig' });

function signIdToken(privateKey, claims = {}, { kid = 'k1', alg = 'ES256', audience = CONFIG.clientId, issuer = CONFIG.issuer, expiresIn = 3600 } = {}) {
  return jwt.sign({ sub: SUB, nonce: NONCE, ...claims }, privateKey, {
    algorithm: alg, issuer, audience, expiresIn, header: { typ: 'JWT', kid, alg },
  });
}

const jsonResponse = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

describe('functions', () => {
  describe('centralSignIn/domain/signInRequest', () => {
    it('takes a well-formed request', () => {
      expect(signInRequestOf({ ...REQUEST, extra: 1 })).toEqual(REQUEST);
    });

    it.each([
      null, [], 'x',
      { codeVerifier: VERIFIER, nonce: NONCE },
      { ...REQUEST, code: 'short' },
      { ...REQUEST, code: `${CODE}&x=1` },
      { ...REQUEST, codeVerifier: 'v'.repeat(42) },
      { ...REQUEST, codeVerifier: 'v'.repeat(129) },
      { ...REQUEST, codeVerifier: `${'v'.repeat(42)} ` },
      { ...REQUEST, nonce: 'short' },
      { ...REQUEST, nonce: 42 },
    ])('rejects %j', body => {
      expect(signInRequestOf(body)).toBeNull();
    });
  });

  describe('centralSignIn/application/signInWithCentralLogin', () => {
    const run = ({ userinfo = { sub: SUB, email: ' Pilot@Example.com ', email_verified: true }, sub = SUB } = {}) => {
      const login = {
        redeemCode: jest.fn(async () => ({ idToken: 'id-token', accessToken: 'access-token' })),
        userinfo: jest.fn(async () => userinfo),
      };
      const idTokens = { verify: jest.fn(async () => ({ sub })) };
      const users = { customTokenFor: jest.fn(async email => `custom-token-for-${email}`) };
      return { login, idTokens, users, result: signInWithCentralLogin({ request: REQUEST, login, idTokens, users }) };
    };

    it('redeems the code, checks the ID token and signs in the user with the verified address', async () => {
      const { login, idTokens, users, result } = run();
      await expect(result).resolves.toBe('custom-token-for-pilot@example.com');
      expect(login.redeemCode).toHaveBeenCalledWith({ code: CODE, codeVerifier: VERIFIER });
      expect(idTokens.verify).toHaveBeenCalledWith('id-token', { nonce: NONCE });
      expect(login.userinfo).toHaveBeenCalledWith('access-token');
      expect(users.customTokenFor).toHaveBeenCalledWith('pilot@example.com');
    });

    it.each([
      ['another account', { userinfo: { sub: 'other', email: 'pilot@example.com', email_verified: true } }],
      ['an unverified address', { userinfo: { sub: SUB, email: 'pilot@example.com', email_verified: false } }],
      ['no verified flag', { userinfo: { sub: SUB, email: 'pilot@example.com' } }],
      ['no address', { userinfo: { sub: SUB, email_verified: true } }],
      ['an unusable address', { userinfo: { sub: SUB, email: 'a,b@example.com', email_verified: true } }],
    ])('signs no one in for userinfo of %s', async (label, options) => {
      const { users, result } = run(options);
      await expect(result).rejects.toBeInstanceOf(CentralSignInRejected);
      expect(users.customTokenFor).not.toHaveBeenCalled();
    });

    it('stops when the ID token does not hold', async () => {
      const login = { redeemCode: jest.fn(async () => ({ idToken: 'x', accessToken: 'y' })), userinfo: jest.fn() };
      const idTokens = { verify: jest.fn(async () => { throw new CentralSignInRejected('ID token: nonce'); }) };
      const users = { customTokenFor: jest.fn() };
      await expect(signInWithCentralLogin({ request: REQUEST, login, idTokens, users })).rejects.toThrow('nonce');
      expect(login.userinfo).not.toHaveBeenCalled();
      expect(users.customTokenFor).not.toHaveBeenCalled();
    });
  });

  describe('centralSignIn/adapters/loginClient', () => {
    it('redeems the code as the public web client with the verifier', async () => {
      const fetchImpl = jest.fn(async () => jsonResponse(200, { id_token: 'id', access_token: 'at', token_type: 'Bearer' }));
      const client = createLoginClient({ ...CONFIG, fetchImpl });
      await expect(client.redeemCode({ code: CODE, codeVerifier: VERIFIER })).resolves.toEqual({ idToken: 'id', accessToken: 'at' });
      const [url, init] = fetchImpl.mock.calls[0];
      expect(url).toBe('https://app.example.ch/oidc/token');
      expect(init.method).toBe('POST');
      expect(init.headers['Content-Type']).toBe('application/x-www-form-urlencoded');
      expect(init.headers.Authorization).toBeUndefined();
      expect(Object.fromEntries(new URLSearchParams(init.body))).toEqual({
        grant_type: 'authorization_code',
        code: CODE,
        redirect_uri: CONFIG.redirectUri,
        client_id: CONFIG.clientId,
        code_verifier: VERIFIER,
      });
    });

    it('rejects what the login refuses, without the code in the reason', async () => {
      const client = createLoginClient({ ...CONFIG, fetchImpl: async () => jsonResponse(400, { error: 'invalid_grant' }) });
      const error = await client.redeemCode({ code: CODE, codeVerifier: VERIFIER }).catch(e => e);
      expect(error).toBeInstanceOf(CentralSignInRejected);
      expect(error.message).toBe('token request: invalid_grant');
      expect(error.message).not.toContain(CODE);
    });

    it('rejects a token response without ID token', async () => {
      const client = createLoginClient({ ...CONFIG, fetchImpl: async () => jsonResponse(200, { access_token: 'at' }) });
      await expect(client.redeemCode({ code: CODE, codeVerifier: VERIFIER })).rejects.toBeInstanceOf(CentralSignInRejected);
    });

    it('fails as an internal error when the login does not answer or fails', async () => {
      const down = createLoginClient({ ...CONFIG, fetchImpl: async () => { throw new TypeError('fetch failed'); } });
      const failing = createLoginClient({ ...CONFIG, fetchImpl: async () => jsonResponse(502, {}) });
      for (const client of [down, failing]) {
        const error = await client.redeemCode({ code: CODE, codeVerifier: VERIFIER }).catch(e => e);
        expect(error).toBeInstanceOf(Error);
        expect(error).not.toBeInstanceOf(CentralSignInRejected);
      }
    });

    it('reads userinfo with the access token', async () => {
      const fetchImpl = jest.fn(async () => jsonResponse(200, { sub: SUB, email: 'pilot@example.com', email_verified: true }));
      const client = createLoginClient({ ...CONFIG, fetchImpl });
      await expect(client.userinfo('at')).resolves.toEqual({ sub: SUB, email: 'pilot@example.com', email_verified: true });
      expect(fetchImpl).toHaveBeenCalledWith('https://app.example.ch/oidc/me', expect.objectContaining({
        headers: expect.objectContaining({ Authorization: 'Bearer at' }),
      }));
      const refused = createLoginClient({ ...CONFIG, fetchImpl: async () => jsonResponse(401, { error: 'invalid_token' }) });
      await expect(refused.userinfo('at')).rejects.toBeInstanceOf(CentralSignInRejected);
    });
  });

  describe('centralSignIn/adapters/idTokens', () => {
    let keys;
    let verifier;

    beforeEach(() => {
      keys = keyPair();
      const jwks = { keys: [publicJwk(keys.publicKey, 'k1')] };
      verifier = createIdTokenVerifier({ ...CONFIG, fetchImpl: async () => jsonResponse(200, jwks) });
    });

    it('accepts an ID token of the login for this client with the nonce', async () => {
      await expect(verifier.verify(signIdToken(keys.privateKey), { nonce: NONCE })).resolves.toEqual({ sub: SUB });
    });

    it.each([
      ['another nonce', () => signIdToken(keys.privateKey, { nonce: 'other-nonce-value' })],
      ['no nonce', () => signIdToken(keys.privateKey, { nonce: undefined })],
      ['another client', () => signIdToken(keys.privateKey, {}, { audience: 'flightbox-web-other' })],
      ['the MCP resource as audience', () => signIdToken(keys.privateKey, {}, { audience: 'https://app.example.ch/mcp' })],
      ['several audiences', () => signIdToken(keys.privateKey, {}, { audience: [CONFIG.clientId, 'other'] })],
      ['another issuer', () => signIdToken(keys.privateKey, {}, { issuer: 'https://evil.example' })],
      ['an expired token', () => signIdToken(keys.privateKey, {}, { expiresIn: -60 })],
      ['another key', () => signIdToken(keyPair().privateKey)],
      ['an unknown kid', () => signIdToken(keys.privateKey, {}, { kid: 'k2' })],
      ['a malformed subject', () => signIdToken(keys.privateKey, { sub: 'a b' })],
      ['no JWT', () => 'not-a-jwt'],
    ])('rejects %s', async (label, token) => {
      await expect(verifier.verify(token(), { nonce: NONCE })).rejects.toBeInstanceOf(CentralSignInRejected);
    });

    it('rejects HS256 tokens', async () => {
      const token = jwt.sign({ sub: SUB, nonce: NONCE }, 'secret', {
        algorithm: 'HS256', issuer: CONFIG.issuer, audience: CONFIG.clientId, header: { kid: 'k1', alg: 'HS256' },
      });
      await expect(verifier.verify(token, { nonce: NONCE })).rejects.toThrow('algorithm');
    });
  });

  describe('centralSignIn/adapters/firebaseUsers', () => {
    it('signs in the existing verified user with the address as claim', async () => {
      const auth = {
        getUserByEmail: jest.fn(async () => ({ uid: 'u1', email: 'pilot@example.com', emailVerified: true })),
        createCustomToken: jest.fn(async () => 'custom'),
      };
      const users = createFirebaseUsers({ auth: () => auth });
      await expect(users.customTokenFor('pilot@example.com')).resolves.toBe('custom');
      expect(auth.createCustomToken).toHaveBeenCalledWith('u1', { email: 'pilot@example.com' });
    });

    it('creates the user when there is none', async () => {
      const auth = {
        getUserByEmail: jest.fn(async () => { throw Object.assign(new Error('none'), { code: 'auth/user-not-found' }); }),
        createUser: jest.fn(async ({ email }) => ({ uid: 'new', email, emailVerified: true })),
        createCustomToken: jest.fn(async () => 'custom'),
      };
      await createFirebaseUsers({ auth: () => auth }).customTokenFor('new@example.com');
      expect(auth.createUser).toHaveBeenCalledWith({ email: 'new@example.com', emailVerified: true });
      expect(auth.createCustomToken).toHaveBeenCalledWith('new', { email: 'new@example.com' });
    });
  });

  describe('centralSignIn/http/centralSignInRoutes', () => {
    let server;

    const start = async signIn => {
      const app = express();
      expect(registerCentralSignInRoutes(app, { centralSignIn: CONFIG }, { signIn })).toBe(true);
      server = await listen(app);
      return server;
    };
    const post = (path, body, headers = { 'Content-Type': 'application/json' }) =>
      server.request(path, { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) });

    beforeEach(() => jest.clearAllMocks());
    afterEach(async () => {
      if (server) {
        await server.close();
        server = null;
      }
    });

    it('answers the custom token, also under /api, never cached', async () => {
      const signIn = jest.fn(async () => 'custom-token');
      await start(signIn);
      for (const path of ['/auth/central', '/api/auth/central']) {
        const response = await post(path, REQUEST);
        expect(response.status).toBe(200);
        expect(response.headers.get('cache-control')).toBe('no-store');
        expect(await response.json()).toEqual({ token: 'custom-token' });
      }
      expect(signIn).toHaveBeenCalledWith(REQUEST);
    });

    it('answers 400 to a malformed body without asking the login', async () => {
      const signIn = jest.fn();
      await start(signIn);
      expect((await post('/auth/central', { code: CODE })).status).toBe(400);
      expect((await post('/auth/central', 'code=x', { 'Content-Type': 'application/x-www-form-urlencoded' })).status).toBe(400);
      expect((await post('/auth/central', { ...REQUEST, pad: 'x'.repeat(4000) })).status).toBe(400);
      expect(signIn).not.toHaveBeenCalled();
    });

    it('answers 401 without details when the login refuses, and logs the reason only', async () => {
      await start(async () => { throw new CentralSignInRejected('token request: invalid_grant'); });
      const response = await post('/auth/central', REQUEST);
      expect(response.status).toBe(401);
      const body = await response.json();
      expect(body.error).toEqual({ code: 'unauthenticated', message: 'Sign-in failed', details: { reason: 'sign-in-rejected' } });
      expect(logger.warn).toHaveBeenCalledWith('Central sign-in rejected', expect.objectContaining({ reason: 'token request: invalid_grant' }));
      expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(CODE);
      expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(VERIFIER);
    });

    it('answers 500 when the login cannot be reached', async () => {
      await start(async () => { throw new Error('Token request failed: TypeError: fetch failed'); });
      const response = await post('/auth/central', REQUEST);
      expect(response.status).toBe(500);
      expect((await response.json()).error.message).toBe('Internal error');
    });

    it('exists only with a complete centralSignIn config', () => {
      expect(registerCentralSignInRoutes(express(), {})).toBe(false);
      expect(logger.error).not.toHaveBeenCalled();
      expect(registerCentralSignInRoutes(express(), { centralSignIn: { ...CONFIG, clientId: '' } })).toBe(false);
      expect(logger.error).toHaveBeenCalled();
      expect(centralSignInConfigOf(CONFIG)).toBe(CONFIG);
      expect(centralSignInConfigOf(null)).toBeNull();
    });
  });
});
