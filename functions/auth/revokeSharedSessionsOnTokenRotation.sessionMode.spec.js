/** @jest-environment node */
'use strict';

// FA4: rotating the guest or kiosk access token (/settings/guestAccessToken,
// /settings/kioskAccessToken) ends the sessions it signed in, by the auth
// mode of the project config (loadProjectConfig, authModeOf):
//  - firebaseAuth: false ('session'): every instance session of that kind
//    is revoked in the Realtime Database store (revokeSessionsOfKind);
//    the other shared kind and personal sessions stay; Firebase
//    Authentication is never called;
//  - Firebase (default): unchanged, the refresh tokens of the fixed uid
//    are revoked, no session is touched.

const captured = {};

jest.mock('firebase-functions/v2/database', () => ({
  onValueWritten: jest.fn((options, handler) => {
    captured[options.ref] = handler;
    return handler;
  }),
}));
jest.mock('firebase-functions/v2', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), log: jest.fn() } }));
jest.mock('firebase-functions/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), log: jest.fn(), debug: jest.fn() }));
jest.mock('firebase-functions/params', () => ({ defineString: jest.fn((name, options) => ({ name, ...(options || {}) })) }));
jest.mock('firebase-admin/auth', () => ({ getAuth: jest.fn() }));
jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }));
jest.mock('../projectConfig', () => ({
  loadProjectConfig: jest.fn(),
  readDeployedFeatures: jest.fn(),
  runtimeProjectId: jest.fn(() => 'lspl-test'),
}));

const { createMemoryRtdb } = require('../testing/memoryRtdb');
const { createRtdbSessionStore, PATH: SESSIONS } = require('../sessions/adapters/rtdbSessionStore');
const { verifySession } = require('../sessions/application/verifySession');
const {
  SHARED_TOKEN_SETTINGS, GUEST_REQUEST, KIOSK_REQUEST, poisonedAuth, issueTestSession, personalRequest, leaksOf, loggedTexts,
} = require('../api/http/testing/sessionAuth');

const event = (before, after) => ({
  data: {
    before: { val: () => before },
    after: { val: () => after },
  },
});

const ROTATIONS = [
  ['guest', '/settings/guestAccessToken'],
  ['kiosk', '/settings/kioskAccessToken'],
];

describe('functions', () => {
  describe('auth/revokeSharedSessionsOnTokenRotation by auth mode (FA4)', () => {
    // `config`: what loadProjectConfig gives, if not the config of `mode`
    // (readDeployedFeatures follows `mode` either way)
    async function load(mode, { config } = {}) {
      const db = createMemoryRtdb({ settings: { ...SHARED_TOKEN_SETTINGS } });
      const poisoned = poisonedAuth();
      const firebase = { revokeRefreshTokens: jest.fn(async () => undefined) };
      let logger;
      jest.isolateModules(() => {
        const projectConfig = require('../projectConfig');
        projectConfig.loadProjectConfig.mockReturnValue(config || {
          firebaseProjectId: 'lspl-test', ...(mode === 'session' ? { firebaseAuth: false } : {}),
        });
        projectConfig.readDeployedFeatures.mockReturnValue({ movementDetectionEnabled: false, firebaseAuth: mode !== 'session' });
        require('firebase-admin/auth').getAuth.mockImplementation(mode === 'session' ? poisoned.auth : () => firebase);
        require('firebase-admin/database').getDatabase.mockReturnValue(db);
        require('./revokeSharedSessionsOnTokenRotation');
        logger = require('firebase-functions/v2').logger;
      });
      const store = createRtdbSessionStore({ db: () => db });
      const issue = async request => (await issueTestSession({ store, now: Date.now, request })).token;
      const tokens = {
        guest: [await issue(GUEST_REQUEST), await issue(GUEST_REQUEST)],
        kiosk: [await issue(KIOSK_REQUEST), await issue(KIOSK_REQUEST)],
        personal: [await issue(personalRequest())],
      };
      const valid = async token => (await verifySession({ store, now: Date.now, token })) !== null;
      const validOf = async kind => Promise.all(tokens[kind].map(valid));
      return { db, poisoned, firebase, tokens, validOf, logger, stored: () => db.read(SESSIONS) || {} };
    }

    describe('under firebaseAuth: false', () => {
      it.each(ROTATIONS)('a rotated %s token revokes every session of its kind, and no other', async (kind, ref) => {
        const { poisoned, validOf } = await load('session');
        const other = kind === 'guest' ? 'kiosk' : 'guest';

        await captured[ref](event('old-token', 'new-token'));

        expect(await validOf(kind)).toEqual([false, false]);
        expect(await validOf(other)).toEqual([true, true]);
        expect(await validOf('personal')).toEqual([true]);
        expect(poisoned.touched).toEqual([]);
      });

      it.each(ROTATIONS)('a %s token set first or removed revokes too', async (kind, ref) => {
        for (const [before, after] of [[null, 'new-token'], ['old-token', null]]) {
          const { validOf } = await load('session');
          await captured[ref](event(before, after));
          expect(await validOf(kind)).toEqual([false, false]);
        }
      });

      it.each(ROTATIONS)('an unchanged %s token revokes nothing', async (kind, ref) => {
        const { validOf, poisoned } = await load('session');

        await captured[ref](event('same-token', 'same-token'));

        expect(await validOf(kind)).toEqual([true, true]);
        expect(poisoned.touched).toEqual([]);
      });

      it.each(ROTATIONS)('a %s rotation whose sessions cannot be revoked fails', async (kind, ref) => {
        const { db, poisoned } = await load('session');
        db.failOn(SESSIONS, 'update', new Error('database offline'));

        await expect(captured[ref](event('old-token', 'new-token'))).rejects.toThrow();
        expect(poisoned.touched).toEqual([]);
      });

      it.each(ROTATIONS)('a %s rotation whose sessions cannot be removed still ends them (bound to the old token)', async (kind, ref) => {
        const { db, validOf } = await load('session');
        const other = kind === 'guest' ? 'kiosk' : 'guest';
        await db.ref(`settings/${kind}AccessToken`).set('rotated-token');
        db.failOn(SESSIONS, 'update', new Error('database offline'));

        await expect(captured[ref](event('old-token', 'rotated-token'))).rejects.toThrow();

        expect(await validOf(kind)).toEqual([false, false]);
        expect(await validOf(other)).toEqual([true, true]);
        expect(await validOf('personal')).toEqual([true]);
      });

      it.each(ROTATIONS)('a %s rotation calls no Firebase where the exports are those of session mode, though the config is not for this project', async (kind, ref) => {
        const disabled = { reportApiEnabled: false, movementDetectionEnabled: false, firebaseAuth: true };
        const { poisoned, validOf } = await load('session', { config: disabled });

        await captured[ref](event('old-token', 'new-token'));

        expect(await validOf(kind)).toEqual([false, false]);
        expect(poisoned.touched).toEqual([]);
      });

      it.each(ROTATIONS)('logs no session token or key and no access token on a %s rotation', async (kind, ref) => {
        const { tokens, logger } = await load('session');
        const consoleSpies = ['log', 'info', 'warn', 'error'].map(level => jest.spyOn(console, level).mockImplementation(() => undefined));
        try {
          await captured[ref](event('old-secret-token', 'new-secret-token'));
          const logged = [...loggedTexts(...Object.values(logger)), ...loggedTexts(...consoleSpies)];
          expect(Object.values(tokens).flat().flatMap(token => leaksOf(token, logged))).toEqual([]);
          expect(logged.filter(text => text.includes('secret-token'))).toEqual([]);
        } finally {
          consoleSpies.forEach(spy => spy.mockRestore());
        }
      });
    });

    describe('with Firebase Authentication (unchanged)', () => {
      it.each(ROTATIONS)('a rotated %s token revokes the refresh tokens of the fixed uid, no session', async (kind, ref) => {
        const { firebase, validOf, stored } = await load('firebase');
        const before = stored();

        await captured[ref](event('old-token', 'new-token'));

        expect(firebase.revokeRefreshTokens.mock.calls).toEqual([[kind]]);
        expect(await validOf(kind)).toEqual([true, true]);
        expect(stored()).toEqual(before);
      });

      it.each(ROTATIONS)('an unchanged %s token revokes nothing', async (kind, ref) => {
        const { firebase } = await load('firebase');
        await captured[ref](event('same-token', 'same-token'));
        expect(firebase.revokeRefreshTokens).not.toHaveBeenCalled();
      });
    });
  });
});
