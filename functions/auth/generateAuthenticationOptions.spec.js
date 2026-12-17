describe('functions', () => {
  describe('auth/generateAuthenticationOptions', () => {
    let mockAdmin;
    let mockCors;
    let capturedHandler;
    let capturedOptions;
    let mockCredentialsRef;
    let mockAuthAdmin;
    let mockGenerateAuthenticationOptions;
    let mockPersistChallenge;
    let mockGetRpConfig;
    let mockGenerateDecoyCredentials;

    beforeEach(() => {
      jest.resetModules();
      capturedHandler = null;

      mockCors = jest.fn().mockImplementation((req, res, cb) => cb());

      mockCredentialsRef = {
        child: jest.fn().mockReturnThis(),
        once: jest.fn().mockResolvedValue({ exists: () => false, val: () => null }),
      };

      mockAuthAdmin = {
        getUserByEmail: jest.fn(),
      };

      mockAdmin = {
        getDatabase: jest.fn().mockReturnValue({ ref: jest.fn().mockReturnValue(mockCredentialsRef) }),
        getAuth: jest.fn().mockReturnValue(mockAuthAdmin),
      };

      mockGenerateAuthenticationOptions = jest.fn().mockResolvedValue({
        challenge: 'auth-challenge',
        rpId: 'flightbox.ch',
      });
      mockPersistChallenge = jest.fn().mockResolvedValue('ck-456');
      mockGetRpConfig = jest.fn().mockReturnValue({
        rpID: 'flightbox.ch',
        expectedOrigins: ['https://flightbox.ch'],
      });
      mockGenerateDecoyCredentials = jest.fn().mockReturnValue([
        { id: 'decoy-cred', transports: ['internal'] },
      ]);

      jest.mock('firebase-admin/database', () => mockAdmin);
      jest.mock('firebase-admin/auth', () => mockAdmin);
      jest.mock('firebase-functions/v2/https', () => ({
        onRequest: (opts, handler) => { capturedOptions = opts; capturedHandler = handler; },
      }));
      jest.mock('cors', () => () => mockCors);
      jest.mock('@simplewebauthn/server', () => ({
        generateAuthenticationOptions: mockGenerateAuthenticationOptions,
      }));
      jest.mock('./webauthnHelpers', () => ({
        getRpConfig: mockGetRpConfig,
        persistChallenge: mockPersistChallenge,
        generateDecoyCredentials: mockGenerateDecoyCredentials,
      }));

      require('./generateAuthenticationOptions');
    });

    const makeReq = (method, body = {}) => ({ method, body });
    const makeRes = () => ({ status: jest.fn().mockReturnThis(), json: jest.fn() });

    it('caps concurrency with maxInstances to bound the challenge-write flood', () => {
      expect(capturedOptions.maxInstances).toBe(10);
    });

    it('returns 405 on GET', async () => {
      const res = makeRes();
      await capturedHandler(makeReq('GET'), res);
      expect(res.status).toHaveBeenCalledWith(405);
    });

    it('returns 400 on invalid email format', async () => {
      const res = makeRes();
      await capturedHandler(makeReq('POST', { email: 'not-an-email' }), res);
      expect(res.status).toHaveBeenCalledWith(400);
    });

    it('returns usernameless options when no email given', async () => {
      const res = makeRes();
      await capturedHandler(makeReq('POST', {}), res);

      expect(mockGenerateAuthenticationOptions).toHaveBeenCalledWith(expect.objectContaining({
        rpID: 'flightbox.ch',
        allowCredentials: [],
        userVerification: 'preferred',
      }));
      expect(mockPersistChallenge).toHaveBeenCalledWith(expect.objectContaining({
        type: 'authentication',
        uid: null,
        email: null,
      }));
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({
        options: expect.objectContaining({ challenge: 'auth-challenge' }),
        challengeKey: 'ck-456',
      });
    });

    it('returns decoy allowCredentials for unknown email (no enrollment disclosure)', async () => {
      const notFound = Object.assign(new Error('no user'), { code: 'auth/user-not-found' });
      mockAuthAdmin.getUserByEmail.mockRejectedValue(notFound);

      const res = makeRes();
      await capturedHandler(makeReq('POST', { email: 'UNKNOWN@Example.com' }), res);

      expect(mockAuthAdmin.getUserByEmail).toHaveBeenCalledWith('unknown@example.com');
      // Unknown email must not yield an empty list (which would reveal it is not
      // enrolled); the endpoint substitutes decoy credentials instead.
      expect(mockGenerateDecoyCredentials).toHaveBeenCalledWith('unknown@example.com');
      const call = mockGenerateAuthenticationOptions.mock.calls[0][0];
      expect(call.allowCredentials).toEqual([{ id: 'decoy-cred', transports: ['internal'] }]);
      expect(mockPersistChallenge).toHaveBeenCalledWith(expect.objectContaining({
        uid: null,
        email: 'unknown@example.com',
      }));
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('returns decoy allowCredentials for a known email with no passkeys', async () => {
      mockAuthAdmin.getUserByEmail.mockResolvedValue({ uid: 'u1' });
      mockCredentialsRef.once.mockResolvedValue({ exists: () => false, val: () => null });

      const res = makeRes();
      await capturedHandler(makeReq('POST', { email: 'a@b.c' }), res);

      expect(mockGenerateDecoyCredentials).toHaveBeenCalledWith('a@b.c');
      const call = mockGenerateAuthenticationOptions.mock.calls[0][0];
      expect(call.allowCredentials).toEqual([{ id: 'decoy-cred', transports: ['internal'] }]);
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('returns populated allowCredentials for known email', async () => {
      mockAuthAdmin.getUserByEmail.mockResolvedValue({ uid: 'u1' });
      mockCredentialsRef.once.mockResolvedValue({
        exists: () => true,
        val: () => ({
          'Y3JlZEE': { transports: ['internal'] },
        }),
      });

      const res = makeRes();
      await capturedHandler(makeReq('POST', { email: 'a@b.c' }), res);

      const call = mockGenerateAuthenticationOptions.mock.calls[0][0];
      expect(call.allowCredentials).toHaveLength(1);
      expect(call.allowCredentials[0].id).toBe('Y3JlZEE');
      expect(call.allowCredentials[0].transports).toEqual(['internal']);
      // Real credentials are returned as-is; no decoy substitution.
      expect(mockGenerateDecoyCredentials).not.toHaveBeenCalled();

      expect(mockPersistChallenge).toHaveBeenCalledWith(expect.objectContaining({
        uid: 'u1',
        email: 'a@b.c',
      }));
      expect(res.status).toHaveBeenCalledWith(200);
    });

    // The guest user can carry an address; its passkeys (registered
    // before the fix) must not be offered, and the answer must look like
    // the one for an address without an account.
    it('answers an address of the guest session like an unknown one', async () => {
      mockCredentialsRef.once.mockResolvedValue({
        exists: () => true,
        val: () => ({ cred2: { transports: ['internal'] } }),
      });
      const notFound = Object.assign(new Error('no user'), { code: 'auth/user-not-found' });
      mockAuthAdmin.getUserByEmail.mockRejectedValueOnce(notFound).mockResolvedValueOnce({ uid: 'guest' });

      const unknownRes = makeRes();
      await capturedHandler(makeReq('POST', { email: 'guest@example.com' }), unknownRes);
      const guestRes = makeRes();
      await capturedHandler(makeReq('POST', { email: 'guest@example.com' }), guestRes);

      expect(mockAuthAdmin.getUserByEmail).toHaveBeenNthCalledWith(2, 'guest@example.com');
      expect(mockGenerateDecoyCredentials).toHaveBeenNthCalledWith(2, 'guest@example.com');
      const [unknownOptions, guestOptions] = mockGenerateAuthenticationOptions.mock.calls.map(([options]) => options);
      expect(guestOptions.allowCredentials).toEqual([{ id: 'decoy-cred', transports: ['internal'] }]);
      expect(guestOptions).toEqual(unknownOptions);
      const [unknownChallenge, guestChallenge] = mockPersistChallenge.mock.calls.map(([record]) => record);
      expect(guestChallenge).toEqual(expect.objectContaining({ uid: null, email: 'guest@example.com' }));
      expect(guestChallenge).toEqual(unknownChallenge);
      expect(guestRes.status).toHaveBeenCalledWith(200);
      expect(guestRes.json.mock.calls).toEqual(unknownRes.json.mock.calls);
      // /webauthnCredentials/guest is not read
      expect(mockCredentialsRef.once).not.toHaveBeenCalled();
      expect(mockCredentialsRef.child).not.toHaveBeenCalledWith('guest');
    });

    it('answers an address of the kiosk session with decoys', async () => {
      mockCredentialsRef.once.mockResolvedValue({
        exists: () => true,
        val: () => ({ cred3: { transports: ['usb'] } }),
      });
      mockAuthAdmin.getUserByEmail.mockResolvedValue({ uid: 'kiosk' });

      const res = makeRes();
      await capturedHandler(makeReq('POST', { email: 'kiosk@example.com' }), res);

      const call = mockGenerateAuthenticationOptions.mock.calls[0][0];
      expect(call.allowCredentials).toEqual([{ id: 'decoy-cred', transports: ['internal'] }]);
      expect(mockPersistChallenge).toHaveBeenCalledWith(expect.objectContaining({ uid: null }));
      expect(mockCredentialsRef.once).not.toHaveBeenCalled();
    });

    it('returns 500 on unexpected error', async () => {
      mockGetRpConfig.mockImplementation(() => { throw new Error('boom'); });
      const res = makeRes();
      await capturedHandler(makeReq('POST', {}), res);
      expect(res.status).toHaveBeenCalledWith(500);
    });
  });
});
