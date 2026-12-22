import {needsEmailConfirmation} from './emailConfirmation';

describe('util', () => {
  describe('emailConfirmation', () => {
    describe('needsEmailConfirmation', () => {
      const PILOT = {uid: 'pilot', email: 'pilot@example.com', emailVerified: false, guest: false, kiosk: false};

      afterEach(() => {
        delete (global as any).__CONF__;
      });

      describe('where logins are personal', () => {
        beforeEach(() => {
          (global as any).__CONF__ = {loginForm: 'email'};
        });

        // Only a verified address owns movements there: without it the
        // pilot can neither list nor record their own
        it('is true for a pilot whose address is not verified', () => {
          expect(needsEmailConfirmation(PILOT)).toBe(true);
          expect(needsEmailConfirmation({...PILOT, emailVerified: undefined})).toBe(true);
        });

        it('is false for a verified address', () => {
          expect(needsEmailConfirmation({...PILOT, emailVerified: true})).toBe(false);
        });

        it('is false for the shared guest and kiosk sessions', () => {
          expect(needsEmailConfirmation({...PILOT, uid: 'guest', guest: true})).toBe(false);
          expect(needsEmailConfirmation({...PILOT, uid: 'kiosk', kiosk: true})).toBe(false);
        });

        it('is false without an address or a session', () => {
          expect(needsEmailConfirmation({...PILOT, email: null})).toBe(false);
          expect(needsEmailConfirmation({...PILOT, email: ''})).toBe(false);
          expect(needsEmailConfirmation(null)).toBe(false);
          expect(needsEmailConfirmation(undefined)).toBe(false);
        });
      });

      it('is false where logins are shared', () => {
        (global as any).__CONF__ = {loginForm: 'usernamePassword'};
        expect(needsEmailConfirmation(PILOT)).toBe(false);
      });

      it('is false without a configuration', () => {
        expect(needsEmailConfirmation(PILOT)).toBe(false);
      });
    });
  });
});
