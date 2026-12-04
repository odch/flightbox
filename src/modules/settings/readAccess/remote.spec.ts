import { grantReadAccess, loadReadAccess, ReadAccessError, revokeReadAccess } from './remote';

const URL = 'https://europe-west1-test-project.cloudfunctions.net/api/settings/read-access';

// The parts of a fetch Response the remote reads (jsdom has no Response)
const response = (status: number, body: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  json: () => (body === undefined ? Promise.reject(new SyntaxError('no JSON')) : Promise.resolve(body)),
});

const refusal = (status: number, code: string, details?: object) =>
  response(status, { error: { code, message: 'x', ...(details ? { details } : {}) } });

describe('modules', () => {
  describe('settings', () => {
    describe('readAccess', () => {
      describe('remote', () => {
        let fetchMock: jest.Mock;

        beforeEach(() => {
          (global as any).__FIREBASE_PROJECT_ID__ = 'test-project';
          fetchMock = jest.fn();
          (global as any).fetch = fetchMock;
        });

        describe('loadReadAccess', () => {
          it('loads the list with the ID token of the session', async () => {
            fetchMock.mockResolvedValue(response(200, { emails: ['a@x.ch', 'b@x.ch'] }));

            await expect(loadReadAccess('id-token-1')).resolves.toEqual(['a@x.ch', 'b@x.ch']);

            expect(fetchMock).toHaveBeenCalledWith(URL, { headers: { Authorization: 'Bearer id-token-1' } });
          });

          it('takes only the addresses of the answer', async () => {
            for (const [body, emails] of [
              [{ emails: ['a@x.ch', 42, null] }, ['a@x.ch']],
              [{ emails: 'a@x.ch' }, []],
              [{}, []],
              [null, []],
            ] as const) {
              fetchMock.mockResolvedValue(response(200, body));
              await expect(loadReadAccess('id-token-1')).resolves.toEqual(emails);
            }
          });

          it('fails with the status of a refusal', async () => {
            fetchMock.mockResolvedValue(refusal(403, 'permission-denied', { reason: 'admin-required' }));

            await expect(loadReadAccess('id-token-1')).rejects.toThrow('Failed to GET the read access list: 403');
          });
        });

        describe('grantReadAccess', () => {
          it('puts the address, encoded in the path, and answers the list', async () => {
            fetchMock.mockResolvedValue(response(200, { emails: ['a/b@x.ch'] }));

            await expect(grantReadAccess('a/b@x.ch', 'id-token-1')).resolves.toEqual(['a/b@x.ch']);

            expect(fetchMock).toHaveBeenCalledWith(`${URL}/a%2Fb%40x.ch`, {
              method: 'PUT',
              headers: { Authorization: 'Bearer id-token-1' },
            });
          });

          it.each([
            ['a full list', refusal(409, 'failed-precondition', { reason: 'too-many-entries' }), 'too-many-entries'],
            ['an invalid address', refusal(400, 'invalid-argument', { reason: 'validation-failed' }), 'invalid'],
            ['any other refusal', refusal(500, 'internal'), 'failed'],
            ['an answer without envelope', response(502, undefined), 'failed'],
          ])('fails with the reason of %s', async (_, answer, reason) => {
            fetchMock.mockResolvedValue(answer);

            const error = await grantReadAccess('a@x.ch', 'id-token-1').catch(e => e);

            expect(error).toBeInstanceOf(ReadAccessError);
            expect(error.reason).toBe(reason);
          });
        });

        describe('revokeReadAccess', () => {
          it('deletes the address and answers the list', async () => {
            fetchMock.mockResolvedValue(response(200, { emails: [] }));

            await expect(revokeReadAccess('a@x.ch', 'id-token-1')).resolves.toEqual([]);

            expect(fetchMock).toHaveBeenCalledWith(`${URL}/a%40x.ch`, {
              method: 'DELETE',
              headers: { Authorization: 'Bearer id-token-1' },
            });
          });
        });
      });
    });
  });
});
