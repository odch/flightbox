describe('functions', () => {
  describe('auth/modes/kiosk_token', () => {
    let mockAdmin;
    let mockRequestHelper;
    let handler;

    beforeEach(() => {
      jest.resetModules();

      const mockOnce = jest.fn();

      mockAdmin = {
        getDatabase: jest.fn().mockReturnValue({
          ref: jest.fn().mockReturnValue({
            once: mockOnce
          })
        })
      };

      mockRequestHelper = {
        requireBodyProperty: jest.fn()
      };

      jest.mock('firebase-admin/database', () => mockAdmin);
      jest.mock('../../util/requestHelper', () => mockRequestHelper);

      handler = require('./index');
    });

    it('resolves with "kiosk" when token matches', async () => {
      mockRequestHelper.requireBodyProperty.mockReturnValue('kiosk-secret');
      mockAdmin.getDatabase().ref().once.mockResolvedValue({ val: () => 'kiosk-secret' });

      const req = { body: { token: 'kiosk-secret' } };
      const result = await handler(req);
      expect(result).toBe('kiosk');
    });

    it('resolves with null when token does not match', async () => {
      mockRequestHelper.requireBodyProperty.mockReturnValue('bad-token');
      mockAdmin.getDatabase().ref().once.mockResolvedValue({ val: () => 'kiosk-secret' });

      const req = { body: { token: 'bad-token' } };
      const result = await handler(req);
      expect(result).toBeNull();
    });

    it('resolves with null when token is falsy', async () => {
      mockRequestHelper.requireBodyProperty.mockReturnValue('');
      mockAdmin.getDatabase().ref().once.mockResolvedValue({ val: () => 'kiosk-secret' });

      const req = { body: {} };
      const result = await handler(req);
      expect(result).toBeNull();
    });

    it('throws the ClientError of a missing token synchronously, so the dispatcher answers 400', () => {
      const { ClientError } = jest.requireActual('../../util/errors');
      mockRequestHelper.requireBodyProperty.mockImplementation(() => {
        throw new ClientError('Required property `token` missing in request body.');
      });

      expect(() => handler({ body: {} })).toThrow(ClientError);
      expect(mockAdmin.getDatabase().ref().once).not.toHaveBeenCalled();
    });

    it('rejects when the token cannot be read, instead of never settling', async () => {
      mockRequestHelper.requireBodyProperty.mockReturnValue('token');
      mockAdmin.getDatabase().ref().once.mockRejectedValue(new Error('database offline'));

      await expect(handler({ body: { token: 'token' } })).rejects.toThrow('database offline');
    });

    it('reads from /settings/kioskAccessToken path', async () => {
      mockRequestHelper.requireBodyProperty.mockReturnValue('token');
      mockAdmin.getDatabase().ref().once.mockResolvedValue({ val: () => 'token' });

      await handler({ body: {} });
      expect(mockAdmin.getDatabase().ref).toHaveBeenCalledWith('/settings/kioskAccessToken');
    });
  });
});
