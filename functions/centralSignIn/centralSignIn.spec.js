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
const { signInTokenRequestOf } = require('./domain/signInTokenRequest');
const { signInWithAppToken } = require('./application/signInWithAppToken');
const { createSignInTokenVerifier } = require('./adapters/signInTokens');
const { createUsedSignInTokens } = require('./adapters/usedSignInTokens');
const { createProfileTokenVerifier } = require('./adapters/profileTokens');
const { takeOverAppProfile } = require('./application/takeOverAppProfile');
const { registerCentralSignInRoutes, centralSignInConfigOf } = require('./http/centralSignInRoutes');
const { listen } = require('../api/http/testing/listen');
const { createMemoryRtdb } = require('../testing/memoryRtdb');
const { racingDatabase } = require('../testing/racingDatabase');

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

// The generated config's centralLogin of the same instance.
const LOGIN = Object.freeze({
  issuer: CONFIG.issuer,
  jwksUri: CONFIG.jwksUri,
  audience: 'flightbox-lsxy-test',
});
const JTI = 'Qm9vZ2llV29vZ2llQm9vZ2llV29vZ2ll';
const NOW = 1_800_000_000_000;

// A sign-in token as the login issues it to the pilot app (services/login,
// tokenExchange.js): scope sign-in alone, 2 minutes, with a jti.
function signSignInToken(privateKey, claims = {}, { kid = 'k1', alg = 'ES256', typ = 'at+jwt', iat = Math.floor(NOW / 1000), lifetime = 120 } = {}) {
  const payload = {
    iss: LOGIN.issuer,
    aud: LOGIN.audience,
    sub: SUB,
    scope: 'sign-in',
    email: 'Pilot@Example.com',
    email_verified: true,
    jti: JTI,
    iat,
    exp: iat + lifetime,
    client_id: 'flightbox-app',
    act: { client_id: 'flightbox-app' },
    ...claims,
  };
  Object.keys(payload).forEach(key => payload[key] === undefined && delete payload[key]);
  // jsonwebtoken keeps a given iat, and adds one unless told not to.
  return jwt.sign(payload, privateKey, { algorithm: alg, header: { typ, kid, alg }, noTimestamp: payload.iat === undefined });
}

const PROFILE_URL = 'https://app.example.ch/flightbox/profile';

// A profile token as the login issues it to the pilot app for its link
// (services/login, tokenExchange.js): the pilot app's profile endpoint,
// scope pilot-profile:read alone, 2 minutes.
const signProfileToken = (privateKey, claims = {}, options = {}) =>
  signSignInToken(privateKey, { aud: PROFILE_URL, scope: 'pilot-profile:read', ...claims }, options);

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

    // Where the pilot app has no profile of the pilot yet, it asks the
    // other aerodromes first.
    describe('the time the pilot app has', () => {
      beforeEach(() => {
        jest.useFakeTimers();
        // The faked timers leave AbortSignal.timeout on the real clock.
        jest.spyOn(AbortSignal, 'timeout').mockImplementation(ms => {
          const controller = new AbortController();
          setTimeout(() => controller.abort(new DOMException('The operation timed out', 'TimeoutError')), ms);
          return controller.signal;
        });
      });
      afterEach(() => {
        AbortSignal.timeout.mockRestore();
        jest.useRealTimers();
      });

      // An endpoint that answers after `ms` unless the request is given up.
      const answeringAfter = ms => (url, { signal } = {}) => new Promise((resolve, reject) => {
        setTimeout(() => resolve(jsonResponse(200, { profile: { givenName: 'Roland' } })), ms);
        if (signal) {
          signal.addEventListener('abort', () => reject(signal.reason));
        }
      });
      const fetchProfile = fetchImpl => {
        const state = { outcome: 'waiting' };
        createAppProfiles({ profileUrl: PROFILE_URL, fetchImpl }).fetchProfile('secret-token')
          .then(profile => { state.outcome = profile; }, error => { state.outcome = error; });
        return state;
      };

      it('takes an answer that needs almost 20 seconds', async () => {
        const state = fetchProfile(answeringAfter(19_900));
        await jest.advanceTimersByTimeAsync(19_900);
        expect(state.outcome).toEqual({ givenName: 'Roland' });
      });

      it('gives up after 20 seconds, without the token in the message', async () => {
        const state = fetchProfile(answeringAfter(60_000));
        await jest.advanceTimersByTimeAsync(19_900);
        expect(state.outcome).toBe('waiting');
        await jest.advanceTimersByTimeAsync(100);
        expect(state.outcome).toBeInstanceOf(Error);
        expect(state.outcome.message).not.toContain('secret-token');
      });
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
      const ref = jest.fn();
      const profiles = createRtdbProfiles({ db: () => ({ ref }) });
      for (const uid of ['', 'a/b', 'a.b', 42]) {
        await expect(profiles.takeOver(uid, {}, { email: 'x@example.com', now: () => new Date() })).rejects.toThrow('Invalid uid');
        await expect(profiles.takeOverExisting(uid, {}, { email: 'x@example.com', now: () => new Date() }))
          .rejects.toThrow('Invalid uid');
      }
      expect(ref).not.toHaveBeenCalled();
    });

    const FIELDS = Object.freeze({
      firstname: 'Roland',
      lastname: 'Muster',
      phone: '+41 79 123 45 67',
      aircrafts: [{ immatriculation: 'HBPIV' }],
    });
    const OPTIONS = Object.freeze({ email: 'pilot@example.com', now: () => new Date('2026-12-13T10:00:00.000Z') });
    // What the takeover sets in any profile.
    const TAKEN_OVER = Object.freeze({
      firstname: 'Roland',
      lastname: 'Muster',
      phone: '+41 79 123 45 67',
      aircrafts: [{ immatriculation: 'HBPIV' }],
      email: 'pilot@example.com',
      centralProfileSyncedAt: '2026-12-13T10:00:00.000Z',
    });
    // Fields the takeover keeps, a key the API does not know included.
    const KEPT = Object.freeze({
      memberNr: '4711',
      language: 'en',
      privacyPolicyAcceptedAt: '2026-03-01T10:00:00.000Z',
      imported: { source: 'lsxy' },
    });
    const OTTO = Object.freeze({ firstname: 'Otto' });

    // /profiles/u1 holding `profile` (none when undefined), and another
    // pilot's profile.
    const databaseWith = profile => createMemoryRtdb({
      profiles: profile === undefined ? { u2: OTTO } : { u1: profile, u2: OTTO },
    });

    // The pilot app's PUT /app/profile (functions/pilotApp): the takeover,
    // but only into a profile stored already, checked and written in one
    // transaction (over the in-memory database, which runs it as the Admin
    // SDK does: first with null, again with the stored value).
    describe('takeOverExisting', () => {
      const takeOverExisting = (database, fields = FIELDS) =>
        createRtdbProfiles({ db: () => database }).takeOverExisting('u1', fields, OPTIONS);

      it.each([
        ['kept here alone', {
          ...KEPT,
          firstname: 'Roland',
          lastname: 'Hier',
          phone: '+41 79 000 00 00',
          email: 'roland@example.com',
          aircrafts: [{ immatriculation: 'HBABC', aircraftType: 'C172' }],
        }, { ...KEPT, ...TAKEN_OVER }],
        ['linked before', {
          ...KEPT,
          firstname: 'Roland',
          lastname: 'Alt',
          email: 'pilot@example.com',
          centralProfileSyncedAt: '2026-12-01T08:00:00.000Z',
        }, { ...KEPT, ...TAKEN_OVER }],
        ['with nothing but the language chosen here', { language: 'de' }, { language: 'de', ...TAKEN_OVER }],
        ['with an invalid mark of the sign-in', { firstname: 'Roland', centralProfileSyncedAt: true }, TAKEN_OVER],
        ['of the single-aircraft shape', {
          ...KEPT,
          immatriculation: 'HBABC',
          aircraftType: 'C172',
          mtow: 1043,
          aircraftCategory: 'Flugzeug',
        }, { ...KEPT, ...TAKEN_OVER }],
      ])('takes the app\'s profile over into a profile %s, as takeOver does', async (_, profile, expected) => {
        const database = databaseWith(profile);
        const updated = databaseWith(profile);

        await expect(takeOverExisting(database)).resolves.toBe(true);
        await createRtdbProfiles({ db: () => updated }).takeOver('u1', FIELDS, OPTIONS);

        expect(database.read('profiles/u1')).toStrictEqual(expected);
        expect(database.read('profiles')).toStrictEqual(updated.read('profiles'));
      });

      it('removes phone and aircraft the app does not have', async () => {
        const database = databaseWith({ ...KEPT, firstname: 'Roland', phone: '+41 79 000 00 00', aircrafts: [{ immatriculation: 'HBABC' }] });

        await expect(takeOverExisting(database, { firstname: 'Roland', lastname: 'Muster', phone: null, aircrafts: null }))
          .resolves.toBe(true);

        expect(database.read('profiles/u1')).toStrictEqual({
          ...KEPT,
          firstname: 'Roland',
          lastname: 'Muster',
          email: 'pilot@example.com',
          centralProfileSyncedAt: '2026-12-13T10:00:00.000Z',
        });
      });

      it('writes nothing where there is no profile: none comes into being', async () => {
        const database = databaseWith(undefined);

        await expect(takeOverExisting(database)).resolves.toBe(false);

        expect(database.read('')).toStrictEqual({ profiles: { u2: OTTO } });
      });

      it.each([
        ['a text', 'Roland Muster'],
        ['an empty text', ''],
        ['a number', 42],
        ['zero', 0],
        ['true', true],
        ['false', false],
        ['a list', [{ firstname: 'Roland', lastname: 'Hier' }]],
      ])('leaves a stored value that is no profile as it is (%s)', async (_, stored) => {
        const database = databaseWith(stored);

        await expect(takeOverExisting(database)).resolves.toBe(false);

        expect(database.read('')).toStrictEqual({ profiles: { u1: stored, u2: OTTO } });
      });

      // A profile removed between the transaction's read and its write
      // (the pilot cleared it through the account API, an admin deleted
      // it) does not come into being again with the takeover's fields.
      it('creates nothing where the profile is removed while it is taken over', async () => {
        const memory = databaseWith({ ...KEPT, firstname: 'Roland' });
        const { db, attempts } = racingDatabase(memory, (current, database, path) => {
          if (current !== null) {
            database.ref(path).remove();
          }
        });

        await expect(createRtdbProfiles({ db }).takeOverExisting('u1', FIELDS, OPTIONS)).resolves.toBe(false);

        expect(attempts).toContainEqual({ ...KEPT, firstname: 'Roland' });
        expect(attempts[attempts.length - 1]).toBeNull();
        expect(memory.read('')).toStrictEqual({ profiles: { u2: OTTO } });
      });

      it('takes over on top of what is written meanwhile, keeping it', async () => {
        const memory = databaseWith({ ...KEPT, firstname: 'Roland' });
        const { db, attempts } = racingDatabase(memory, (current, database, path) => {
          if (current !== null && current.language === 'en') {
            database.ref(`${path}/language`).set('de');
          }
        });

        await expect(createRtdbProfiles({ db }).takeOverExisting('u1', FIELDS, OPTIONS)).resolves.toBe(true);

        expect(attempts[attempts.length - 1]).toStrictEqual({ ...KEPT, firstname: 'Roland', language: 'de' });
        expect(memory.read('profiles/u1')).toStrictEqual({ ...KEPT, ...TAKEN_OVER, language: 'de' });
      });

      it('passes a failing transaction on', async () => {
        const database = databaseWith({ ...KEPT, firstname: 'Roland' });
        database.failOn('profiles', 'transaction', new Error('database down'));

        await expect(takeOverExisting(database)).rejects.toThrow('database down');
        expect(database.read('profiles/u1')).toStrictEqual({ ...KEPT, firstname: 'Roland' });
      });
    });

    // The login's code of a pilot signed in here already (POST
    // /auth/central/profile): the takeover, but only into an empty profile.
    // The page waits some seconds only, or was reloaded: what the pilot
    // saved meanwhile stays.
    describe('takeOverEmpty', () => {
      const PHONE = '+41 79 000 00 00';
      const takeOverEmpty = (database, fields = FIELDS) =>
        createRtdbProfiles({ db: () => database }).takeOverEmpty('u1', fields, OPTIONS);

      it.each([
        ['none stored', undefined],
        ['the language alone', { language: 'de' }],
        ['all that does not count', { ...KEPT, email: 'roland@example.com' }],
        ['blank texts', { ...KEPT, firstname: ' ', lastname: '', phone: '  ' }],
        ['texts that are none', { ...KEPT, firstname: 1, lastname: true, phone: 791234567 }],
        ['aircraft without a registration', { ...KEPT, aircrafts: [{ aircraftType: 'C172' }, { immatriculation: '', mtow: 1043 }] }],
        ['a list with gaps without a registration', { ...KEPT, aircrafts: { 1: { aircraftType: 'C172' }, 4: { mtow: 1043 } } }],
        ['the single-aircraft fields without a registration', { ...KEPT, aircraftType: 'C172', mtow: 1043 }],
      ])('takes the app\'s profile over into an empty one, as takeOver does: %s', async (_, profile) => {
        const database = databaseWith(profile);
        const updated = databaseWith(profile);

        await expect(takeOverEmpty(database)).resolves.toBe(true);
        await createRtdbProfiles({ db: () => updated }).takeOver('u1', FIELDS, OPTIONS);

        expect(database.read('')).toStrictEqual(updated.read(''));
      });

      it('takes over without phone and aircraft where the app has none', async () => {
        const database = databaseWith({ ...KEPT, phone: ' ', aircrafts: [{ aircraftType: 'C172' }] });

        await expect(takeOverEmpty(database, { firstname: 'Roland', lastname: 'Muster', phone: null, aircrafts: null }))
          .resolves.toBe(true);

        expect(database.read('profiles/u1')).toStrictEqual({
          ...KEPT,
          firstname: 'Roland',
          lastname: 'Muster',
          email: 'pilot@example.com',
          centralProfileSyncedAt: '2026-12-13T10:00:00.000Z',
        });
      });

      it.each([
        ['a first name', { firstname: 'Roland' }],
        ['a last name', { lastname: 'Hier' }],
        ['a phone', { phone: PHONE }],
        ['an aircraft', { aircrafts: [{ immatriculation: 'HBABC' }] }],
        ['an aircraft after an empty entry', { aircrafts: [null, { aircraftType: 'C172' }, { immatriculation: 'HBABC' }] }],
        ['an aircraft in a list with gaps', { aircrafts: { 1: { aircraftType: 'C172' }, 4: { immatriculation: 'HBABC' } } }],
        ['an aircraft of the single-aircraft shape', { immatriculation: 'HBABC', aircraftType: 'C172', mtow: 1043 }],
        ['the pilot app\'s profile', { firstname: 'Roland', lastname: 'Alt', centralProfileSyncedAt: '2026-12-01T08:00:00.000Z' }],
        ['nothing but the mark of the pilot app\'s', { centralProfileSyncedAt: '2026-12-01T08:00:00.000Z' }],
      ])('leaves a profile with %s as it is', async (_, saved) => {
        const database = databaseWith({ ...KEPT, ...saved });

        await expect(takeOverEmpty(database)).resolves.toBe(false);

        expect(database.read('')).toStrictEqual({ profiles: { u1: { ...KEPT, ...saved }, u2: OTTO } });
      });

      it.each([
        ['none stored', undefined],
        ['an empty one', { language: 'en' }],
      ])('leaves what the pilot saves between two runs of the transaction (before: %s)', async (_, profile) => {
        const memory = databaseWith(profile);
        const before = memory.read('profiles/u1');
        const { db, attempts } = racingDatabase(memory, (current, database, path) => {
          if (JSON.stringify(current) === JSON.stringify(before)) {
            database.ref(`${path}/phone`).set(PHONE);
          }
        });

        await expect(createRtdbProfiles({ db }).takeOverEmpty('u1', FIELDS, OPTIONS)).resolves.toBe(false);

        expect(attempts).toContainEqual(before);
        expect(memory.read('')).toStrictEqual({ profiles: { u1: { ...profile, phone: PHONE }, u2: OTTO } });
      });

      it('takes over on top of what is written meanwhile while the profile stays empty', async () => {
        const memory = databaseWith(KEPT);
        const { db, attempts } = racingDatabase(memory, (current, database, path) => {
          if (current !== null && current.language === 'en') {
            database.ref(`${path}/language`).set('de');
          }
        });

        await expect(createRtdbProfiles({ db }).takeOverEmpty('u1', FIELDS, OPTIONS)).resolves.toBe(true);

        expect(attempts).toContainEqual(KEPT);
        expect(memory.read('profiles/u1')).toStrictEqual({ ...KEPT, ...TAKEN_OVER, language: 'de' });
      });

      it('passes a failing transaction on', async () => {
        const database = databaseWith(KEPT);
        database.failOn('profiles', 'transaction', new Error('database down'));

        await expect(takeOverEmpty(database)).rejects.toThrow('database down');
        expect(database.read('profiles/u1')).toStrictEqual(KEPT);
      });

      it('refuses a uid that is no database key', async () => {
        const database = databaseWith(undefined);
        for (const uid of ['', 'a/b', 'a.b', 42]) {
          await expect(createRtdbProfiles({ db: () => database }).takeOverEmpty(uid, FIELDS, OPTIONS)).rejects.toThrow('Invalid uid');
        }
        expect(database.read('')).toStrictEqual({ profiles: { u2: OTTO } });
      });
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

  describe('centralSignIn/domain/signInTokenRequest', () => {
    const TOKEN = 'eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJ4In0.c2lnbmF0dXJl';

    it('takes a JWT', () => {
      expect(signInTokenRequestOf({ token: TOKEN })).toEqual({ token: TOKEN });
    });

    it.each([
      ['no object', null],
      ['an array', [TOKEN]],
      ['no token', {}],
      ['a number', { token: 1 }],
      ['no JWT', { token: 'not-a-jwt' }],
      ['a JWT with a space', { token: `${TOKEN} ` }],
      ['a token too long', { token: `${TOKEN}${'a'.repeat(4096)}` }],
    ])('refuses %s', (label, body) => {
      expect(signInTokenRequestOf(body)).toBeNull();
    });
  });

  describe('centralSignIn/adapters/signInTokens', () => {
    let keys;
    let fetchImpl;
    let verifier;

    beforeEach(() => {
      keys = keyPair();
      const jwks = { keys: [publicJwk(keys.publicKey, 'k1')] };
      fetchImpl = jest.fn(async () => jsonResponse(200, jwks));
      verifier = createSignInTokenVerifier({ ...LOGIN, fetchImpl, now: () => NOW });
    });

    it('accepts a sign-in token of the login for this instance', async () => {
      await expect(verifier.verify(signSignInToken(keys.privateKey))).resolves.toEqual({
        sub: SUB, email: 'Pilot@Example.com', jti: JTI, exp: Math.floor(NOW / 1000) + 120,
      });
      expect(fetchImpl).toHaveBeenCalledWith(LOGIN.jwksUri, expect.anything());
    });

    it('accepts one a few seconds old or from a clock a little ahead', async () => {
      await expect(verifier.verify(signSignInToken(keys.privateKey, {}, { iat: NOW / 1000 - 100 }))).resolves.toBeTruthy();
      await expect(verifier.verify(signSignInToken(keys.privateKey, {}, { iat: NOW / 1000 + 4 }))).resolves.toBeTruthy();
    });

    it.each([
      ['an expired token', () => signSignInToken(keys.privateKey, {}, { iat: NOW / 1000 - 130 })],
      ['a token issued in the future', () => signSignInToken(keys.privateKey, {}, { iat: NOW / 1000 + 60 })],
      ['a token that lives longer than 2 minutes', () => signSignInToken(keys.privateKey, {}, { lifetime: 121 })],
      ['a token of an MCP client exchanged by the pilot app', () => signSignInToken(keys.privateKey, {
        act: { client_id: 'flightbox-app', act: { client_id: 'mcp-client' } },
      })],
      ['a token of another client', () => signSignInToken(keys.privateKey, { act: { client_id: 'mcp-client' } })],
      ['a token without actor', () => signSignInToken(keys.privateKey, { act: undefined })],
      ['a token without client_id', () => signSignInToken(keys.privateKey, { client_id: undefined })],
      ['a token without iat', () => signSignInToken(keys.privateKey, { iat: undefined })],
      ['a token without exp', () => signSignInToken(keys.privateKey, { exp: undefined })],
      ['another instance', () => signSignInToken(keys.privateKey, { aud: 'flightbox-lszz-test' })],
      ['this instance among others', () => signSignInToken(keys.privateKey, { aud: [LOGIN.audience, 'flightbox-lszz-test'] })],
      ['the web client (an ID token)', () => signSignInToken(keys.privateKey, { aud: CONFIG.clientId })],
      ['another issuer', () => signSignInToken(keys.privateKey, { iss: 'https://evil.example' })],
      ['an API token (movements:write)', () => signSignInToken(keys.privateKey, { scope: 'movements:write' })],
      ['sign-in with other scopes', () => signSignInToken(keys.privateKey, { scope: 'sign-in movements:write' })],
      ['no scope', () => signSignInToken(keys.privateKey, { scope: undefined })],
      ['no jti', () => signSignInToken(keys.privateKey, { jti: undefined })],
      ['a jti that is no database key', () => signSignInToken(keys.privateKey, { jti: 'abc/def.ghi$jkl[mno]' })],
      ['a short jti', () => signSignInToken(keys.privateKey, { jti: 'abc' })],
      ['an unverified e-mail', () => signSignInToken(keys.privateKey, { email_verified: false })],
      ['no e-mail', () => signSignInToken(keys.privateKey, { email: undefined })],
      ['a malformed subject', () => signSignInToken(keys.privateKey, { sub: 'a b' })],
      ['an ID token (typ JWT)', () => signSignInToken(keys.privateKey, {}, { typ: 'JWT' })],
      ['another key', () => signSignInToken(keyPair().privateKey)],
      ['an unknown kid', () => signSignInToken(keys.privateKey, {}, { kid: 'k2' })],
      ['no JWT', () => 'not-a-jwt'],
    ])('rejects %s', async (label, token) => {
      await expect(verifier.verify(token())).rejects.toBeInstanceOf(CentralSignInRejected);
    });

    it('rejects HS256 tokens, also with the public key as secret', async () => {
      const secret = keys.publicKey.export({ format: 'pem', type: 'spki' });
      const token = jwt.sign({ iss: LOGIN.issuer, aud: LOGIN.audience, sub: SUB, scope: 'sign-in', jti: JTI }, secret, {
        algorithm: 'HS256', header: { typ: 'at+jwt', kid: 'k1', alg: 'HS256' },
      });
      await expect(verifier.verify(token)).rejects.toThrow('algorithm');
    });

    it('fails as an internal error when the keys cannot be fetched', async () => {
      const failing = createSignInTokenVerifier({
        ...LOGIN, fetchImpl: async () => { throw new Error('offline'); }, now: () => NOW,
      });
      const error = await failing.verify(signSignInToken(keys.privateKey)).catch(e => e);
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(CentralSignInRejected);
    });
  });

  describe('centralSignIn/adapters/profileTokens', () => {
    let keys;
    let verifier;

    beforeEach(() => {
      keys = keyPair();
      const jwks = { keys: [publicJwk(keys.publicKey, 'k1')] };
      verifier = createProfileTokenVerifier({
        issuer: LOGIN.issuer, jwksUri: LOGIN.jwksUri, profileUrl: PROFILE_URL,
        fetchImpl: async () => jsonResponse(200, jwks), now: () => NOW,
      });
    });

    it('accepts a profile token of the pilot app\'s link', async () => {
      await expect(verifier.verify(signProfileToken(keys.privateKey))).resolves.toEqual({
        sub: SUB, email: 'Pilot@Example.com', jti: JTI, exp: Math.floor(NOW / 1000) + 120,
      });
    });

    it.each([
      ['a sign-in token', () => signSignInToken(keys.privateKey)],
      ['the web client\'s own token (silent sign-in)', () => signProfileToken(keys.privateKey, {
        client_id: CONFIG.clientId, act: undefined,
      })],
      ['a token of an MCP client exchanged by the pilot app', () => signProfileToken(keys.privateKey, {
        act: { client_id: 'flightbox-app', act: { client_id: 'mcp-client' } },
      })],
      ['another endpoint', () => signProfileToken(keys.privateKey, { aud: 'https://app.example.ch/mcp' })],
      ['pilot-profile:read with other scopes', () => signProfileToken(keys.privateKey, { scope: 'pilot-profile:read sign-in' })],
      ['a token that lives longer than 2 minutes', () => signProfileToken(keys.privateKey, {}, { lifetime: 300 })],
      ['an expired token', () => signProfileToken(keys.privateKey, {}, { iat: NOW / 1000 - 130 })],
      ['an unverified e-mail', () => signProfileToken(keys.privateKey, { email_verified: false })],
      ['another key', () => signProfileToken(keyPair().privateKey)],
    ])('rejects %s', async (label, token) => {
      const error = await verifier.verify(token()).catch(e => e);
      expect(error).toBeInstanceOf(CentralSignInRejected);
      expect(error.message).toMatch(/^profile token: /);
    });
  });

  describe('centralSignIn/application/takeOverAppProfile', () => {
    const CLAIMS = Object.freeze({ sub: SUB, email: 'Pilot@Example.com', jti: JTI, exp: 1_800_000_120 });
    const SESSION = Object.freeze({ uid: 'u1', email: 'pilot@example.com', emailVerified: true });
    const APP_PROFILE = Object.freeze({
      givenName: 'Roland', familyName: 'Muster', phone: '+41 79 000 00 00', aircraft: [{ immatriculation: 'HB-PIV' }],
    });
    let profileTokens;
    let appProfiles;
    let profiles;
    const run = (session = SESSION) => takeOverAppProfile({
      request: { token: 't' }, session, profileTokens, appProfiles, profiles, now: () => new Date(NOW),
    });

    beforeEach(() => {
      profileTokens = { verify: jest.fn(async () => CLAIMS) };
      appProfiles = { fetchProfile: jest.fn(async () => APP_PROFILE) };
      profiles = { takeOver: jest.fn(async () => {}) };
    });

    it('reads the pilot app\'s profile with the token and takes it over for the session\'s user', async () => {
      await expect(run()).resolves.toEqual({ applied: true });
      expect(profileTokens.verify).toHaveBeenCalledWith('t');
      expect(appProfiles.fetchProfile).toHaveBeenCalledWith('t');
      expect(profiles.takeOver).toHaveBeenCalledWith('u1', {
        firstname: 'Roland', lastname: 'Muster', phone: '+41 79 000 00 00', aircrafts: [{ immatriculation: 'HB-PIV' }],
      }, expect.objectContaining({ email: 'pilot@example.com' }));
      expect(profiles.takeOver.mock.calls[0][2].now()).toEqual(new Date(NOW));
    });

    it.each([
      ['another account', { ...SESSION, email: 'other@example.com' }],
      ['an unverified address', { ...SESSION, emailVerified: false }],
      ['no address', { ...SESSION, email: null }],
    ])('changes nothing for a session of %s', async (label, session) => {
      await expect(run(session)).rejects.toThrow(new CentralSignInRejected('profile token: another account'));
      expect(appProfiles.fetchProfile).not.toHaveBeenCalled();
      expect(profiles.takeOver).not.toHaveBeenCalled();
    });

    it('asks the pilot app nothing when the token does not hold', async () => {
      profileTokens.verify.mockRejectedValue(new CentralSignInRejected('profile token: expired'));
      await expect(run()).rejects.toBeInstanceOf(CentralSignInRejected);
      expect(appProfiles.fetchProfile).not.toHaveBeenCalled();
    });

    it('keeps the profile here when the pilot app has none, or none with a name', async () => {
      appProfiles.fetchProfile.mockResolvedValue(null);
      await expect(run()).resolves.toEqual({ applied: false, reason: 'no-profile' });
      appProfiles.fetchProfile.mockResolvedValue({ phone: '+41 79 000 00 00', aircraft: [] });
      await expect(run()).resolves.toEqual({ applied: false, reason: 'no-profile' });
      expect(profiles.takeOver).not.toHaveBeenCalled();
    });

    it('fails when the pilot app cannot be reached, changing nothing', async () => {
      appProfiles.fetchProfile.mockRejectedValue(new Error('Profile request answered 503'));
      await expect(run()).rejects.toThrow('Profile request answered 503');
      expect(profiles.takeOver).not.toHaveBeenCalled();
    });

    // The web app of a pilot who is signed in already asks the login
    // itself (prompt=none) and sends its code instead of a token.
    describe('with the login\'s code', () => {
      const TOKENS = Object.freeze({
        idToken: 'id-token', accessToken: 'access-token', scope: 'openid email pilot-profile:read',
      });
      const IDENTITY = Object.freeze({ sub: SUB, email: ' Pilot@Example.com ', email_verified: true });
      let login;
      let idTokens;
      const runWithCode = (session = SESSION) => takeOverAppProfile({
        request: REQUEST, session, login, idTokens, profileTokens, appProfiles, profiles, now: () => new Date(NOW),
      });

      beforeEach(() => {
        login = {
          redeemCode: jest.fn(async () => TOKENS),
          // Would tell the address without the scope
          userinfo: jest.fn(async () => ({ sub: SUB, email: 'pilot@example.com', email_verified: true })),
        };
        idTokens = { verify: jest.fn(async () => IDENTITY) };
        profileTokens.verify.mockRejectedValue(new Error('No profile token in this request'));
        // The page did not wait for it, or was reloaded: with a code only
        // into an empty profile
        profiles.takeOverEmpty = jest.fn(async () => true);
      });

      const expectNothingWritten = () => {
        expect(profiles.takeOver).not.toHaveBeenCalled();
        expect(profiles.takeOverEmpty).not.toHaveBeenCalled();
      };
      const expectNothingDone = () => {
        expect(appProfiles.fetchProfile).not.toHaveBeenCalled();
        expectNothingWritten();
      };

      it('redeems it, checks the ID token and takes the profile over into an empty one with the access token', async () => {
        await expect(runWithCode()).resolves.toEqual({ applied: true });
        expect(login.redeemCode).toHaveBeenCalledTimes(1);
        expect(login.redeemCode).toHaveBeenCalledWith({ code: CODE, codeVerifier: VERIFIER });
        expect(idTokens.verify).toHaveBeenCalledWith('id-token', { nonce: NONCE });
        expect(appProfiles.fetchProfile).toHaveBeenCalledWith('access-token');
        expect(profiles.takeOverEmpty).toHaveBeenCalledTimes(1);
        expect(profiles.takeOverEmpty).toHaveBeenCalledWith('u1', {
          firstname: 'Roland', lastname: 'Muster', phone: '+41 79 000 00 00', aircrafts: [{ immatriculation: 'HB-PIV' }],
        }, expect.objectContaining({ email: 'pilot@example.com' }));
        expect(profiles.takeOverEmpty.mock.calls[0][2].now()).toEqual(new Date(NOW));
        expect(profiles.takeOver).not.toHaveBeenCalled();
        expect(profileTokens.verify).not.toHaveBeenCalled();
      });

      it('says so when the profile here is not empty', async () => {
        profiles.takeOverEmpty.mockResolvedValue(false);
        await expect(runWithCode()).resolves.toEqual({ applied: false, reason: 'not-empty' });
        expect(profiles.takeOver).not.toHaveBeenCalled();
      });

      it('compares the addresses normalized', async () => {
        await expect(runWithCode({ ...SESSION, email: 'PILOT@example.com' })).resolves.toEqual({ applied: true });
        expect(profiles.takeOverEmpty).toHaveBeenCalledWith('u1', expect.anything(), expect.objectContaining({ email: 'pilot@example.com' }));
      });

      it.each([
        ['another account', { ...SESSION, email: 'other@example.com' }],
        ['an unverified address', { ...SESSION, emailVerified: false }],
        ['no address', { ...SESSION, email: null, emailVerified: false }],
      ])('changes nothing for a session of %s', async (label, session) => {
        await expect(runWithCode(session)).rejects.toBeInstanceOf(CentralSignInRejected);
        expectNothingDone();
      });

      it.each([
        ['of another account', { sub: SUB, email: 'other@example.com', email_verified: true }],
        ['with an unverified address', { sub: SUB, email: 'pilot@example.com', email_verified: false }],
        ['whose verified flag is no boolean', { sub: SUB, email: 'pilot@example.com', email_verified: 'true' }],
        ['without verified flag', { sub: SUB, email: 'pilot@example.com' }],
        ['without address', { sub: SUB, email_verified: true }],
        ['with an unusable address', { sub: SUB, email: 'a,b@example.com', email_verified: true }],
      ])('changes nothing with an ID token %s', async (label, identity) => {
        idTokens.verify.mockResolvedValue(identity);
        await expect(runWithCode()).rejects.toBeInstanceOf(CentralSignInRejected);
        expectNothingDone();
      });

      it('takes two missing addresses for no match', async () => {
        idTokens.verify.mockResolvedValue({ sub: SUB, email_verified: true });
        await expect(runWithCode({ uid: 'u1', email: null, emailVerified: true })).rejects.toBeInstanceOf(CentralSignInRejected);
        expectNothingDone();
      });

      it.each([
        ['none', ''],
        ['missing', undefined],
        ['the identity alone', 'openid email'],
        ['one whose name begins the same', 'openid email pilot-profile:read-all'],
      ])('changes nothing when the login did not allow the profile (scope %s)', async (label, scope) => {
        login.redeemCode.mockResolvedValue({ ...TOKENS, scope });
        await expect(runWithCode()).rejects.toBeInstanceOf(CentralSignInRejected);
        expectNothingDone();
      });

      it('changes nothing when the login refuses the code or the ID token does not hold', async () => {
        login.redeemCode.mockRejectedValueOnce(new CentralSignInRejected('token request: invalid_grant'));
        await expect(runWithCode()).rejects.toBeInstanceOf(CentralSignInRejected);
        idTokens.verify.mockRejectedValueOnce(new CentralSignInRejected('ID token: nonce'));
        await expect(runWithCode()).rejects.toBeInstanceOf(CentralSignInRejected);
        expectNothingDone();
      });

      it('keeps the profile here when the pilot app has none, or none with a name', async () => {
        appProfiles.fetchProfile.mockResolvedValueOnce(null);
        await expect(runWithCode()).resolves.toEqual({ applied: false, reason: 'no-profile' });
        appProfiles.fetchProfile.mockResolvedValueOnce({ givenName: 'Roland', familyName: ' ', aircraft: [] });
        await expect(runWithCode()).resolves.toEqual({ applied: false, reason: 'no-profile' });
        expectNothingWritten();
      });

      it('fails, not as a refusal, when the login or the pilot app cannot be reached, changing nothing', async () => {
        login.redeemCode.mockRejectedValueOnce(new Error('Token request answered 502'));
        const noLogin = await runWithCode().catch(error => error);
        expect(noLogin.message).toBe('Token request answered 502');
        expect(noLogin).not.toBeInstanceOf(CentralSignInRejected);
        appProfiles.fetchProfile.mockRejectedValueOnce(new Error('Profile request answered 503'));
        const noApp = await runWithCode().catch(error => error);
        expect(noApp.message).toBe('Profile request answered 503');
        expect(noApp).not.toBeInstanceOf(CentralSignInRejected);
        expectNothingWritten();
      });
    });
  });

  describe('centralSignIn/adapters/usedSignInTokens', () => {
    // The admin SDK's transaction: runs the update on the stored value.
    function fakeDb() {
      const data = {};
      const ref = path => ({
        child: key => ref(`${path}/${key}`),
        transaction: async update => {
          const key = path.split('/')[1];
          const next = update(data[key] === undefined ? null : data[key]);
          if (next === undefined) {
            return { committed: false };
          }
          data[key] = next;
          return { committed: true };
        },
        orderByChild: field => ({
          endAt: max => ({
            limitToFirst: () => ({
              once: async () => ({
                forEach: visit => Object.entries(data)
                  .filter(([, value]) => value[field] <= max)
                  .forEach(([key]) => visit({ key })),
              }),
            }),
          }),
        }),
        update: async updates => {
          Object.entries(updates).forEach(([key, value]) => {
            if (value === null) {
              delete data[key];
            }
          });
        },
      });
      return { data, db: () => ({ ref }) };
    }

    it('takes a jti once only, with its expiry', async () => {
      const { data, db } = fakeDb();
      const used = createUsedSignInTokens({ db, now: () => NOW });
      await expect(used.takeOnce(JTI, 1_800_000_120)).resolves.toBe(true);
      await expect(used.takeOnce(JTI, 1_800_000_120)).resolves.toBe(false);
      await expect(used.takeOnce('other-token-id-0000', 1_800_000_120)).resolves.toBe(true);
      expect(data[JTI]).toEqual({ expiry: 1_800_000_120_000 });
    });

    it('removes entries a minute after their token expired', async () => {
      const { data, db } = fakeDb();
      const used = createUsedSignInTokens({ db, now: () => NOW });
      await used.takeOnce('expired-long-ago-0000', NOW / 1000 - 61);
      await used.takeOnce('expired-just-now-0000', NOW / 1000 - 30);
      await used.takeOnce(JTI, NOW / 1000 + 120);
      await used.removeExpired();
      expect(Object.keys(data).sort()).toEqual([JTI, 'expired-just-now-0000'].sort());
    });
  });

  describe('centralSignIn/application/signInWithAppToken', () => {
    const CLAIMS = Object.freeze({ sub: SUB, email: ' Pilot@Example.com ', jti: JTI, exp: 1_800_000_120 });
    let tokens;
    let usedTokens;
    let users;

    beforeEach(() => {
      tokens = { verify: jest.fn(async () => CLAIMS) };
      usedTokens = { takeOnce: jest.fn(async () => true), removeExpired: jest.fn(async () => {}) };
      users = { signInFor: jest.fn(async () => ({ uid: 'u1', token: 'custom' })) };
    });

    it('checks the token, takes it and signs in the user with its address', async () => {
      await expect(signInWithAppToken({ request: { token: 't' }, tokens, usedTokens, users }))
        .resolves.toEqual({ token: 'custom', sub: SUB });
      expect(tokens.verify).toHaveBeenCalledWith('t');
      expect(usedTokens.takeOnce).toHaveBeenCalledWith(JTI, CLAIMS.exp);
      expect(users.signInFor).toHaveBeenCalledWith('pilot@example.com');
      expect(usedTokens.takeOnce.mock.invocationCallOrder[0]).toBeLessThan(users.signInFor.mock.invocationCallOrder[0]);
      expect(usedTokens.removeExpired).toHaveBeenCalled();
    });

    it('signs no one in with a token used before', async () => {
      usedTokens.takeOnce.mockResolvedValue(false);
      await expect(signInWithAppToken({ request: { token: 't' }, tokens, usedTokens, users }))
        .rejects.toThrow(new CentralSignInRejected('sign-in token: used before'));
      expect(users.signInFor).not.toHaveBeenCalled();
    });

    it('takes nothing when the token does not hold', async () => {
      tokens.verify.mockRejectedValue(new CentralSignInRejected('sign-in token: expired'));
      await expect(signInWithAppToken({ request: { token: 't' }, tokens, usedTokens, users }))
        .rejects.toBeInstanceOf(CentralSignInRejected);
      expect(usedTokens.takeOnce).not.toHaveBeenCalled();
      expect(users.signInFor).not.toHaveBeenCalled();
    });

    it('signs no one in with an address that is none', async () => {
      tokens.verify.mockResolvedValue({ ...CLAIMS, email: 'not an address' });
      await expect(signInWithAppToken({ request: { token: 't' }, tokens, usedTokens, users }))
        .rejects.toBeInstanceOf(CentralSignInRejected);
      expect(usedTokens.takeOnce).not.toHaveBeenCalled();
    });

    it('signs in all the same when the cleanup fails', async () => {
      usedTokens.removeExpired.mockRejectedValue(new Error('offline'));
      const onCleanupFailure = jest.fn();
      await expect(signInWithAppToken({ request: { token: 't' }, tokens, usedTokens, users, onCleanupFailure }))
        .resolves.toEqual({ token: 'custom', sub: SUB });
      expect(onCleanupFailure).toHaveBeenCalledWith(new Error('offline'));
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

    // The guest and kiosk users can carry an address their sessions set,
    // which nobody proved there: the login's verified address moves it off
    // the shared user and signs its owner in with an own user, never as the
    // shared session, and ends no sessions. Refusing the address instead
    // would lock its owner out for good.
    describe('an address on a shared user', () => {
      let warn;

      beforeEach(() => {
        warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
      });

      afterEach(() => {
        warn.mockRestore();
      });

      const authWith = (uid, emailVerified) => ({
        getUserByEmail: jest.fn(async () => ({ uid, email: 'pilot@example.com', emailVerified })),
        createUser: jest.fn(async ({ email }) => ({ uid: 'new', email, emailVerified: true })),
        updateUser: jest.fn(async (id, props) => ({ uid: id, ...props })),
        revokeRefreshTokens: jest.fn(async () => undefined),
        createCustomToken: jest.fn(async () => 'custom'),
      });

      it.each([
        ['guest', true],
        ['guest', false],
        ['kiosk', true],
        ['kiosk', false],
      ])('moves it off the shared %s user and signs its owner in (verified: %s)', async (uid, emailVerified) => {
        const auth = authWith(uid, emailVerified);
        const users = createFirebaseUsers({ auth: () => auth });

        await expect(users.signInFor('pilot@example.com')).resolves.toEqual({ uid: 'new', token: 'custom' });
        expect(auth.updateUser).toHaveBeenCalledTimes(1);
        expect(auth.updateUser).toHaveBeenCalledWith(uid, {
          email: expect.stringMatching(/@shared-session\.invalid$/),
          emailVerified: false,
        });
        expect(auth.createUser).toHaveBeenCalledWith({ email: 'pilot@example.com', emailVerified: true });
        expect(auth.revokeRefreshTokens).not.toHaveBeenCalled();
        expect(auth.createCustomToken).toHaveBeenCalledTimes(1);
        expect(auth.createCustomToken).toHaveBeenCalledWith('new', { email: 'pilot@example.com' });
        expect(JSON.stringify(warn.mock.calls)).not.toContain('pilot@example.com');
      });

      // Fails closed: the routes answer their usual 401
      it.each(['guest', 'kiosk'])('refuses the address when it cannot be moved off the shared %s user', async uid => {
        const auth = authWith(uid, true);
        auth.updateUser.mockRejectedValue(Object.assign(new Error('internal'), { code: 'auth/internal-error' }));
        const users = createFirebaseUsers({ auth: () => auth });

        const failure = users.signInFor('pilot@example.com');
        await expect(failure).rejects.toBeInstanceOf(CentralSignInRejected);
        await expect(failure).rejects.toThrow('shared session');
        expect(auth.createUser).not.toHaveBeenCalled();
        expect(auth.revokeRefreshTokens).not.toHaveBeenCalled();
        expect(auth.createCustomToken).not.toHaveBeenCalled();
        expect(JSON.stringify(warn.mock.calls)).not.toContain('pilot@example.com');
      });
    });

    it('passes other failures of the lookup on', async () => {
      const failure = Object.assign(new Error('quota'), { code: 'auth/quota-exceeded' });
      const auth = { getUserByEmail: jest.fn(async () => { throw failure; }), createCustomToken: jest.fn() };

      await expect(createFirebaseUsers({ auth: () => auth }).signInFor('pilot@example.com')).rejects.toBe(failure);
      expect(auth.createCustomToken).not.toHaveBeenCalled();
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

    describe('POST /auth/central/token', () => {
      const TOKEN = 'eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJ4In0.c2lnbmF0dXJl';

      const startWithToken = async tokenSignIn => {
        const app = express();
        registerCentralSignInRoutes(app, { centralSignIn: CONFIG, centralLogin: LOGIN }, { signIn: jest.fn(), tokenSignIn });
        server = await listen(app);
      };

      it('answers the custom token, also under /api, never cached', async () => {
        const tokenSignIn = jest.fn(async () => 'custom-token');
        await startWithToken(tokenSignIn);
        for (const path of ['/auth/central/token', '/api/auth/central/token']) {
          const response = await post(path, { token: TOKEN });
          expect(response.status).toBe(200);
          expect(response.headers.get('cache-control')).toBe('no-store');
          expect(await response.json()).toEqual({ token: 'custom-token' });
        }
        expect(tokenSignIn).toHaveBeenCalledWith({ token: TOKEN });
      });

      it('answers 400 to a malformed body', async () => {
        const tokenSignIn = jest.fn();
        await startWithToken(tokenSignIn);
        expect((await post('/auth/central/token', { token: 'x' })).status).toBe(400);
        expect((await post('/auth/central/token', REQUEST)).status).toBe(400);
        expect((await post('/auth/central/token', { token: `${TOKEN}${'a'.repeat(5000)}` })).status).toBe(400);
        expect(tokenSignIn).not.toHaveBeenCalled();
      });

      it('answers 401 without details to a token that does not hold, and logs neither it nor the reason\'s token', async () => {
        await startWithToken(async () => { throw new CentralSignInRejected('sign-in token: used before'); });
        const response = await post('/auth/central/token', { token: TOKEN });
        expect(response.status).toBe(401);
        expect((await response.json()).error.details).toEqual({ reason: 'sign-in-rejected' });
        expect(logger.warn).toHaveBeenCalledWith('Central sign-in rejected', expect.objectContaining({ reason: 'sign-in token: used before' }));
        expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(TOKEN);
      });

      it('signs in end to end once with a token of the login', async () => {
        const keys = keyPair();
        const jwks = { keys: [publicJwk(keys.publicKey, 'k1')] };
        const stored = {};
        const db = () => ({
          ref: () => ({
            child: key => ({
              transaction: async update => {
                const next = update(stored[key] === undefined ? null : stored[key]);
                if (next === undefined) {
                  return { committed: false };
                }
                stored[key] = next;
                return { committed: true };
              },
            }),
            orderByChild: () => ({ endAt: () => ({ limitToFirst: () => ({ once: async () => ({ forEach: () => {} }) }) }) }),
          }),
        });
        const auth = {
          getUserByEmail: jest.fn(async () => ({ uid: 'u1', email: 'pilot@example.com', emailVerified: true })),
          createCustomToken: jest.fn(async () => 'custom'),
        };
        const app = express();
        registerCentralSignInRoutes(app, { centralSignIn: CONFIG, centralLogin: LOGIN }, {
          signIn: jest.fn(), auth: () => auth, db, fetchImpl: async () => jsonResponse(200, jwks),
        });
        server = await listen(app);
        const token = signSignInToken(keys.privateKey, {}, { iat: Math.floor(Date.now() / 1000) });

        const first = await post('/auth/central/token', { token });
        expect(first.status).toBe(200);
        expect(await first.json()).toEqual({ token: 'custom' });
        expect(auth.createCustomToken).toHaveBeenCalledWith('u1', { email: 'pilot@example.com' });
        expect(logger.info).toHaveBeenCalledWith('Signed in with a sign-in token of the pilot app', { sub: SUB });

        const again = await post('/auth/central/token', { token });
        expect(again.status).toBe(401);
        expect(auth.createCustomToken).toHaveBeenCalledTimes(1);
        expect(JSON.stringify([...logger.info.mock.calls, ...logger.warn.mock.calls])).not.toContain(token);
      });

      it('exists only where centralLogin is valid too', async () => {
        await start(jest.fn());
        expect((await post('/auth/central/token', { token: TOKEN })).status).toBe(404);
        expect(registerCentralSignInRoutes(express(), { centralSignIn: CONFIG, centralLogin: { ...LOGIN, audience: 'X' } })).toBe(true);
        expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('sign-in tokens disabled'));
      });
    });

    describe('POST /auth/central/profile', () => {
      const TOKEN = 'eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJ4In0.c2lnbmF0dXJl';
      const WITH_PROFILE = Object.freeze({ ...CONFIG, profileUrl: PROFILE_URL });
      // Firebase ID tokens "id-<uid>"; u1 is the pilot, guest the shared session.
      const fakeAuth = () => ({
        verifyIdToken: jest.fn(async idToken => {
          if (!idToken.startsWith('id-')) {
            throw Object.assign(new Error('bad token'), { code: 'auth/argument-error' });
          }
          const uid = idToken.slice('id-'.length);
          return uid === 'u1' ? { uid, email: 'pilot@example.com', email_verified: true } : { uid };
        }),
      });
      const adminsDb = () => ({ ref: () => ({ once: async () => ({ val: () => null }) }) });

      const startWithProfile = async (profileTakeOver, projectConfig = { centralSignIn: WITH_PROFILE, centralLogin: LOGIN }) => {
        const app = express();
        const auth = fakeAuth();
        registerCentralSignInRoutes(app, projectConfig, {
          signIn: jest.fn(), tokenSignIn: jest.fn(), profileTakeOver, auth: () => auth, db: adminsDb,
        });
        server = await listen(app);
      };
      const postAs = (path, idToken, body) => post(path, body, {
        'Content-Type': 'application/json', ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
      });

      it('takes the profile over for the session\'s user, also under /api, never cached', async () => {
        const takeOver = jest.fn(async () => ({ applied: true }));
        await startWithProfile(takeOver);
        for (const path of ['/auth/central/profile', '/api/auth/central/profile']) {
          const response = await postAs(path, 'id-u1', { token: TOKEN });
          expect(response.status).toBe(200);
          expect(response.headers.get('cache-control')).toBe('no-store');
          expect(await response.json()).toEqual({ applied: true });
        }
        expect(takeOver).toHaveBeenCalledWith({ token: TOKEN }, { uid: 'u1', email: 'pilot@example.com', emailVerified: true });
        expect(logger.info).toHaveBeenCalledWith('Profile taken over from the pilot app', expect.objectContaining({ uid: 'u1' }));
      });

      it('answers 401 without a session and 403 to the shared sessions', async () => {
        const takeOver = jest.fn();
        await startWithProfile(takeOver);
        expect((await postAs('/auth/central/profile', null, { token: TOKEN })).status).toBe(401);
        expect((await postAs('/auth/central/profile', 'forged', { token: TOKEN })).status).toBe(401);
        const guest = await postAs('/auth/central/profile', 'id-guest', { token: TOKEN });
        expect(guest.status).toBe(403);
        expect((await guest.json()).error.details).toEqual({ reason: 'personal-session-required' });
        expect((await postAs('/auth/central/profile', 'id-kiosk', { token: TOKEN })).status).toBe(403);
        expect(takeOver).not.toHaveBeenCalled();
      });

      it('answers 400 to a malformed body', async () => {
        const takeOver = jest.fn();
        await startWithProfile(takeOver);
        expect((await postAs('/auth/central/profile', 'id-u1', { token: 'x' })).status).toBe(400);
        expect((await postAs('/auth/central/profile', 'id-u1', {})).status).toBe(400);
        expect(takeOver).not.toHaveBeenCalled();
      });

      it('answers 403 without details to a token that does not hold, and logs only the reason', async () => {
        await startWithProfile(async () => { throw new CentralSignInRejected('profile token: another account'); });
        const response = await postAs('/auth/central/profile', 'id-u1', { token: TOKEN });
        expect(response.status).toBe(403);
        expect((await response.json()).error.details).toEqual({ reason: 'profile-token-rejected' });
        expect(logger.warn).toHaveBeenCalledWith('Profile token rejected', expect.objectContaining({ reason: 'profile token: another account' }));
        expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(TOKEN);
      });

      it('takes the profile over end to end with a token of the login', async () => {
        const keys = keyPair();
        const jwks = { keys: [publicJwk(keys.publicKey, 'k1')] };
        const token = signProfileToken(keys.privateKey, {}, { iat: Math.floor(Date.now() / 1000) });
        const fetchImpl = jest.fn(async (url, init) => {
          if (url === LOGIN.jwksUri) {
            return jsonResponse(200, jwks);
          }
          expect(url).toBe(PROFILE_URL);
          expect(init.headers.Authorization).toBe(`Bearer ${token}`);
          return jsonResponse(200, { profile: { givenName: 'Roland', familyName: 'Muster', aircraft: [] } });
        });
        const updates = [];
        const db = () => ({
          ref: path => ({
            once: async () => ({ val: () => null }),
            update: async value => { updates.push({ path, value }); },
          }),
        });
        const auth = fakeAuth();
        const app = express();
        registerCentralSignInRoutes(app, { centralSignIn: WITH_PROFILE, centralLogin: LOGIN }, {
          signIn: jest.fn(), tokenSignIn: jest.fn(), auth: () => auth, db, fetchImpl,
        });
        server = await listen(app);

        const response = await postAs('/auth/central/profile', 'id-u1', { token });
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ applied: true });
        expect(updates).toEqual([{
          path: 'profiles/u1',
          value: expect.objectContaining({
            firstname: 'Roland', lastname: 'Muster', phone: null, aircrafts: null, email: 'pilot@example.com',
            centralProfileSyncedAt: expect.any(String),
          }),
        }]);

        // Not for the session of another pilot.
        const other = await postAs('/auth/central/profile', 'id-u2', { token });
        expect(other.status).toBe(403);
        expect(updates).toHaveLength(1);
        expect(JSON.stringify([...logger.info.mock.calls, ...logger.warn.mock.calls])).not.toContain(token);
      });

      it('exists only where centralLogin is valid and centralSignIn has a profileUrl', async () => {
        await startWithProfile(jest.fn(), { centralSignIn: CONFIG, centralLogin: LOGIN });
        expect((await postAs('/auth/central/profile', 'id-u1', { token: TOKEN })).status).toBe(404);
        await server.close();
        await startWithProfile(jest.fn(), { centralSignIn: WITH_PROFILE });
        expect((await postAs('/auth/central/profile', 'id-u1', { token: TOKEN })).status).toBe(404);
      });

      // A pilot who is signed in here already: the web app asks the login
      // itself (prompt=none) and sends its code with the pilot's session.
      // End to end: the real adapters, the login and the pilot app behind
      // fetchImpl, a database in memory.
      describe('with the login\'s code', () => {
        const PATH = '/auth/central/profile';
        const TOKEN_URL = `${CONFIG.issuer}/oidc/token`;
        const ACCESS_TOKEN = 'login-access-token-0123456789';
        const PROFILE_SCOPES = 'openid email pilot-profile:read';
        const AIRCRAFT = Object.freeze({ immatriculation: 'HBPIV', aircraftType: 'PIVI', mtow: 980, aircraftCategory: 'Flugzeug' });
        const APP_PROFILE = Object.freeze({
          givenName: 'Roland', familyName: 'Muster', phone: '+41 79 123 45 67', aircraft: [AIRCRAFT],
        });
        const STORED = Object.freeze({
          u1: { memberNr: '42', language: 'en', email: 'pilot@example.com' },
          u2: { firstname: 'Erika', lastname: 'Beispiel', email: 'other@example.com' },
        });
        // The sessions by their Firebase ID token. The shared users may
        // carry an address (firebaseUsers above).
        const SESSIONS = Object.freeze({
          'id-u1': { uid: 'u1', email: 'pilot@example.com', email_verified: true },
          'id-u2': { uid: 'u2', email: 'other@example.com', email_verified: true },
          'id-unverified': { uid: 'u3', email: 'pilot@example.com', email_verified: false },
          'id-no-address': { uid: 'u4' },
          'id-guest': { uid: 'guest', email: 'pilot@example.com', email_verified: true },
          'id-kiosk': { uid: 'kiosk', email: 'pilot@example.com', email_verified: true },
        });
        let keys;
        let idToken;
        let auth;
        let db;
        let asked;

        // The login's answer to the code
        const tokens = ({ claims, scope = PROFILE_SCOPES, key = keys.privateKey, ...options } = {}) => {
          idToken = signIdToken(key, { email: 'Pilot@Example.com', email_verified: true, ...claims }, options);
          return jsonResponse(200, { id_token: idToken, access_token: ACCESS_TOKEN, token_type: 'Bearer', ...(scope === null ? {} : { scope }) });
        };
        const unreachable = () => { throw new TypeError('fetch failed'); };

        // `answers`: what the login and the pilot app answer, by URL
        const startWithLogin = async (answers = {}) => {
          const all = {
            [TOKEN_URL]: () => tokens(),
            [CONFIG.jwksUri]: () => jsonResponse(200, { keys: [publicJwk(keys.publicKey, 'k1')] }),
            [PROFILE_URL]: () => jsonResponse(200, { profile: APP_PROFILE }),
            // Tells the address also without the scope
            [`${CONFIG.issuer}/oidc/me`]: () => jsonResponse(200, { sub: SUB, email: 'pilot@example.com', email_verified: true }),
            ...answers,
          };
          const fetchImpl = async (url, init = {}) => {
            asked.push({ url: String(url), ...init });
            return all[url]();
          };
          const app = express();
          registerCentralSignInRoutes(app, {
            centralSignIn: WITH_PROFILE, centralLogin: LOGIN, aircraftCategories: ['Flugzeug'],
          }, { auth: () => auth, db: () => db, fetchImpl });
          server = await listen(app);
        };
        const askedFor = wanted => asked.filter(({ url }) => url === wanted);

        // What the pilot saves here meanwhile
        const PHONE = '+41 79 000 00 00';
        const savePhone = database => database.ref('profiles/u1/phone').set(PHONE);

        beforeEach(() => {
          keys = keyPair();
          idToken = null;
          asked = [];
          db = createMemoryRtdb({ profiles: STORED });
          auth = {
            verifyIdToken: jest.fn(async token => {
              if (!SESSIONS[token]) {
                throw Object.assign(new Error('bad token'), { code: 'auth/argument-error' });
              }
              return SESSIONS[token];
            }),
            getUserByEmail: jest.fn(),
            createUser: jest.fn(),
            updateUser: jest.fn(),
            createCustomToken: jest.fn(),
          };
        });

        // Whatever came of it: no one is signed in, no user looked up or
        // made, and the logs name no code, token, address or name.
        afterEach(() => {
          ['getUserByEmail', 'createUser', 'updateUser', 'createCustomToken']
            .forEach(method => expect(auth[method]).not.toHaveBeenCalled());
          const logged = JSON.stringify([logger.info, logger.warn, logger.error].map(log => log.mock.calls));
          [CODE, VERIFIER, NONCE, ACCESS_TOKEN, '@example.com', 'Muster', ...(idToken ? [idToken] : [])]
            .forEach(secret => expect(logged.toLowerCase()).not.toContain(secret.toLowerCase()));
        });

        const expectRefused = async response => {
          expect(response.status).toBe(403);
          expect((await response.json()).error.details).toEqual({ reason: 'profile-token-rejected' });
          expect(askedFor(PROFILE_URL)).toEqual([]);
          expect(db.read('profiles')).toEqual(STORED);
          expect(logger.warn).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ reason: expect.stringMatching(/\w/) }));
        };

        it.each([PATH, `/api${PATH}`])('takes the profile over for the session\'s user, never cached (%s)', async path => {
          await startWithLogin();

          const response = await postAs(path, 'id-u1', REQUEST);

          expect(response.status).toBe(200);
          expect(response.headers.get('cache-control')).toBe('no-store');
          expect(await response.json()).toEqual({ applied: true });
          expect(db.read('profiles')).toEqual({
            ...STORED,
            u1: {
              memberNr: '42',
              language: 'en',
              firstname: 'Roland',
              lastname: 'Muster',
              phone: '+41 79 123 45 67',
              aircrafts: [AIRCRAFT],
              email: 'pilot@example.com',
              centralProfileSyncedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/),
            },
          });
          expect(askedFor(TOKEN_URL)).toHaveLength(1);
          expect(Object.fromEntries(new URLSearchParams(askedFor(TOKEN_URL)[0].body))).toEqual({
            grant_type: 'authorization_code',
            code: CODE,
            redirect_uri: CONFIG.redirectUri,
            client_id: CONFIG.clientId,
            code_verifier: VERIFIER,
          });
          expect(askedFor(PROFILE_URL).map(({ headers }) => headers.Authorization)).toEqual([`Bearer ${ACCESS_TOKEN}`]);
        });

        it('makes a profile for a pilot who has none here', async () => {
          await db.ref('profiles/u1').remove();
          await startWithLogin();

          const response = await postAs(PATH, 'id-u1', REQUEST);

          expect(response.status).toBe(200);
          expect(await response.json()).toEqual({ applied: true });
          expect(db.read('profiles')).toEqual({
            u1: {
              firstname: 'Roland',
              lastname: 'Muster',
              phone: '+41 79 123 45 67',
              aircrafts: [AIRCRAFT],
              email: 'pilot@example.com',
              centralProfileSyncedAt: expect.any(String),
            },
            u2: STORED.u2,
          });
        });

        const expectLeft = async (response, profiles, database = db) => {
          expect(response.status).toBe(200);
          expect(response.headers.get('cache-control')).toBe('no-store');
          expect(await response.json()).toEqual({ applied: false, reason: 'not-empty' });
          expect(database.read('profiles')).toEqual(profiles);
        };

        // The page asked while the profile was empty; it waits some seconds
        // only, or was reloaded.
        it.each([
          ['a name', { firstname: 'Rolf' }],
          ['a phone', { phone: PHONE }],
          ['an aircraft', { aircrafts: [{ immatriculation: 'HBABC' }] }],
          ['the pilot app\'s profile', { firstname: 'Rolf', lastname: 'Muster', centralProfileSyncedAt: '2026-12-13T10:00:00.000Z' }],
        ])('leaves a profile with %s as it is', async (label, saved) => {
          await db.ref('profiles/u1').update(saved);
          await startWithLogin();

          await expectLeft(await postAs(PATH, 'id-u1', REQUEST), { ...STORED, u1: { ...STORED.u1, ...saved } });
        });

        it('leaves what the pilot saves while the pilot app is asked', async () => {
          await startWithLogin({
            [PROFILE_URL]: async () => {
              await savePhone(db);
              return jsonResponse(200, { profile: APP_PROFILE });
            },
          });

          await expectLeft(await postAs(PATH, 'id-u1', REQUEST), { ...STORED, u1: { ...STORED.u1, phone: PHONE } });
        });

        it('leaves what the pilot saves while the profile is written', async () => {
          const memory = db;
          db = racingDatabase(memory, current => {
            if (current !== null && current.phone === undefined) {
              savePhone(memory);
            }
          }).db();
          await startWithLogin();

          await expectLeft(await postAs(PATH, 'id-u1', REQUEST), { ...STORED, u1: { ...STORED.u1, phone: PHONE } }, memory);
        });

        // The pilot came with the pilot app's link: as ever
        it('takes the profile over with the link\'s token whatever is stored', async () => {
          await db.ref('profiles/u1').update({ firstname: 'Rolf', phone: PHONE, aircrafts: [{ immatriculation: 'HBABC' }] });
          await startWithLogin();
          const token = signProfileToken(keys.privateKey, {}, { iat: Math.floor(Date.now() / 1000) });

          const response = await postAs(PATH, 'id-u1', { token });

          expect(response.status).toBe(200);
          expect(await response.json()).toEqual({ applied: true });
          expect(db.read('profiles/u1')).toEqual({
            ...STORED.u1,
            firstname: 'Roland',
            lastname: 'Muster',
            phone: '+41 79 123 45 67',
            aircrafts: [AIRCRAFT],
            centralProfileSyncedAt: expect.any(String),
          });
          expect(askedFor(TOKEN_URL)).toEqual([]);
        });

        it.each([
          ['has none', null],
          ['has one without a name', { phone: '+41 79 123 45 67', aircraft: [AIRCRAFT] }],
        ])('keeps the profile here when the pilot app %s', async (label, profile) => {
          await startWithLogin({ [PROFILE_URL]: () => jsonResponse(200, { profile }) });

          const response = await postAs(PATH, 'id-u1', REQUEST);

          expect(response.status).toBe(200);
          expect(await response.json()).toEqual({ applied: false, reason: 'no-profile' });
          expect(db.read('profiles')).toEqual(STORED);
        });

        it.each([
          ['the login refuses the code', () => jsonResponse(400, { error: 'invalid_grant' })],
          ['the login sends no ID token', () => jsonResponse(200, { access_token: ACCESS_TOKEN, scope: PROFILE_SCOPES })],
          ['the ID token has another nonce', () => tokens({ claims: { nonce: 'an0ther-n0nce-n0nce' } })],
          ['the ID token is for another client', () => tokens({ audience: 'flightbox-web-lsyy-test' })],
          ['the ID token is of another issuer', () => tokens({ issuer: 'https://login.example.org' })],
          ['the ID token is signed with another key', () => tokens({ key: keyPair().privateKey })],
          ['the ID token has expired', () => tokens({ expiresIn: -60 })],
          ['the login did not allow the profile', () => tokens({ scope: 'openid email' })],
          ['the login names no scope', () => tokens({ scope: null })],
          ['the address is not verified', () => tokens({ claims: { email_verified: false } })],
          ['there is no address', () => tokens({ claims: { email: undefined } })],
          ['another account is signed in there', () => tokens({ claims: { email: 'other@example.com' } })],
        ])('answers 403 when %s, before the pilot app is asked', async (label, answer) => {
          await startWithLogin({ [TOKEN_URL]: answer });

          await expectRefused(await postAs(PATH, 'id-u1', REQUEST));
        });

        it.each([
          ['another pilot', 'id-u2'],
          ['a pilot whose address is not verified', 'id-unverified'],
          ['a login without address', 'id-no-address'],
        ])('answers 403 to the session of %s, changing no profile', async (label, session) => {
          await startWithLogin();

          await expectRefused(await postAs(PATH, session, REQUEST));
        });

        it('redeems no code for a guest, a kiosk or without a session', async () => {
          await startWithLogin();

          for (const session of ['id-guest', 'id-kiosk']) {
            const response = await postAs(PATH, session, REQUEST);
            expect(response.status).toBe(403);
            expect((await response.json()).error.details).toEqual({ reason: 'personal-session-required' });
          }
          expect((await postAs(PATH, null, REQUEST)).status).toBe(401);
          expect((await postAs(PATH, 'forged', REQUEST)).status).toBe(401);
          expect(asked).toEqual([]);
          expect(db.read('profiles')).toEqual(STORED);
        });

        it.each([
          ['no code', { codeVerifier: VERIFIER, nonce: NONCE }],
          ['no verifier', { code: CODE, nonce: NONCE }],
          ['no nonce', { code: CODE, codeVerifier: VERIFIER }],
          ['a code that is none', { ...REQUEST, code: 'short' }],
          ['a verifier too short', { ...REQUEST, codeVerifier: 'v'.repeat(42) }],
          ['a nonce that is no text', { ...REQUEST, nonce: 42 }],
          ['a list', [REQUEST]],
        ])('answers 400 to %s without asking the login', async (label, body) => {
          await startWithLogin();

          expect((await postAs(PATH, 'id-u1', body)).status).toBe(400);
          expect(asked).toEqual([]);
        });

        it.each([
          ['the login cannot be reached', { [TOKEN_URL]: unreachable }],
          ['the login fails', { [TOKEN_URL]: () => jsonResponse(502, {}) }],
          ['the login\'s keys cannot be fetched', { [CONFIG.jwksUri]: unreachable }],
          ['the pilot app cannot be reached', { [PROFILE_URL]: unreachable }],
          ['the pilot app fails', { [PROFILE_URL]: () => jsonResponse(503, {}) }],
        ])('answers 500 when %s, changing nothing', async (label, answers) => {
          await startWithLogin(answers);

          const response = await postAs(PATH, 'id-u1', REQUEST);

          expect(response.status).toBe(500);
          expect((await response.json()).error).toEqual({ code: 'internal', message: 'Internal error' });
          expect(db.read('profiles')).toEqual(STORED);
        });

        it('answers 500 when the database cannot be written', async () => {
          await startWithLogin();
          ['set', 'update', 'transaction'].forEach(method => db.failOn('profiles', method, new Error('database offline')));

          const response = await postAs(PATH, 'id-u1', REQUEST);

          expect(response.status).toBe(500);
          expect((await response.json()).error).toEqual({ code: 'internal', message: 'Internal error' });
          expect(db.read('profiles')).toEqual(STORED);
        });
      });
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
