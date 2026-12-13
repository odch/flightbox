/** @jest-environment node */
'use strict';

jest.mock('firebase-functions/logger', () => ({ error: jest.fn(), info: jest.fn(), warn: jest.fn() }));
jest.mock('firebase-admin/auth', () => ({ getAuth: jest.fn() }));
jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }));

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
const { createAppProfiles } = require('./adapters/appProfiles');
const { createRtdbProfiles } = require('./adapters/rtdbProfiles');
const { centralProfileOf } = require('./domain/centralProfile');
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
    const usersFake = () => ({ signInFor: jest.fn(async email => ({ uid: 'u1', token: `custom-token-for-${email}` })) });
    const run = ({ userinfo = { sub: SUB, email: ' Pilot@Example.com ', email_verified: true }, sub = SUB } = {}) => {
      const login = {
        redeemCode: jest.fn(async () => ({ idToken: 'id-token', accessToken: 'access-token', scope: '' })),
        userinfo: jest.fn(async () => userinfo),
      };
      const idTokens = { verify: jest.fn(async () => ({ sub })) };
      const users = usersFake();
      return { login, idTokens, users, result: signInWithCentralLogin({ request: REQUEST, login, idTokens, users }) };
    };

    it('redeems the code, checks the ID token and signs in the user with the verified address', async () => {
      const { login, idTokens, users, result } = run();
      await expect(result).resolves.toBe('custom-token-for-pilot@example.com');
      expect(login.redeemCode).toHaveBeenCalledWith({ code: CODE, codeVerifier: VERIFIER });
      expect(idTokens.verify).toHaveBeenCalledWith('id-token', { nonce: NONCE });
      expect(login.userinfo).toHaveBeenCalledWith('access-token');
      expect(users.signInFor).toHaveBeenCalledWith('pilot@example.com');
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
      expect(users.signInFor).not.toHaveBeenCalled();
    });

    it('stops when the ID token does not hold', async () => {
      const login = { redeemCode: jest.fn(async () => ({ idToken: 'x', accessToken: 'y', scope: '' })), userinfo: jest.fn() };
      const idTokens = { verify: jest.fn(async () => { throw new CentralSignInRejected('ID token: nonce'); }) };
      const users = usersFake();
      await expect(signInWithCentralLogin({ request: REQUEST, login, idTokens, users })).rejects.toThrow('nonce');
      expect(login.userinfo).not.toHaveBeenCalled();
      expect(users.signInFor).not.toHaveBeenCalled();
    });

    describe('with the pilot app\'s profile (pilot-profile:read)', () => {
      const NOW = new Date('2026-12-13T10:00:00.000Z');
      const APP_PROFILE = {
        givenName: 'Roland',
        familyName: 'Muster',
        phone: '+41 79 123 45 67',
        aircraft: [{ immatriculation: 'HBPIV' }],
      };
      const runWithProfile = ({ claims = { sub: SUB, email: 'Pilot@Example.com', email_verified: true }, appProfile = APP_PROFILE, fetchProfile, takeOver } = {}) => {
        const login = {
          redeemCode: jest.fn(async () => ({ idToken: 'id-token', accessToken: 'profile-token', scope: 'pilot-profile:read' })),
          userinfo: jest.fn(),
        };
        const idTokens = { verify: jest.fn(async () => claims) };
        const users = usersFake();
        const appProfiles = { fetchProfile: fetchProfile || jest.fn(async () => appProfile) };
        const profiles = { takeOver: takeOver || jest.fn(async () => {}) };
        const onProfileFailure = jest.fn();
        const result = signInWithCentralLogin({
          request: REQUEST, login, idTokens, users, appProfiles, profiles,
          aircraftCategories: ['Flugzeug'], now: () => NOW, onProfileFailure,
        });
        return { login, users, appProfiles, profiles, onProfileFailure, result };
      };

      it('takes the address from the ID token and the profile over into this user\'s', async () => {
        const { login, users, appProfiles, profiles, onProfileFailure, result } = runWithProfile();
        await expect(result).resolves.toBe('custom-token-for-pilot@example.com');
        expect(login.userinfo).not.toHaveBeenCalled();
        expect(users.signInFor).toHaveBeenCalledWith('pilot@example.com');
        expect(appProfiles.fetchProfile).toHaveBeenCalledWith('profile-token');
        expect(profiles.takeOver).toHaveBeenCalledWith('u1', {
          firstname: 'Roland',
          lastname: 'Muster',
          phone: '+41 79 123 45 67',
          aircrafts: [{ immatriculation: 'HBPIV' }],
        }, { email: 'pilot@example.com', now: expect.any(Function) });
        expect(profiles.takeOver.mock.calls[0][2].now()).toBe(NOW);
        expect(onProfileFailure).not.toHaveBeenCalled();
      });

      it('signs no one in without a verified address in the ID token', async () => {
        for (const claims of [
          { sub: SUB, email: 'pilot@example.com', email_verified: false },
          { sub: SUB, email: 'pilot@example.com' },
          { sub: SUB, email_verified: true },
        ]) {
          const { users, appProfiles, result } = runWithProfile({ claims });
          await expect(result).rejects.toBeInstanceOf(CentralSignInRejected);
          expect(users.signInFor).not.toHaveBeenCalled();
          expect(appProfiles.fetchProfile).not.toHaveBeenCalled();
        }
      });

      it('keeps this profile when the pilot app has none or one without a name', async () => {
        for (const appProfile of [null, { givenName: 'Roland', aircraft: [{ immatriculation: 'HBPIV' }] }]) {
          const { profiles, result } = runWithProfile({ appProfile });
          await expect(result).resolves.toBe('custom-token-for-pilot@example.com');
          expect(profiles.takeOver).not.toHaveBeenCalled();
        }
      });

      it('signs in all the same when the profile cannot be taken over', async () => {
        const failure = new Error('Profile request answered 503');
        const fetching = runWithProfile({ fetchProfile: jest.fn(async () => { throw failure; }) });
        await expect(fetching.result).resolves.toBe('custom-token-for-pilot@example.com');
        expect(fetching.onProfileFailure).toHaveBeenCalledWith(failure);
        expect(fetching.profiles.takeOver).not.toHaveBeenCalled();

        const writing = runWithProfile({ takeOver: jest.fn(async () => { throw new Error('permission denied'); }) });
        await expect(writing.result).resolves.toBe('custom-token-for-pilot@example.com');
        expect(writing.onProfileFailure).toHaveBeenCalledTimes(1);
      });

      it('reads no profile where the instance has no profileUrl', async () => {
        const login = {
          redeemCode: jest.fn(async () => ({ idToken: 'id-token', accessToken: 'profile-token', scope: 'pilot-profile:read' })),
          userinfo: jest.fn(),
        };
        const idTokens = { verify: jest.fn(async () => ({ sub: SUB, email: 'pilot@example.com', email_verified: true })) };
        const users = usersFake();
        const profiles = { takeOver: jest.fn() };
        await expect(signInWithCentralLogin({ request: REQUEST, login, idTokens, users, profiles }))
          .resolves.toBe('custom-token-for-pilot@example.com');
        expect(profiles.takeOver).not.toHaveBeenCalled();
      });
    });
  });

  describe('centralSignIn/domain/centralProfile', () => {
    const categories = { aircraftCategories: ['Flugzeug', 'Helikopter'] };

    it('takes name, phone and aircraft, trimmed, in the pilot\'s order', () => {
      expect(centralProfileOf({
        givenName: ' Roland ',
        familyName: 'Muster',
        phone: '+41 79 123 45 67',
        aircraft: [
          { immatriculation: 'hbpiv', aircraftType: 'P28A', aircraftCategory: 'Flugzeug', mtow: 1157 },
          { immatriculation: 'HBXYZ' },
        ],
      }, categories)).toEqual({
        firstname: 'Roland',
        lastname: 'Muster',
        phone: '+41 79 123 45 67',
        aircrafts: [
          { immatriculation: 'HBPIV', aircraftType: 'P28A', aircraftCategory: 'Flugzeug', mtow: 1157 },
          { immatriculation: 'HBXYZ' },
        ],
      });
    });

    it('removes what the pilot app has not: phone and aircraft null', () => {
      expect(centralProfileOf({ givenName: 'Roland', familyName: 'Muster', aircraft: [] }, categories))
        .toEqual({ firstname: 'Roland', lastname: 'Muster', phone: null, aircrafts: null });
    });

    it('keeps to the limits of the database rules', () => {
      const profile = centralProfileOf({
        givenName: 'Roland',
        familyName: 'Muster',
        phone: '+41 79 123 45 67 / +41 44 123 45 67 (Büro)',
        aircraft: [
          { immatriculation: 'X'.repeat(21) },
          { immatriculation: 'HBPIV', aircraftType: 'T'.repeat(21), aircraftCategory: 'Rakete', mtow: -1 },
          { immatriculation: 'HBPIV', aircraftType: 'P28A' },
          'HBABC',
          null,
          ...Array.from({ length: 30 }, (_, i) => ({ immatriculation: `HB${i}` })),
        ],
      }, categories);
      expect(profile.phone).toBeNull();
      expect(profile.aircrafts[0]).toEqual({ immatriculation: 'HBPIV' });
      expect(profile.aircrafts).toHaveLength(20);
      expect(new Set(profile.aircrafts.map(a => a.immatriculation)).size).toBe(20);
    });

    it('takes nothing over without first and last name', () => {
      for (const appProfile of [null, 'x', [], {}, { givenName: 'Roland' }, { givenName: 'Roland', familyName: ' ' }, { givenName: 'R'.repeat(101), familyName: 'M' }]) {
        expect(centralProfileOf(appProfile, categories)).toBeNull();
      }
    });
  });

  describe('centralSignIn/adapters/appProfiles', () => {
    const PROFILE_URL = 'https://app.example.ch/flightbox/profile';

    it('reads the profile with the access token', async () => {
      const fetchImpl = jest.fn(async () => jsonResponse(200, { profile: { givenName: 'Roland' } }));
      await expect(createAppProfiles({ profileUrl: PROFILE_URL, fetchImpl }).fetchProfile('at'))
        .resolves.toEqual({ givenName: 'Roland' });
      expect(fetchImpl).toHaveBeenCalledWith(PROFILE_URL, expect.objectContaining({
        headers: expect.objectContaining({ Authorization: 'Bearer at' }),
      }));
      const none = createAppProfiles({ profileUrl: PROFILE_URL, fetchImpl: async () => jsonResponse(200, { profile: null }) });
      await expect(none.fetchProfile('at')).resolves.toBeNull();
    });

    it('fails on any other answer, without the token in the message', async () => {
      for (const fetchImpl of [
        async () => jsonResponse(401, { error: 'invalid_token' }),
        async () => jsonResponse(500, {}),
        async () => jsonResponse(200, { other: 1 }),
        async () => ({ status: 200, json: async () => { throw new SyntaxError('x'); } }),
        async () => { throw new TypeError('fetch failed'); },
      ]) {
        const error = await createAppProfiles({ profileUrl: PROFILE_URL, fetchImpl }).fetchProfile('secret-token').catch(e => e);
        expect(error).toBeInstanceOf(Error);
        expect(error.message).not.toContain('secret-token');
      }
    });
  });

  describe('centralSignIn/adapters/rtdbProfiles', () => {
    it('sets the fields, the address and the time, and drops the single-aircraft fields', async () => {
      const update = jest.fn(async () => {});
      const ref = jest.fn(() => ({ update }));
      const profiles = createRtdbProfiles({ db: () => ({ ref }) });
      await profiles.takeOver('u1', { firstname: 'Roland', lastname: 'Muster', phone: null, aircrafts: [{ immatriculation: 'HBPIV' }] }, {
        email: 'pilot@example.com',
        now: () => new Date('2026-12-13T10:00:00.000Z'),
      });
      expect(ref).toHaveBeenCalledWith('profiles/u1');
      expect(update).toHaveBeenCalledWith({
        immatriculation: null,
        aircraftType: null,
        mtow: null,
        aircraftCategory: null,
        firstname: 'Roland',
        lastname: 'Muster',
        phone: null,
        aircrafts: [{ immatriculation: 'HBPIV' }],
        email: 'pilot@example.com',
        centralProfileSyncedAt: '2026-12-13T10:00:00.000Z',
      });
    });

    it('refuses a uid that is no database key', async () => {
      const profiles = createRtdbProfiles({ db: () => ({ ref: jest.fn() }) });
      for (const uid of ['', 'a/b', 'a.b', 42]) {
        await expect(profiles.takeOver(uid, {}, { email: 'x@example.com', now: () => new Date() })).rejects.toThrow('Invalid uid');
      }
    });
  });

  describe('centralSignIn/adapters/loginClient', () => {
    it('redeems the code as the public web client with the verifier', async () => {
      const fetchImpl = jest.fn(async () => jsonResponse(200, { id_token: 'id', access_token: 'at', token_type: 'Bearer' }));
      const client = createLoginClient({ ...CONFIG, fetchImpl });
      await expect(client.redeemCode({ code: CODE, codeVerifier: VERIFIER })).resolves.toEqual({ idToken: 'id', accessToken: 'at', scope: '' });
      fetchImpl.mockResolvedValueOnce(jsonResponse(200, { id_token: 'id', access_token: 'at', scope: 'pilot-profile:read' }));
      await expect(client.redeemCode({ code: CODE, codeVerifier: VERIFIER })).resolves.toEqual({ idToken: 'id', accessToken: 'at', scope: 'pilot-profile:read' });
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
      await expect(verifier.verify(signIdToken(keys.privateKey), { nonce: NONCE }))
        .resolves.toEqual({ sub: SUB, email: undefined, email_verified: undefined });
      await expect(verifier.verify(signIdToken(keys.privateKey, { email: 'pilot@example.com', email_verified: true }), { nonce: NONCE }))
        .resolves.toEqual({ sub: SUB, email: 'pilot@example.com', email_verified: true });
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
      await expect(users.signInFor('pilot@example.com')).resolves.toEqual({ uid: 'u1', token: 'custom' });
      expect(auth.createCustomToken).toHaveBeenCalledWith('u1', { email: 'pilot@example.com' });
    });

    it('creates the user when there is none', async () => {
      const auth = {
        getUserByEmail: jest.fn(async () => { throw Object.assign(new Error('none'), { code: 'auth/user-not-found' }); }),
        createUser: jest.fn(async ({ email }) => ({ uid: 'new', email, emailVerified: true })),
        createCustomToken: jest.fn(async () => 'custom'),
      };
      await createFirebaseUsers({ auth: () => auth }).signInFor('new@example.com');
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
