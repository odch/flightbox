'use strict';

const { mayReadReports, ADMIN_REQUIRED } = require('./reportAccess');

// Actors as appAuth resolves them (functions/api/http/appAuth.js)
const ADMIN = Object.freeze({
  uid: 'a1',
  email: 'admin@example.com',
  emailVerified: true,
  isAdmin: true,
  isGuest: false,
  isKiosk: false,
});

describe('functions', () => {
  describe('reports/domain/reportAccess', () => {
    it('lets an admin of this instance read the report data', () => {
      expect(mayReadReports(ADMIN)).toBe(true);
    });

    it('lets the static admin login without an address read the report data', () => {
      expect(mayReadReports({ ...ADMIN, uid: 'admin', email: null, emailVerified: false })).toBe(true);
    });

    it('lets an admin read whose actor names the flags only as needed', () => {
      expect(mayReadReports({ isAdmin: true, isGuest: false, isKiosk: false })).toBe(true);
    });

    it.each([
      ['a pilot', { ...ADMIN, uid: 'p1', email: 'pilot@example.com', isAdmin: false }],
      ['an admin flag that is not the boolean true', { ...ADMIN, isAdmin: 'true' }],
      ['an admin flag of 1', { ...ADMIN, isAdmin: 1 }],
      ['the guest session with an admin entry', { ...ADMIN, uid: 'guest', email: null, isGuest: true }],
      ['the kiosk session with an admin entry', { ...ADMIN, uid: 'kiosk', email: null, isKiosk: true }],
      ['a caller whose token carries no scopes', { ...ADMIN, uid: 'login:acc-1', scopes: [] }],
      ['a caller whose token carries scopes', { ...ADMIN, uid: 'login:acc-1', scopes: ['movements:read'] }],
      ['no actor (null)', null],
      ['no actor (undefined)', undefined],
    ])('refuses %s', (_, actor) => {
      expect(mayReadReports(actor)).toBe(false);
    });

    it('refuses a login with read access, which may read the movement list but not the reports', () => {
      expect(mayReadReports({
        uid: 'r1',
        email: 'reader@example.com',
        emailVerified: true,
        isAdmin: false,
        isGuest: false,
        isKiosk: false,
      })).toBe(false);
    });

    it('names the refusal like requireAdmin does', () => {
      expect(ADMIN_REQUIRED).toBe('admin-required');
    });
  });
});
