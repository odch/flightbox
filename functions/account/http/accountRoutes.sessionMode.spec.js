/** @jest-environment node */
'use strict';

// FA5: GET /users/me/session tells a client of session mode
// (firebaseAuth: false) who its session is. The web app keeps only the
// opaque session token (src/util/firebase.ts, session mode) and learns
// the identity from this route at every start and sign-in:
//
//   {session: {admin, readAccess, links, hintsDismissable,
//              movementDetectionVisible},
//    identity: {uid, email|null, emailVerified, kind, expiresAt,
//               absoluteExpiresAt}}
//
// - The identity is the bearer's session as appAuth verified it
//   (api/sessionIdentity.js: a personal session is the uid of its e-mail
//   key, guest and kiosk keep 'guest' and 'kiosk'); kind is the session's
//   kind, the times (ms) are those of the session view after this
//   verify. Never from query or body.
// - The flags are those of today, for the identity's uid.
// - Firebase mode answers exactly as today: {session} and nothing else.
// - A token of the central login (the pilot app) is answered as today:
//   the account routes take no such tokens (401), in both modes.
// - Neither the answer nor a log names the token or its session key.

jest.mock('firebase-functions/logger', () => ({ error: jest.fn(), info: jest.fn(), warn: jest.fn() }));
jest.mock('firebase-admin/auth', () => ({ getAuth: jest.fn() }));
jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }));

const express = require('express');
const logger = require('firebase-functions/logger');
const { registerAccountRoutes } = require('./accountRoutes');
const { listen } = require('../../api/http/testing/listen');
const {
  PERSONAL_EMAIL, PERSONAL_KEY, ADMIN_EMAIL, ADMIN_KEY, FIREBASE_ID_TOKEN, SHARED_ACCESS_TOKENS, GUEST_REQUEST, KIOSK_REQUEST,
  poisonedAuth, issueTestSession, personalRequest, leaksOf, loggedTexts,
} = require('../../api/http/testing/sessionAuth');
const { createMemoryDb } = require('../../apiKeys/testing/memoryDb');
const { createMemoryRtdb } = require('../../testing/memoryRtdb');
const { createMemorySessionStore } = require('../../sessions/adapters/memorySessionStore');
const { revokeSession } = require('../../sessions/application/revokeSession');
const { ABSOLUTE_LIFETIME_MS, IDLE_LIFETIME_MS } = require('../../sessions/domain/session');

const T0 = Date.parse('2027-01-10T08:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const CONFIG = Object.freeze({ loginForm: 'email' });
// The same with the central login, taking the pilot app's profile over
const TAKES_PROFILE = Object.freeze({
  ...CONFIG,
  centralSignIn: {
    issuer: 'https://app.example.ch',
    jwksUri: 'https://app.example.ch/oidc/jwks',
    clientId: 'flightbox-web-lsxy-test',
    redirectUri: 'https://lsxy-test.web.app/central-sign-in',
    profileUrl: 'https://app.example.ch/flightbox/profile',
  },
  centralLogin: {
    issuer: 'https://app.example.ch',
    jwksUri: 'https://app.example.ch/oidc/jwks',
    audience: 'flightbox-lsxy-test',
  },
});

const DEFAULT_SESSION = Object.freeze({
  admin: false,
  readAccess: false,
  links: true,
  hintsDismissable: true,
  movementDetectionVisible: false,
});

// The login records (/logins/<uid>) and the read-access list of the specs
const LOGINS = {
  [PERSONAL_KEY]: { movementDetectionVisible: true },
  [ADMIN_KEY]: { admin: true },
  guest: { links: false },
  kiosk: { hintsDismissable: false },
};
const LISTED = [PERSONAL_EMAIL];

// A token of the central login: a JWT (only its shape matters)
function loginShapedToken() {
  const part = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  return [
    part({ alg: 'RS256', typ: 'at+jwt', kid: 'k1' }),
    part({ iss: 'https://login.example.com', sub: 'acc-1', aud: 'flightbox-test', email: PERSONAL_EMAIL }),
    'c2lnbmF0dXJl',
  ].join('.');
}

const stores = () => ({
  loginStore: { loadLogin: jest.fn(async uid => (LOGINS[uid] ? { ...LOGINS[uid] } : null)) },
  readAccessList: { isListed: jest.fn(async email => LISTED.includes(String(email).trim().toLowerCase())) },
  profileStore: { load: jest.fn(async () => null), change: jest.fn() },
  passkeyStore: { loadPasskeys: jest.fn(async () => null) },
});

const allLogs = () => loggedTexts(logger.info, logger.warn, logger.error);

describe('functions', () => {
  describe('account/http/accountRoutes in session mode (FA5)', () => {
    let poisoned;
    let sessions;
    let db;
    let now;
    let server;
    let tokens;

    beforeEach(async () => {
      jest.clearAllMocks();
      poisoned = poisonedAuth();
      db = createMemoryDb({ admins: { [ADMIN_KEY]: true } });
      sessions = createMemorySessionStore({ accessTokens: SHARED_ACCESS_TOKENS });
      now = T0;
      const issue = request => issueTestSession({ store: sessions, now: () => T0, request });
      tokens = {
        personal: (await issue(personalRequest())).token,
        admin: (await issue(personalRequest(ADMIN_EMAIL))).token,
        guest: (await issue(GUEST_REQUEST)).token,
        kiosk: (await issue(KIOSK_REQUEST)).token,
      };
      const app = express();
      registerAccountRoutes(app, CONFIG, {
        auth: poisoned.auth,
        db: () => db,
        authMode: 'session',
        sessions,
        now: () => now,
        ...stores(),
      });
      server = await listen(app);
    });

    afterEach(async () => {
      await server.close();
    });

    const get = (path, token) => server.request(path, {
      headers: token === undefined ? {} : { Authorization: `Bearer ${token}` },
    });

    it.each(['/users/me/session', '/api/users/me/session'])('answers %s the personal session\'s identity and flags', async (path) => {
      now = T0 + 2 * HOUR;

      const response = await get(path, tokens.personal);

      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(await response.json()).toEqual({
        session: { ...DEFAULT_SESSION, readAccess: true, movementDetectionVisible: true },
        identity: {
          uid: PERSONAL_KEY,
          email: PERSONAL_EMAIL,
          emailVerified: true,
          kind: 'personal',
          // this request is the last use (touched after an hour)
          expiresAt: T0 + 2 * HOUR + IDLE_LIFETIME_MS,
          absoluteExpiresAt: T0 + ABSOLUTE_LIFETIME_MS,
        },
      });
      expect(poisoned.touched).toEqual([]);
    });

    it('answers the end no use extends as the current end near it', async () => {
      now = T0 + 29 * DAY;
      // used every few days: still live
      for (const at of [T0 + 6 * DAY, T0 + 12 * DAY, T0 + 18 * DAY, T0 + 24 * DAY]) {
        now = at;
        expect((await get('/users/me/session', tokens.personal)).status).toBe(200);
      }
      now = T0 + 29 * DAY;

      const { identity } = await (await get('/users/me/session', tokens.personal)).json();

      expect(identity.expiresAt).toBe(T0 + ABSOLUTE_LIFETIME_MS);
      expect(identity.absoluteExpiresAt).toBe(T0 + ABSOLUTE_LIFETIME_MS);
    });

    it('answers an admin\'s session with the UI flag of its login record', async () => {
      const body = await (await get('/users/me/session', tokens.admin)).json();

      expect(body.session).toEqual({ ...DEFAULT_SESSION, admin: true });
      expect(body.identity).toEqual(expect.objectContaining({ uid: ADMIN_KEY, email: ADMIN_EMAIL, kind: 'personal' }));
    });

    it.each([
      ['guest', { ...DEFAULT_SESSION, links: false }],
      ['kiosk', { ...DEFAULT_SESSION, hintsDismissable: false }],
    ])('answers the %s session its fixed uid, no address and its flags', async (kind, session) => {
      const response = await get('/users/me/session', tokens[kind]);

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        session,
        identity: {
          uid: kind,
          email: null,
          emailVerified: false,
          kind,
          expiresAt: T0 + IDLE_LIFETIME_MS,
          absoluteExpiresAt: T0 + ABSOLUTE_LIFETIME_MS,
        },
      });
    });

    // Whether the web app asks for the pilot app's profile when it opens:
    // the profile is the one of the session's address.
    describe('centralProfileWanted, where the instance takes the pilot app\'s profile over', () => {
      let profileServer;
      let profileDb;

      const sessionWith = async (kind, profiles) => {
        profileDb = createMemoryRtdb({ profiles });
        const app = express();
        registerAccountRoutes(app, TAKES_PROFILE, {
          auth: poisoned.auth, db: () => profileDb, authMode: 'session', sessions, now: () => now,
        });
        profileServer = await listen(app);
        const response = await profileServer.request('/users/me/session', { headers: { Authorization: `Bearer ${tokens[kind]}` } });
        expect(response.status).toBe(200);
        return response.json();
      };

      afterEach(async () => {
        await profileServer.close();
        expect(poisoned.touched).toEqual([]);
        expect(allLogs().filter(text => text.includes(PERSONAL_EMAIL) || text.includes(PERSONAL_KEY))).toEqual([]);
      });

      it.each([
        ['no profile', undefined, true],
        ['an empty one', { language: 'de' }, true],
        ['a phone', { language: 'de', phone: '+41 79 000 00 00' }, false],
        ['the pilot app\'s profile', { language: 'de', centralProfileSyncedAt: '2026-12-13T10:00:00.000Z' }, false],
      ])('goes by the profile of the session\'s address: %s', async (label, profile, wanted) => {
        const body = await sessionWith('personal', {
          [PERSONAL_KEY]: profile, [ADMIN_KEY]: wanted ? { phone: '+41 79 111 11 11' } : { language: 'de' },
        });

        expect(body).toEqual({
          session: { ...DEFAULT_SESSION, centralProfileWanted: wanted },
          identity: {
            uid: PERSONAL_KEY,
            email: PERSONAL_EMAIL,
            emailVerified: true,
            kind: 'personal',
            expiresAt: T0 + IDLE_LIFETIME_MS,
            absoluteExpiresAt: T0 + ABSOLUTE_LIFETIME_MS,
          },
        });
      });

      it.each(['guest', 'kiosk'])('is false for the %s session, whose profile is not read', async kind => {
        const { session } = await sessionWith(kind, { [kind]: { language: 'de' } });

        expect(session).toEqual({ ...DEFAULT_SESSION, centralProfileWanted: false });
        expect(profileDb.paths().filter(path => path.startsWith('profiles'))).toEqual([]);
      });
    });

    // The profile's address is the session's at an instance with the central
    // login (accountRoutes.spec.js has all of its cases)
    describe('the e-mail address of the profile, where the instance takes the pilot app\'s profile over', () => {
      const PROFILE = '/users/me/profile';
      const OTHER = 'pilot@club.example.org';
      const STORED = Object.freeze({ firstname: 'Erika', email: OTHER, aircrafts: [{ immatriculation: 'HBKOF', mtow: 1043 }] });

      // The answer to one request of the `kind` of session, whose profile
      // is STORED, and what the database holds then
      const ask = async (method, path, { kind = 'personal', body, config = TAKES_PROFILE } = {}) => {
        const uid = kind === 'personal' ? PERSONAL_KEY : kind;
        const profileDb = createMemoryRtdb({ profiles: { [uid]: STORED } });
        const app = express();
        registerAccountRoutes(app, config, {
          auth: poisoned.auth, db: () => profileDb, authMode: 'session', sessions, now: () => now,
        });
        const profileServer = await listen(app);
        try {
          const response = await profileServer.request(path, {
            method,
            headers: { Authorization: `Bearer ${tokens[kind]}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
            ...(body ? { body: JSON.stringify(body) } : {}),
          });
          return {
            status: response.status,
            answer: await response.json(),
            stored: profileDb.read(`profiles/${uid}`),
            touched: profileDb.paths().filter(used => used.startsWith('profiles')),
          };
        } finally {
          await profileServer.close();
        }
      };

      afterEach(() => {
        expect(poisoned.touched).toEqual([]);
        expect(allLogs().filter(text => /example(\.|%2E)(com|org)/.test(text))).toEqual([]);
      });

      it.each([
        ['GET', PROFILE, undefined],
        ['PATCH', PROFILE, { phone: '+41 79 000 00 00' }],
        ['POST', `${PROFILE}/privacy-policy-acceptance`, undefined],
        ['POST', `${PROFILE}/aircrafts`, { immatriculation: 'HBSGW' }],
        ['PUT', `${PROFILE}/aircrafts/HBKOF`, { immatriculation: 'HBKOF', mtow: 1100 }],
        ['DELETE', `${PROFILE}/aircrafts/HBKOF`, undefined],
      ])('is the session\'s in the answer to %s %s, and the stored one stays', async (method, path, body) => {
        const { status, answer, stored } = await ask(method, path, { body });

        expect(status).toBe(200);
        expect(answer.profile).toEqual(expect.objectContaining({ firstname: 'Erika', email: PERSONAL_EMAIL }));
        expect(stored.email).toBe(OTHER);
      });

      it.each([
        ['another address', 'pilot@work.example.org'],
        ['one that is not valid', 'a@b'],
        ['null', null],
      ])('is what PATCH stores in place of %s', async (label, email) => {
        const { status, answer, stored } = await ask('PATCH', PROFILE, { body: { email } });

        expect(status).toBe(200);
        expect(answer.profile.email).toBe(PERSONAL_EMAIL);
        expect(stored).toEqual({ ...STORED, email: PERSONAL_EMAIL });
      });

      it.each(['guest', 'kiosk'])('is answered to no %s session, whose profile is not touched', async kind => {
        const read = await ask('GET', PROFILE, { kind });
        const change = await ask('PATCH', PROFILE, { kind, body: { email: 'pilot@work.example.org' } });

        expect([read.status, change.status]).toEqual([403, 403]);
        expect([...read.touched, ...change.touched]).toEqual([]);
      });

      it('stays the pilot\'s to change where the instance takes no profile over', async () => {
        const patch = email => ask('PATCH', PROFILE, { config: CONFIG, body: { email } });

        expect((await ask('GET', PROFILE, { config: CONFIG })).answer.profile.email).toBe(OTHER);
        expect((await patch('a@b')).status).toBe(400);
        expect((await patch('pilot@work.example.org')).stored).toEqual({ ...STORED, email: 'pilot@work.example.org' });
      });
    });

    it('answers the bearer\'s identity whatever query asks', async () => {
      const response = await get(`/users/me/session?uid=${encodeURIComponent(ADMIN_KEY)}&email=${ADMIN_EMAIL}&kind=kiosk`,
        tokens.personal);

      const { identity, session } = await response.json();
      expect(identity).toEqual(expect.objectContaining({ uid: PERSONAL_KEY, email: PERSONAL_EMAIL, kind: 'personal' }));
      expect(session.admin).toBe(false);
    });

    it.each([
      ['an unknown session token', () => 'A'.repeat(43)],
      ['a revoked session', async () => {
        await revokeSession({ store: sessions, token: tokens.personal });
        return tokens.personal;
      }],
      ['an expired session', async () => {
        now = T0 + ABSOLUTE_LIFETIME_MS + HOUR;
        return tokens.personal;
      }],
      ['a Firebase ID token', () => FIREBASE_ID_TOKEN],
      ['a token of the central login', () => loginShapedToken()],
    ])('refuses %s with 401 and no identity', async (_, tokenOf) => {
      const token = await tokenOf();

      const response = await get('/users/me/session', token);
      const text = await response.text();

      expect(response.status).toBe(401);
      expect(text).not.toContain('identity');
      expect(poisoned.touched).toEqual([]);
    });

    it('answers 500 and no identity when the session store cannot be read', async () => {
      sessions.get = jest.fn(async () => {
        throw new Error('database unavailable');
      });

      const response = await get('/users/me/session', tokens.personal);

      expect(response.status).toBe(500);
      expect(await response.text()).not.toContain('identity');
    });

    it('names neither the token nor its session key in the answer or the logs', async () => {
      const texts = [];
      for (const kind of ['personal', 'guest', 'kiosk']) {
        texts.push(await (await get('/users/me/session', tokens[kind])).text());
      }
      texts.push(...allLogs());

      for (const kind of ['personal', 'guest', 'kiosk']) {
        expect(leaksOf(tokens[kind], texts)).toEqual([]);
      }
    });
  });

  describe('account/http/accountRoutes in Firebase mode (unchanged by FA5)', () => {
    let server;

    const authClient = {
      verifyIdToken: jest.fn(async (token) => {
        if (!token.startsWith('token-')) {
          throw Object.assign(new Error('Decoding Firebase ID token failed.'), { code: 'auth/argument-error' });
        }
        const uid = token.slice('token-'.length);
        return uid === 'guest' || uid === 'kiosk'
          ? { uid }
          : { uid, email: `${uid}@example.com`, email_verified: true };
      }),
    };

    beforeEach(async () => {
      const db = createMemoryDb({});
      const app = express();
      registerAccountRoutes(app, CONFIG, {
        auth: () => authClient,
        db: () => db,
        authMode: 'firebase',
        now: () => T0,
        ...stores(),
      });
      server = await listen(app);
    });

    afterEach(async () => {
      await server.close();
    });

    it.each(['alice', 'guest', 'kiosk'])('answers the %s user the flags alone, without an identity', async (uid) => {
      const response = await server.request('/users/me/session', { headers: { Authorization: `Bearer token-${uid}` } });

      expect(response.status).toBe(200);
      expect(Object.keys(await response.json())).toEqual(['session']);
    });

    it('refuses a token of the central login as before', async () => {
      const response = await server.request('/users/me/session', {
        headers: { Authorization: `Bearer ${loginShapedToken()}` },
      });

      expect(response.status).toBe(401);
    });
  });
});
