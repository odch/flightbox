import {appApiRequest, AppApiError} from '../../util/appApi';
import {loadPasskeys, loadSession, SESSION_TIMEOUT_MS} from './remote';

jest.mock('../../util/appApi', () => ({
  ...jest.requireActual('../../util/appApi'),
  appApiRequest: jest.fn(),
}));

const request = appApiRequest as jest.Mock;

describe('modules', () => {
  describe('auth', () => {
    describe('remote', () => {
      beforeEach(() => {
        jest.clearAllMocks();
      });

      describe('loadSession', () => {
        it('waits at most 15 seconds for the session', () => {
          expect(SESSION_TIMEOUT_MS).toBe(15000);
        });

        it('gets the session flags of the signed-in user with the timeout', async () => {
          request.mockResolvedValue({
            session: {admin: true, readAccess: true, links: false, hintsDismissable: false, movementDetectionVisible: true},
          });

          expect(await loadSession('id-token')).toEqual({
            admin: true,
            readAccess: true,
            links: false,
            hintsDismissable: false,
            movementDetectionVisible: true,
          });
          expect(request).toHaveBeenCalledTimes(1);
          expect(request).toHaveBeenCalledWith('GET', 'users/me/session', 'id-token', undefined, {timeoutMs: 15000});
        });

        it('takes only true as true, and only the five flags', async () => {
          request.mockResolvedValue({
            session: {admin: 'true', readAccess: 1, links: 'yes', hintsDismissable: null, uid: 'alice-uid'},
          });

          expect(await loadSession('id-token')).toEqual({
            admin: false,
            readAccess: false,
            links: false,
            hintsDismissable: false,
            movementDetectionVisible: false,
          });
        });

        // Only where the instance takes the pilot app's profile over
        // (functions/account): elsewhere the answer has no such flag
        it('says that the pilot app\'s profile is wanted when the server does', async () => {
          request.mockResolvedValue({
            session: {admin: false, readAccess: false, links: true, hintsDismissable: true,
              movementDetectionVisible: false, centralProfileWanted: true},
          });

          expect(await loadSession('id-token')).toEqual({
            admin: false,
            readAccess: false,
            links: true,
            hintsDismissable: true,
            movementDetectionVisible: false,
            centralProfileWanted: true,
          });
        });

        it.each([
          ['no', {centralProfileWanted: false}],
          ['nothing', {}],
          ['something else', {centralProfileWanted: 'true'}],
          ['a number', {centralProfileWanted: 1}],
        ])('has no such flag when the server says %s', async (_, flag) => {
          request.mockResolvedValue({session: {links: true, ...flag}});

          expect(await loadSession('id-token')).not.toHaveProperty('centralProfileWanted');
        });

        it.each([
          ['no session', {}],
          ['a session of null', {session: null}],
          ['a session that is a text', {session: 'admin'}],
          ['a session that is a boolean', {session: true}],
        ])('throws on %s', async (_, answer) => {
          request.mockResolvedValue(answer);

          await expect(loadSession('id-token')).rejects.toThrow('Malformed session answer');
        });

        it('passes the abort of the timeout on', async () => {
          const abort = new DOMException('This operation was aborted', 'AbortError');
          request.mockRejectedValue(abort);

          await expect(loadSession('id-token')).rejects.toBe(abort);
        });

        it('passes a refusal on', async () => {
          const refusal = new AppApiError('Failed to GET users/me/session: 401', 401, null);
          request.mockRejectedValue(refusal);

          await expect(loadSession('id-token')).rejects.toBe(refusal);
        });
      });

      describe('loadPasskeys', () => {
        it('gets the passkeys of the signed-in user', async () => {
          request.mockResolvedValue({
            passkeys: [
              {credentialId: 'cid-1', deviceName: 'Laptop', createdAt: 100, lastUsedAt: 200},
              {credentialId: 'cid-2', deviceName: 'Phone', createdAt: 300, lastUsedAt: null},
            ],
          });

          expect(await loadPasskeys('id-token')).toEqual([
            {credentialId: 'cid-1', deviceName: 'Laptop', createdAt: 100, lastUsedAt: 200},
            {credentialId: 'cid-2', deviceName: 'Phone', createdAt: 300, lastUsedAt: null},
          ]);
          expect(request).toHaveBeenCalledTimes(1);
          expect(request.mock.calls[0].slice(0, 3)).toEqual(['GET', 'users/me/passkeys', 'id-token']);
        });

        it('maps missing or odd values', async () => {
          request.mockResolvedValue({
            passkeys: [
              {credentialId: 'cid-1', deviceName: null, createdAt: null, lastUsedAt: null},
              {credentialId: 'cid-2', deviceName: 42, createdAt: '100', lastUsedAt: '200'},
              {credentialId: 'cid-3'},
            ],
          });

          expect(await loadPasskeys('id-token')).toEqual([
            {credentialId: 'cid-1', deviceName: '', createdAt: null, lastUsedAt: null},
            {credentialId: 'cid-2', deviceName: '', createdAt: null, lastUsedAt: null},
            {credentialId: 'cid-3', deviceName: '', createdAt: null, lastUsedAt: null},
          ]);
        });

        it('drops entries without a credential id', async () => {
          request.mockResolvedValue({
            passkeys: [
              {deviceName: 'Laptop', createdAt: 100},
              {credentialId: '', deviceName: 'Phone', createdAt: 100},
              {credentialId: 7, deviceName: 'Tablet', createdAt: 100},
              {credentialId: 'cid-1', deviceName: 'Watch', createdAt: 100, lastUsedAt: null},
            ],
          });

          expect(await loadPasskeys('id-token')).toEqual([
            {credentialId: 'cid-1', deviceName: 'Watch', createdAt: 100, lastUsedAt: null},
          ]);
        });

        it.each([
          ['no list', {}],
          ['a list of null', {passkeys: null}],
          ['an object', {passkeys: {'cid-1': {deviceName: 'Laptop'}}}],
        ])('throws on %s', async (_, answer) => {
          request.mockResolvedValue(answer);

          await expect(loadPasskeys('id-token')).rejects.toThrow();
        });

        it('passes a refusal on', async () => {
          const refusal = new AppApiError('Failed to GET users/me/passkeys: 403', 403, 'shared-session');
          request.mockRejectedValue(refusal);

          await expect(loadPasskeys('id-token')).rejects.toBe(refusal);
        });
      });
    });
  });
});
