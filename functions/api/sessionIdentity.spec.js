/** @jest-environment node */
'use strict';

// FA3: who an instance session stands for, and how its uid is logged.

const crypto = require('crypto');
const { emailUidOf, sessionIdentityOf, loggableUid } = require('./sessionIdentity');

describe('functions', () => {
  describe('api/sessionIdentity', () => {
    it('keys a personal session by its normalized e-mail', () => {
      expect(sessionIdentityOf({ kind: 'personal', email: ' Pilot@Example.COM' }))
        .toEqual({ uid: 'pilot@example%2Ecom', email: 'pilot@example.com', emailVerified: true });
      expect(emailUidOf('Pilot@Example.com')).toBe('pilot@example%2Ecom');
      expect(emailUidOf('no address')).toBeNull();
    });

    it('keeps the fixed uids of the shared sessions', () => {
      expect(sessionIdentityOf({ kind: 'guest' })).toEqual({ uid: 'guest', email: null, emailVerified: false });
      expect(sessionIdentityOf({ kind: 'kiosk' })).toEqual({ uid: 'kiosk', email: null, emailVerified: false });
    });

    describe('loggableUid', () => {
      it('logs the uid of an address as a stable pseudonym, never the address', () => {
        const logged = loggableUid('pilot@example%2Ecom');
        const hash = crypto.createHash('sha256').update('pilot@example%2Ecom').digest('hex');

        expect(logged).toBe(`email:${hash.slice(0, 12)}`);
        expect(loggableUid('pilot@example%2Ecom')).toBe(logged);
        expect(logged).not.toContain('pilot');
        expect(loggableUid('other@example%2Ecom')).not.toBe(logged);
      });

      it.each([
        ['a Firebase uid', 'Xy12AbCdEfGh34'],
        ['the guest', 'guest'],
        ['the kiosk', 'kiosk'],
        ['a caller of the central login', 'login:b3c1d0e2'],
        ['no uid', undefined],
        ['null', null],
      ])('logs %s unchanged, as always', (_, uid) => {
        expect(loggableUid(uid)).toBe(uid);
      });
    });
  });
});
