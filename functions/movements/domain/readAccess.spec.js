'use strict';

const { readAccess, ownsMovements, isCreatedBy } = require('./readAccess');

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

  describe('ownsMovements', () => {
    it('lets a proven address own movements on both accesses', () => {
      expect(ownsMovements(PILOT, PERSONAL)).toBe(true);
      expect(ownsMovements(PILOT, SHARED)).toBe(true);
      expect(ownsMovements(LOGIN, PERSONAL)).toBe(true);
    });

    it('needs proof of the address only where logins are personal', () => {
      expect(ownsMovements({ ...PILOT, emailVerified: false }, PERSONAL)).toBe(false);
      expect(ownsMovements({ ...PILOT, emailVerified: undefined }, PERSONAL)).toBe(false);
      expect(ownsMovements({ ...PILOT, emailVerified: 'true' }, PERSONAL)).toBe(false);
      expect(ownsMovements({ ...PILOT, emailVerified: false }, SHARED)).toBe(true);
    });

    it('needs an address, a non-empty string', () => {
      [undefined, null, '', 42, ['pilot@example.com'], { email: 'pilot@example.com' }].forEach(email => {
        expect([email, ownsMovements({ ...PILOT, email }, PERSONAL)]).toEqual([email, false]);
        expect([email, ownsMovements({ ...PILOT, email }, SHARED)]).toEqual([email, false]);
      });
    });
  });

  describe('isCreatedBy', () => {
    it('takes a movement created with exactly the address', () => {
      expect(isCreatedBy({ createdBy: 'pilot@example.com' }, 'pilot@example.com')).toBe(true);
    });

    it('counts letter case, as the rules compare the address', () => {
      expect(isCreatedBy({ createdBy: 'PILOT@example.com' }, 'pilot@example.com')).toBe(false);
      expect(isCreatedBy({ createdBy: 'pilot@example.com' }, 'Pilot@Example.com')).toBe(false);
    });

    it('takes no address that only begins or ends with the caller\'s', () => {
      expect(isCreatedBy({ createdBy: 'pilot@example.com_9999999995' }, 'pilot@example.com')).toBe(false);
      expect(isCreatedBy({ createdBy: 'pilot@example.co' }, 'pilot@example.com')).toBe(false);
      expect(isCreatedBy({ createdBy: ' pilot@example.com' }, 'pilot@example.com')).toBe(false);
    });

    it('takes nothing without a creator or without an address', () => {
      expect(isCreatedBy({}, 'pilot@example.com')).toBe(false);
      expect(isCreatedBy({ createdBy: null }, 'pilot@example.com')).toBe(false);
      expect(isCreatedBy({ createdBy: '' }, '')).toBe(false);
      expect(isCreatedBy({ createdBy: undefined }, undefined)).toBe(false);
      expect(isCreatedBy({ createdBy: null }, null)).toBe(false);
      expect(isCreatedBy({ createdBy: 42 }, 42)).toBe(false);
    });

    it('takes nothing that is no movement', () => {
      expect(isCreatedBy(null, 'pilot@example.com')).toBe(false);
      expect(isCreatedBy(undefined, 'pilot@example.com')).toBe(false);
      expect(isCreatedBy('pilot@example.com', 'pilot@example.com')).toBe(false);
    });

    // As the web app's gate (fullView.js, mayReadInFull): only a stored
    // field counts, never one inherited through the prototype chain (a
    // child key '__proto__' could give the read value a prototype).
    it('takes no createdBy inherited through the prototype chain', () => {
      const inherited = Object.create({ createdBy: 'pilot@example.com' });
      const viaProto = JSON.parse('{"__proto__": {"createdBy": "pilot@example.com"}}');
      Object.setPrototypeOf(viaProto, viaProto.__proto__);

      expect(inherited.createdBy).toBe('pilot@example.com');
      expect(viaProto.createdBy).toBe('pilot@example.com');
      expect(isCreatedBy(inherited, 'pilot@example.com')).toBe(false);
      expect(isCreatedBy(viaProto, 'pilot@example.com')).toBe(false);
    });
  });
});
