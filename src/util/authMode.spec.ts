// The auth mode of the build and the one place that knows which field of
// a sign-in's answer carries the token to sign in with (FA5).
import {setAuthMode, clearAuthMode} from '../../test/authMode';
import {isSessionAuth, signInTokenOf} from './authMode';

const SESSION = {sessionToken: 's'.repeat(43), expiresAt: 1, absoluteExpiresAt: 2, kind: 'personal'};
const CUSTOM = {token: 'custom-token'};

describe('util/authMode', () => {
  afterEach(() => {
    clearAuthMode();
  });

  it('is Firebase mode without the constant', () => {
    clearAuthMode();

    expect(isSessionAuth()).toBe(false);
    expect(signInTokenOf(CUSTOM)).toBe('custom-token');
  });

  describe('signInTokenOf in Firebase mode', () => {
    beforeEach(() => setAuthMode('firebase'));

    it('takes the custom token', () => {
      expect(signInTokenOf(CUSTOM)).toBe('custom-token');
    });

    it.each([
      ['a session', SESSION],
      ['an empty token', {token: ''}],
      ['a token that is no string', {token: 42}],
      ['an error', {error: 'Unauthorized'}],
      ['null', null],
      ['a string', 'custom-token'],
    ])('takes nothing of %s', (_name, answer) => {
      expect(signInTokenOf(answer)).toBeUndefined();
    });
  });

  describe('signInTokenOf in session mode', () => {
    beforeEach(() => setAuthMode('session'));

    it('takes the session token', () => {
      expect(isSessionAuth()).toBe(true);
      expect(signInTokenOf(SESSION)).toBe(SESSION.sessionToken);
    });

    it.each([
      ['a custom token', CUSTOM],
      ['an empty session token', {...SESSION, sessionToken: ''}],
      ['a session token that is no string', {...SESSION, sessionToken: 42}],
      ['an error', {error: 'Unauthorized'}],
      ['null', null],
    ])('takes nothing of %s', (_name, answer) => {
      expect(signInTokenOf(answer)).toBeUndefined();
    });
  });
});
