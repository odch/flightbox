'use strict';

const { readAccess } = require('./readAccess');

const PERSONAL = { personalAccess: true };
const SHARED = { personalAccess: false };
const PILOT = { uid: 'pilot-uid', email: 'pilot@example.com', emailVerified: true, isGuest: false, isKiosk: false };
const LOGIN = {
  uid: 'login:sub-1', email: 'admin@example.com', emailVerified: true, isGuest: false, isKiosk: false,
  scopes: ['movements:read'],
};
const GUEST = { uid: 'guest', email: 'guest@example.com', emailVerified: true, isGuest: true, isKiosk: false };
const KIOSK = { uid: 'kiosk', email: 'kiosk@example.com', emailVerified: true, isGuest: false, isKiosk: true };
const facts = (overrides = {}) => ({ appUid: null, admin: false, onReadAccessList: false, ...overrides });

describe('movement domain', () => {
  describe('readAccess', () => {
    it('lets everyone list all where access is shared, as themselves', () => {
      expect(readAccess(PILOT, SHARED, facts())).toEqual({ all: true, uid: 'pilot-uid' });
    });

    it('lets admins list all, as their app user', () => {
      expect(readAccess(PILOT, PERSONAL, facts({ appUid: 'pilot-uid', admin: true }))).toEqual({ all: true, uid: 'pilot-uid' });
      expect(readAccess(LOGIN, PERSONAL, facts({ appUid: 'admin-uid', admin: true }))).toEqual({ all: true, uid: 'admin-uid' });
    });

    it('lets logins with read access list all, as themselves', () => {
      expect(readAccess(PILOT, PERSONAL, facts({ appUid: 'pilot-uid', onReadAccessList: true })))
        .toEqual({ all: true, uid: 'pilot-uid' });
      // Without an app user: the list holds addresses
      expect(readAccess(LOGIN, PERSONAL, facts({ onReadAccessList: true }))).toEqual({ all: true, uid: 'login:sub-1' });
    });

    it('counts the read access list only for a verified address', () => {
      const unverified = { ...PILOT, emailVerified: false };

      expect(readAccess(unverified, PERSONAL, facts({ appUid: 'pilot-uid', onReadAccessList: true })))
        .toEqual({ all: false, uid: 'pilot-uid' });
      expect(readAccess({ ...PILOT, emailVerified: undefined }, PERSONAL, facts({ onReadAccessList: true })).all)
        .toBe(false);
    });

    it('never counts the read access list for the guest and kiosk sessions', () => {
      expect(readAccess(GUEST, PERSONAL, facts({ appUid: 'guest', onReadAccessList: true }))).toEqual({ all: false, uid: 'guest' });
      expect(readAccess(KIOSK, PERSONAL, facts({ appUid: 'kiosk', onReadAccessList: true }))).toEqual({ all: false, uid: 'kiosk' });
    });

    it('gives pilots their own movements, as themselves', () => {
      expect(readAccess(PILOT, PERSONAL, facts({ appUid: 'pilot-uid' }))).toEqual({ all: false, uid: 'pilot-uid' });
      expect(readAccess(LOGIN, PERSONAL, facts({ appUid: 'other-uid' }))).toEqual({ all: false, uid: 'login:sub-1' });
    });

    it('needs an app user for the admin right (a login caller without one is a pilot)', () => {
      expect(readAccess(LOGIN, PERSONAL, facts({ appUid: null, admin: true }))).toEqual({ all: false, uid: 'login:sub-1' });
      expect(readAccess(LOGIN, PERSONAL, facts({ appUid: '', admin: true })).all).toBe(false);
    });

    it('counts only true entries', () => {
      expect(readAccess(PILOT, PERSONAL, facts({ appUid: 'pilot-uid', admin: 'true', onReadAccessList: 1 })).all).toBe(false);
    });
  });
});
