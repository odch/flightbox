'use strict';

const { personalLoginsOf, mayHaveReadAccess, sessionFlagsOf } = require('./sessionFlags');

const DEFAULTS = Object.freeze({
  admin: false,
  readAccess: false,
  links: true,
  hintsDismissable: true,
  movementDetectionVisible: false,
});

describe('functions', () => {
  describe('account/domain/sessionFlags', () => {
    describe('personalLoginsOf', () => {
      it('is true for a project with e-mail logins', () => {
        expect(personalLoginsOf({ loginForm: 'email' })).toBe(true);
      });

      it.each([
        ['shared access', { loginForm: 'usernamePassword' }],
        ['no login form', {}],
        ['no generated config (DISABLED)', { reportApiEnabled: false }],
        ['an upper-case value', { loginForm: 'EMAIL' }],
        ['null', null],
        ['undefined', undefined],
      ])('is false for %s', (_, config) => {
        expect(personalLoginsOf(config)).toBe(false);
      });
    });

    describe('mayHaveReadAccess', () => {
      const actor = overrides => ({
        uid: 'operator-uid',
        email: 'operator@example.com',
        emailVerified: true,
        isAdmin: false,
        isGuest: false,
        isKiosk: false,
        ...overrides,
      });

      it('is true for a verified personal login with an address', () => {
        expect(mayHaveReadAccess(actor(), true)).toBe(true);
      });

      it.each([
        ['personal logins off', {}, false],
        ['personal logins not strictly true', {}, 'true'],
        ['personal logins undefined', {}, undefined],
        ['an unverified address', { emailVerified: false }, true],
        ['emailVerified not strictly true', { emailVerified: 'true' }, true],
        ['emailVerified missing', { emailVerified: undefined }, true],
        ['the guest session', { uid: 'guest', isGuest: true }, true],
        ['the kiosk session', { uid: 'kiosk', isKiosk: true }, true],
        ['no address', { email: null }, true],
        ['an empty address', { email: '' }, true],
        ['an address that is no string', { email: 42 }, true],
      ])('is false for %s', (_, overrides, personalLogins) => {
        expect(mayHaveReadAccess(actor(overrides), personalLogins)).toBe(false);
      });

      it('gives admins no list check of their own', () => {
        expect(mayHaveReadAccess(actor({ isAdmin: true }), true)).toBe(true);
        expect(mayHaveReadAccess(actor({ isAdmin: true, emailVerified: false }), true)).toBe(false);
      });
    });

    describe('sessionFlagsOf', () => {
      it.each([
        ['no login record', null],
        ['undefined', undefined],
        ['a login stored as true', true],
        ['a string', 'admin'],
        ['a number', 1],
        ['a list', [true]],
        ['an empty record', {}],
      ])('gives the defaults for %s', (_, stored) => {
        expect(sessionFlagsOf(stored, false)).toEqual(DEFAULTS);
      });

      it('takes each flag of the record', () => {
        expect(
          sessionFlagsOf({ admin: true, links: false, hintsDismissable: false, movementDetectionVisible: true }, true),
        ).toEqual({
          admin: true,
          readAccess: true,
          links: false,
          hintsDismissable: false,
          movementDetectionVisible: true,
        });
      });

      it.each([
        ['admin true', { admin: true }, { admin: true }],
        ['admin false', { admin: false }, {}],
        ["admin 'true'", { admin: 'true' }, {}],
        ['admin 1', { admin: 1 }, {}],
        ['links false', { links: false }, { links: false }],
        ['links true', { links: true }, {}],
        ["links 'no'", { links: 'no' }, {}],
        ['links null', { links: null }, {}],
        ['hintsDismissable false', { hintsDismissable: false }, { hintsDismissable: false }],
        ['hintsDismissable true', { hintsDismissable: true }, {}],
        ['hintsDismissable 0', { hintsDismissable: 0 }, {}],
        ['movementDetectionVisible true', { movementDetectionVisible: true }, { movementDetectionVisible: true }],
        ['movementDetectionVisible false', { movementDetectionVisible: false }, {}],
        ["movementDetectionVisible 'true'", { movementDetectionVisible: 'true' }, {}],
        ['an unknown key', { readAccess: true, other: 1 }, {}],
      ])('reads %s', (_, stored, expected) => {
        expect(sessionFlagsOf(stored, false)).toEqual({ ...DEFAULTS, ...expected });
      });

      it.each([
        [true, true],
        [false, false],
        [undefined, false],
        [null, false],
        ['true', false],
        [1, false],
      ])('takes readAccess %p as %p', (listed, readAccess) => {
        expect(sessionFlagsOf(null, listed)).toEqual({ ...DEFAULTS, readAccess });
      });

      it('answers exactly the five flags, always booleans', () => {
        const flags = sessionFlagsOf({ admin: 'x', links: 'y', extra: true }, 'z');
        expect(Object.keys(flags).sort()).toEqual(
          ['admin', 'hintsDismissable', 'links', 'movementDetectionVisible', 'readAccess'],
        );
        Object.values(flags).forEach(value => expect(typeof value).toBe('boolean'));
      });
    });
  });
});
