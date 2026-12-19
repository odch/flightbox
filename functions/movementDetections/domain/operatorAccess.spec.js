/** @jest-environment node */
'use strict';

const { operatorRefusal, visibilityRefusal } = require('./operatorAccess');

// Actors as appAuth builds them (functions/api/http/appAuth.js).
const actor = overrides => ({
  uid: 'admin-uid',
  email: 'admin@example.com',
  emailVerified: true,
  isAdmin: true,
  isGuest: false,
  isKiosk: false,
  ...overrides,
});

describe('functions', () => {
  describe('movementDetections/domain/operatorAccess', () => {
    describe('operatorRefusal', () => {
      it('lets an admin pass', () => {
        expect(operatorRefusal(actor())).toBeNull();
      });

      it('lets a static admin login without e-mail pass', () => {
        expect(operatorRefusal(actor({ uid: 'admin', email: null, emailVerified: false }))).toBeNull();
      });

      it.each([
        ['a pilot', actor({ uid: 'pilot-uid', isAdmin: false })],
        ['an admin flag that is truthy but not true', actor({ isAdmin: 'true' })],
        ['an admin flag of 1', actor({ isAdmin: 1 })],
        ['an actor without the flag', { uid: 'x' }],
        ['a missing actor', undefined],
        ['a null actor', null],
        ['a caller of the central login (scopes)', actor({ uid: 'login:acc-1', scopes: ['movements:read'] })],
        ['a central-login actor even if marked admin', actor({ uid: 'login:acc-1', scopes: [] })],
      ])('refuses %s as admin-required', (label, value) => {
        expect(operatorRefusal(value)).toBe('admin-required');
      });

      it.each([
        ['the guest session', actor({ uid: 'guest', email: null, isGuest: true })],
        ['the kiosk session', actor({ uid: 'kiosk', email: null, isKiosk: true })],
      ])('refuses %s listed in /admins as shared-session', (label, value) => {
        expect(operatorRefusal(value)).toBe('shared-session');
      });

      it('refuses a non-admin guest as admin-required (the admin check comes first)', () => {
        expect(operatorRefusal(actor({ uid: 'guest', isAdmin: false, isGuest: true }))).toBe('admin-required');
      });
    });

    describe('visibilityRefusal', () => {
      it('lets the flag true pass', () => {
        expect(visibilityRefusal(true)).toBeNull();
      });

      it.each([[false], ['true'], [1], [null], [undefined], [{}]])('refuses the flag %p', flag => {
        expect(visibilityRefusal(flag)).toBe('movement-detection-not-visible');
      });
    });
  });
});
