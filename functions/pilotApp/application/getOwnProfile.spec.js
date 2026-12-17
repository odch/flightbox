'use strict';

const { getOwnProfile } = require('./getOwnProfile');

const PILOT = { uid: 'pilot-uid', email: 'pilot@example.com', emailVerified: true, isAdmin: false, isGuest: false, isKiosk: false };
const LOGIN_PILOT = { ...PILOT, uid: 'login:sub-1', scopes: ['profile:read'] };

function fakeStore({ uid = 'pilot-uid', profiles = {} } = {}) {
  return {
    appUserUidOf: jest.fn(async () => uid),
    loadProfile: jest.fn(async key => profiles[key] ?? null),
  };
}

describe('functions', () => {
  describe('pilotApp/application/getOwnProfile', () => {
    it('gives the profile of the caller\'s app user, as the pilot app gets it', async () => {
      const store = fakeStore({
        uid: 'pilot-uid',
        profiles: { 'pilot-uid': { firstname: 'Anna', memberNr: '4711', aircrafts: [{ immatriculation: 'HBKOF' }] } },
      });

      expect(await getOwnProfile({ store, actor: LOGIN_PILOT })).toEqual({
        ok: true,
        profile: {
          firstname: 'Anna',
          lastname: null,
          phone: null,
          aircrafts: [{ immatriculation: 'HBKOF', aircraftType: null, aircraftCategory: null, mtow: null }],
        },
      });
      expect(store.appUserUidOf).toHaveBeenCalledWith(LOGIN_PILOT);
      expect(store.loadProfile).toHaveBeenCalledWith('pilot-uid');
    });

    it('gives null without an app user, without reading a profile', async () => {
      const store = fakeStore({ uid: null });

      expect(await getOwnProfile({ store, actor: LOGIN_PILOT })).toEqual({ ok: true, profile: null });
      expect(store.loadProfile).not.toHaveBeenCalled();
    });

    it('gives null when the app user has no profile', async () => {
      expect(await getOwnProfile({ store: fakeStore(), actor: PILOT })).toEqual({ ok: true, profile: null });
    });

    it.each([
      ['guest', { ...PILOT, uid: 'guest', email: null, isGuest: true }],
      ['kiosk', { ...PILOT, uid: 'kiosk', email: null, isKiosk: true }],
    ])('refuses the %s session, without reading anything', async (_, actor) => {
      const store = fakeStore();

      expect(await getOwnProfile({ store, actor })).toEqual({ ok: false, code: 'permission-denied', reason: 'shared-session' });
      expect(store.appUserUidOf).not.toHaveBeenCalled();
      expect(store.loadProfile).not.toHaveBeenCalled();
    });

    it('passes failures of the store on', async () => {
      const failure = new Error('database down');
      const store = { ...fakeStore(), loadProfile: async () => { throw failure; } };

      await expect(getOwnProfile({ store, actor: PILOT })).rejects.toBe(failure);
    });
  });
});
