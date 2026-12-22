global.__FIREBASE_API_KEY__ = 'test-api-key';
global.__FIREBASE_PROJECT_ID__ = 'test-project';

jest.mock('firebase/app', () => ({
  initializeApp: jest.fn(),
  getApps: jest.fn(() => []),
}));

jest.mock('firebase/auth', () => ({
  getAuth: jest.fn(),
  onAuthStateChanged: jest.fn(),
  signInWithCustomToken: jest.fn(),
  signOut: jest.fn(),
  setPersistence: jest.fn(() => Promise.resolve()),
  browserLocalPersistence: 'browserLocalPersistence',
  browserSessionPersistence: 'browserSessionPersistence',
}));

import { initializeApp, getApps } from 'firebase/app';
import {
  getAuth,
  onAuthStateChanged,
  signInWithCustomToken,
  signOut,
  setPersistence,
} from 'firebase/auth';
import {
  watchAuthState,
  authenticate,
  requestSignInCode,
  verifyOtpCode,
  unauth,
  getIdToken,
  isSignedIn,
  currentUid,
} from './firebase';
import * as firebaseModule from './firebase';

describe('util/firebase', () => {
  let mockAuth;

  beforeEach(() => {
    mockAuth = {
      currentUser: { getIdToken: jest.fn() },
    };

    jest.clearAllMocks();
    (getApps as jest.Mock).mockReturnValue([]);
    (getAuth as jest.Mock).mockReturnValue(mockAuth);
  });

  describe('initialization', () => {
    it('calls initializeApp when apps list is empty', () => {
      (getApps as jest.Mock).mockReturnValue([]);
      watchAuthState(jest.fn());
      expect(initializeApp).toHaveBeenCalled();
    });

    it('does not call initializeApp when already initialized', () => {
      (getApps as jest.Mock).mockReturnValue([{}]);
      watchAuthState(jest.fn());
      expect(initializeApp).not.toHaveBeenCalled();
    });

    // Firebase Auth needs the API key only: the client reaches its data
    // through the app API and knows no database URL.
    it('passes initializeApp the API key and no database URL', () => {
      watchAuthState(jest.fn());

      expect(initializeApp).toHaveBeenCalledTimes(1);
      expect(initializeApp).toHaveBeenCalledWith({ apiKey: 'test-api-key' });
      expect((initializeApp as jest.Mock).mock.calls[0][0]).not.toHaveProperty('databaseURL');
    });
  });

  // The Cypress specs reach the app through window.firebase: they sign in
  // and out, and go through the app API for their data. No database
  // reference is handed out (getRef is gone).
  describe('Cypress bridge', () => {
    const BRIDGE = [
      'apiRequest',
      'authenticate',
      'changeSettingList',
      'getIdToken',
      'loadSetting',
      'loadSettingList',
      'saveSetting',
      'unauth',
    ];

    const loadFreshModule = () => {
      jest.isolateModules(() => {
        require('./firebase');
      });
    };

    afterEach(() => {
      delete (window as any).Cypress;
      delete (window as any).firebase;
    });

    it('has exactly the sign-in and app API members under Cypress', () => {
      (window as any).Cypress = {};
      delete (window as any).firebase;

      loadFreshModule();

      const bridge = (window as any).firebase;
      expect(Object.keys(bridge).sort()).toEqual(BRIDGE);
      BRIDGE.forEach(name => expect(typeof bridge[name]).toBe('function'));
    });

    it('hands out no database reference', () => {
      (window as any).Cypress = {};
      delete (window as any).firebase;

      loadFreshModule();

      expect((window as any).firebase.getRef).toBeUndefined();
    });

    it('is not set up outside Cypress', () => {
      delete (window as any).Cypress;
      delete (window as any).firebase;

      loadFreshModule();

      expect((window as any).firebase).toBeUndefined();
    });
  });

  // The database reference helper was the direct write path of the
  // movements; the app now saves them through the API.
  it('has no default export', () => {
    expect((firebaseModule as any).default).toBeUndefined();
  });

  describe('watchAuthState', () => {
    it('calls onAuthStateChanged with auth instance and callback', () => {
      const cb = jest.fn();
      watchAuthState(cb);
      expect(onAuthStateChanged).toHaveBeenCalledWith(mockAuth, cb);
    });
  });

  describe('authenticate', () => {
    it('resolves with user when signInWithCustomToken succeeds', async () => {
      const mockUser = { uid: 'user123' };
      (signInWithCustomToken as jest.Mock).mockResolvedValue(mockUser);

      const result = await authenticate('valid-token');
      expect(result).toBe(mockUser);
      expect(signInWithCustomToken).toHaveBeenCalledWith(mockAuth, 'valid-token');
    });

    it('does not change persistence for individual users (default path)', async () => {
      (signInWithCustomToken as jest.Mock).mockResolvedValue({ uid: 'u' });

      await authenticate('valid-token');

      expect(setPersistence).not.toHaveBeenCalled();
    });

    it('uses session persistence for shared devices (kiosk / guest)', async () => {
      (signInWithCustomToken as jest.Mock).mockResolvedValue({ uid: 'kiosk' });

      await authenticate('valid-token', true);

      expect(setPersistence).toHaveBeenCalledWith(mockAuth, 'browserSessionPersistence');
      expect(signInWithCustomToken).toHaveBeenCalledWith(mockAuth, 'valid-token');
    });

    it('rejects when signInWithCustomToken fails', async () => {
      (signInWithCustomToken as jest.Mock).mockRejectedValue(new Error('auth error'));
      await expect(authenticate('bad-token')).rejects.toThrow('auth error');
    });
  });

  describe('requestSignInCode', () => {
    let originalFetch;

    beforeEach(() => {
      originalFetch = global.fetch;
    });

    afterEach(() => {
      global.fetch = originalFetch;
    });

    it('resolves on success (returns undefined, no code in response)', async () => {
      const mockResponse = {
        ok: true,
        json: jest.fn().mockResolvedValue({ success: true }),
      };
      global.fetch = jest.fn().mockResolvedValue(mockResponse);

      const result = await requestSignInCode('user@example.com', 'Thun', '#003863', 'de');
      expect(result).toBeUndefined();
      expect(global.fetch).toHaveBeenCalledWith(
        expect.stringContaining('generateSignInCode'),
        expect.objectContaining({ method: 'POST' })
      );
    });

    it('sends airportName and themeColor to server', async () => {
      const mockResponse = { ok: true };
      global.fetch = jest.fn().mockResolvedValue(mockResponse);

      await requestSignInCode('user@example.com', 'Thun', '#003863', 'de');

      const fetchCall = (global.fetch as jest.Mock).mock.calls[0];
      const body = JSON.parse(fetchCall[1].body);
      expect(body).toEqual({
        email: 'user@example.com',
        airportName: 'Thun',
        themeColor: '#003863',
        language: 'de',
      });
    });

    it('does not expose code in response', async () => {
      const mockResponse = {
        ok: true,
        json: jest.fn().mockResolvedValue({ success: true }),
      };
      global.fetch = jest.fn().mockResolvedValue(mockResponse);

      const result = await requestSignInCode('user@example.com', 'Thun', '#003863', 'de');
      // Result should be undefined (not an object with code)
      expect(result).toBeUndefined();
    });

    it('rejects when response is not ok with error from body', async () => {
      const mockResponse = {
        ok: false,
        json: jest.fn().mockResolvedValue({ error: 'Invalid email' }),
      };
      global.fetch = jest.fn().mockResolvedValue(mockResponse);

      await expect(requestSignInCode('bad@example.com', 'Thun', '#003863', 'de'))
        .rejects.toThrow('Invalid email');
    });

    it('uses fallback error message when response has no error field', async () => {
      const mockResponse = {
        ok: false,
        json: jest.fn().mockResolvedValue({}),
      };
      global.fetch = jest.fn().mockResolvedValue(mockResponse);

      await expect(requestSignInCode('user@example.com', 'Thun', '#003863', 'de'))
        .rejects.toThrow('Failed to send sign-in code');
    });

    it('rejects when fetch throws', async () => {
      global.fetch = jest.fn().mockRejectedValue(new Error('Network error'));

      await expect(requestSignInCode('user@example.com', 'Thun', '#003863', 'de'))
        .rejects.toThrow('Network error');
    });
  });

  describe('verifyOtpCode', () => {
    let originalFetch;

    beforeEach(() => {
      originalFetch = global.fetch;
    });

    afterEach(() => {
      global.fetch = originalFetch;
    });

    it('resolves with token on success', async () => {
      const mockResponse = {
        ok: true,
        json: jest.fn().mockResolvedValue({ token: 'custom-token-abc' }),
      };
      global.fetch = jest.fn().mockResolvedValue(mockResponse);

      const result = await verifyOtpCode('user@example.com', '123456');
      expect(result).toBe('custom-token-abc');
      expect(global.fetch).toHaveBeenCalledWith(
        expect.stringContaining('verifySignInCode'),
        expect.objectContaining({ method: 'POST' })
      );
    });

    it('rejects when response is not ok', async () => {
      const mockResponse = {
        ok: false,
        json: jest.fn().mockResolvedValue({ error: 'Invalid or expired code' }),
      };
      global.fetch = jest.fn().mockResolvedValue(mockResponse);

      await expect(verifyOtpCode('user@example.com', '000000'))
        .rejects.toThrow('Invalid or expired code');
    });

    it('uses fallback error message when response has no error field', async () => {
      const mockResponse = {
        ok: false,
        json: jest.fn().mockResolvedValue({}),
      };
      global.fetch = jest.fn().mockResolvedValue(mockResponse);

      await expect(verifyOtpCode('user@example.com', '000000'))
        .rejects.toThrow('Invalid or expired code');
    });
  });

  describe('unauth', () => {
    it('calls signOut with auth instance', () => {
      unauth();
      expect(signOut).toHaveBeenCalledWith(mockAuth);
    });
  });

  // The last database read of the operator check (a row by path) goes
  // through the app API: no generic value loader is left.
  describe('loadValue', () => {
    it('is gone', () => {
      expect((firebaseModule as any).loadValue).toBeUndefined();
    });
  });

  describe('getIdToken', () => {
    it('calls currentUser.getIdToken()', () => {
      const mockToken = Promise.resolve('id-token');
      mockAuth.currentUser.getIdToken.mockReturnValue(mockToken);

      const result = getIdToken();
      expect(mockAuth.currentUser.getIdToken).toHaveBeenCalled();
      expect(result).toBe(mockToken);
    });
  });

  describe('isSignedIn', () => {
    it('returns true when a user is signed in', () => {
      expect(isSignedIn()).toBe(true);
    });

    it('returns false when nobody is signed in', () => {
      mockAuth.currentUser = null;
      expect(isSignedIn()).toBe(false);
    });
  });

  describe('currentUid', () => {
    it('returns the uid of the signed-in user', () => {
      mockAuth.currentUser = { uid: 'alice-uid', getIdToken: jest.fn() };

      expect(currentUid()).toBe('alice-uid');
      expect(getAuth).toHaveBeenCalled();
    });

    it('returns null when nobody is signed in', () => {
      mockAuth.currentUser = null;

      expect(currentUid()).toBeNull();
    });
  });
});
