// The auth mode of the build (FA5)
import {setAuthMode, clearAuthMode} from '../../test/authMode';
import {isSessionAuth} from './authMode';

describe('util/authMode', () => {
  afterEach(() => {
    clearAuthMode();
  });

  it('is Firebase mode without the constant', () => {
    clearAuthMode();

    expect(isSessionAuth()).toBe(false);
  });

  it('is Firebase mode with firebaseAuth true', () => {
    setAuthMode('firebase');

    expect(isSessionAuth()).toBe(false);
  });

  it('is session mode with firebaseAuth false', () => {
    setAuthMode('session');

    expect(isSessionAuth()).toBe(true);
  });
});
