jest.mock('firebase-admin/auth', () => ({
  getAuth: jest.fn().mockReturnValue({
    verifyIdToken: jest.fn()
  })
}));
jest.mock('firebase-admin/database', () => ({
  getDatabase: jest.fn().mockReturnValue({
    ref: jest.fn().mockReturnValue({
      once: jest.fn()
    })
  })
}));

const { getAuth } = require('firebase-admin/auth');
const { getDatabase } = require('firebase-admin/database');
const { fbAuth, fbAdminAuth, fbAuthExcludingShared, fbAdminOrReadAccessAuth } = require('./fbAuth');

describe('functions', () => {
  describe('api/fbAuth', () => {
    let req, res, next;

    beforeEach(() => {
      req = { headers: {} };
      res = {
        status: jest.fn().mockReturnThis(),
        send: jest.fn()
      };
      next = jest.fn();
      jest.clearAllMocks();
    });

    describe('fbAuth', () => {
      it('returns 401 when no authorization header', async () => {
        req.headers = {};
        await fbAuth(req, res, next);
        expect(res.status).toHaveBeenCalledWith(401);
        expect(res.send).toHaveBeenCalledWith('Unauthorized');
        expect(next).not.toHaveBeenCalled();
      });

      it('returns 401 when authorization type is not Bearer', async () => {
        req.headers.authorization = 'Basic abc123';
        await fbAuth(req, res, next);
        expect(res.status).toHaveBeenCalledWith(401);
        expect(res.send).toHaveBeenCalledWith('Unauthorized');
        expect(next).not.toHaveBeenCalled();
      });

      it('sets fbUserId and fbUserEmail then calls next on valid token', async () => {
        req.headers.authorization = 'Bearer valid-token';
        getAuth().verifyIdToken.mockResolvedValue({ uid: 'user123', email: 'user@test.com' });

        await fbAuth(req, res, next);

        expect(getAuth().verifyIdToken).toHaveBeenCalledWith('valid-token', true);
        expect(req.fbUserId).toBe('user123');
        expect(req.fbUserEmail).toBe('user@test.com');
        expect(req.fbSignInProvider).toBeUndefined();
        expect(next).toHaveBeenCalled();
      });

      it('sets whether the address is verified, only for a verified one', async () => {
        req.headers.authorization = 'Bearer valid-token';
        getAuth().verifyIdToken.mockResolvedValue({ uid: 'user123', email: 'user@test.com', email_verified: true });
        await fbAuth(req, res, next);
        expect(req.fbUserEmailVerified).toBe(true);

        for (const emailVerified of [false, undefined, 'true']) {
          getAuth().verifyIdToken.mockResolvedValue({ uid: 'user123', email: 'user@test.com', email_verified: emailVerified });
          await fbAuth(req, res, next);
          expect(req.fbUserEmailVerified).toBe(false);
        }
      });

      it('sets how the session was started', async () => {
        req.headers.authorization = 'Bearer valid-token';
        getAuth().verifyIdToken.mockResolvedValue({ uid: 'guest', firebase: { sign_in_provider: 'custom' } });

        await fbAuth(req, res, next);

        expect(req.fbSignInProvider).toBe('custom');
        expect(next).toHaveBeenCalled();
      });

      it('returns 401 when token verification fails', async () => {
        req.headers.authorization = 'Bearer bad-token';
        getAuth().verifyIdToken.mockRejectedValue(new Error('Invalid token'));

        await fbAuth(req, res, next);

        expect(res.status).toHaveBeenCalledWith(401);
        expect(res.send).toHaveBeenCalledWith('Unauthorized');
        expect(next).not.toHaveBeenCalled();
      });

      it('returns 401 when the token has been revoked', async () => {
        req.headers.authorization = 'Bearer revoked-token';
        const revokedError = new Error('Token revoked');
        revokedError.code = 'auth/id-token-revoked';
        getAuth().verifyIdToken.mockRejectedValue(revokedError);

        await fbAuth(req, res, next);

        expect(getAuth().verifyIdToken).toHaveBeenCalledWith('revoked-token', true);
        expect(res.status).toHaveBeenCalledWith(401);
        expect(res.send).toHaveBeenCalledWith('Unauthorized');
        expect(next).not.toHaveBeenCalled();
      });
    });

    describe('fbAdminAuth', () => {
      it('returns 403 when user is not admin', async () => {
        req.headers.authorization = 'Bearer valid-token';
        req.fbUserId = 'user123';
        getAuth().verifyIdToken.mockResolvedValue({ uid: 'user123', email: 'user@test.com' });
        getDatabase().ref().once.mockResolvedValue({ val: () => false });

        await fbAdminAuth(req, res, next);

        expect(res.status).toHaveBeenCalledWith(403);
        expect(next).not.toHaveBeenCalled();
      });

      it('calls next when user is admin', async () => {
        req.headers.authorization = 'Bearer valid-token';
        getAuth().verifyIdToken.mockResolvedValue({ uid: 'user123', email: 'user@test.com' });
        getDatabase().ref().once.mockResolvedValue({ val: () => true });

        await fbAdminAuth(req, res, next);

        expect(next).toHaveBeenCalled();
      });

      it('returns 500 when database check fails', async () => {
        req.headers.authorization = 'Bearer valid-token';
        getAuth().verifyIdToken.mockResolvedValue({ uid: 'user123', email: 'user@test.com' });
        getDatabase().ref().once.mockRejectedValue(new Error('DB error'));

        await fbAdminAuth(req, res, next);

        expect(res.status).toHaveBeenCalledWith(500);
      });
    });

    describe('fbAuthExcludingShared', () => {
      it('calls next for a normal authenticated user', async () => {
        req.headers.authorization = 'Bearer valid-token';
        getAuth().verifyIdToken.mockResolvedValue({ uid: 'user123', email: 'user@test.com' });

        await fbAuthExcludingShared(req, res, next);

        expect(next).toHaveBeenCalled();
        expect(res.status).not.toHaveBeenCalledWith(403);
      });

      it('returns 403 for a guest shared session', async () => {
        req.headers.authorization = 'Bearer valid-token';
        getAuth().verifyIdToken.mockResolvedValue({ uid: 'guest', email: undefined });

        await fbAuthExcludingShared(req, res, next);

        expect(res.status).toHaveBeenCalledWith(403);
        expect(next).not.toHaveBeenCalled();
      });

      it('returns 403 for a kiosk shared session', async () => {
        req.headers.authorization = 'Bearer valid-token';
        getAuth().verifyIdToken.mockResolvedValue({ uid: 'kiosk', email: undefined });

        await fbAuthExcludingShared(req, res, next);

        expect(res.status).toHaveBeenCalledWith(403);
        expect(next).not.toHaveBeenCalled();
      });

      it('returns 401 (from fbAuth) when unauthenticated, without reaching the shared check', async () => {
        req.headers = {};

        await fbAuthExcludingShared(req, res, next);

        expect(res.status).toHaveBeenCalledWith(401);
        expect(next).not.toHaveBeenCalled();
      });
    });

    describe('fbAdminOrReadAccessAuth', () => {
      // The object every path gives in the other tests
      const sharedRef = getDatabase().ref();
      let entries;

      const signedIn = (token) => {
        req.headers.authorization = 'Bearer valid-token';
        getAuth().verifyIdToken.mockResolvedValue(token);
      };

      beforeEach(() => {
        entries = {};
        getDatabase().ref.mockImplementation(path => ({
          once: jest.fn(() => Promise.resolve({ val: () => (path in entries ? entries[path] : null) }))
        }));
      });

      afterEach(() => {
        getDatabase().ref.mockImplementation(() => sharedRef);
      });

      it('calls next for admins', async () => {
        entries['/admins/admin1'] = true;
        signedIn({ uid: 'admin1', email: 'admin@test.com', email_verified: false });

        await fbAdminOrReadAccessAuth(req, res, next);

        expect(next).toHaveBeenCalled();
        expect(res.status).not.toHaveBeenCalled();
      });

      it('calls next for a login whose verified address is on the read access list', async () => {
        entries['/settings/readAccess/flug%2Eleiter@lspl%2Ech'] = true;
        signedIn({ uid: 'user1', email: 'Flug.Leiter@LSPL.ch', email_verified: true });

        await fbAdminOrReadAccessAuth(req, res, next);

        expect(next).toHaveBeenCalled();
        expect(getDatabase().ref).toHaveBeenCalledWith('/settings/readAccess/flug%2Eleiter@lspl%2Ech');
      });

      it('returns 403 for a listed address that is not verified', async () => {
        entries['/settings/readAccess/flugleiter@lspl%2Ech'] = true;
        signedIn({ uid: 'user1', email: 'flugleiter@lspl.ch' });

        await fbAdminOrReadAccessAuth(req, res, next);

        expect(res.status).toHaveBeenCalledWith(403);
        expect(next).not.toHaveBeenCalled();
      });

      it('returns 403 for a verified address that is not listed, or not as true', async () => {
        signedIn({ uid: 'user1', email: 'pilot@lspl.ch', email_verified: true });
        await fbAdminOrReadAccessAuth(req, res, next);
        expect(res.status).toHaveBeenCalledWith(403);

        entries['/settings/readAccess/pilot@lspl%2Ech'] = 'true';
        await fbAdminOrReadAccessAuth(req, res, next);
        expect(res.status).toHaveBeenCalledTimes(2);
        expect(next).not.toHaveBeenCalled();
      });

      it.each(['guest', 'kiosk'])('returns 403 for the %s session, even with a listed address', async (uid) => {
        entries['/settings/readAccess/flugleiter@lspl%2Ech'] = true;
        signedIn({ uid, email: 'flugleiter@lspl.ch', email_verified: true });

        await fbAdminOrReadAccessAuth(req, res, next);

        expect(res.status).toHaveBeenCalledWith(403);
        expect(next).not.toHaveBeenCalled();
      });

      it('returns 403 for a login without an address', async () => {
        signedIn({ uid: 'user1', email_verified: true });

        await fbAdminOrReadAccessAuth(req, res, next);

        expect(res.status).toHaveBeenCalledWith(403);
      });

      it('returns 500 when a lookup fails', async () => {
        getDatabase().ref.mockImplementation(() => ({ once: jest.fn().mockRejectedValue(new Error('DB error')) }));
        signedIn({ uid: 'user1', email: 'flugleiter@lspl.ch', email_verified: true });

        await fbAdminOrReadAccessAuth(req, res, next);

        expect(res.status).toHaveBeenCalledWith(500);
        expect(next).not.toHaveBeenCalled();
      });

      it('returns 401 (from fbAuth) when unauthenticated', async () => {
        req.headers = {};

        await fbAdminOrReadAccessAuth(req, res, next);

        expect(res.status).toHaveBeenCalledWith(401);
        expect(next).not.toHaveBeenCalled();
      });
    });
  });
});
