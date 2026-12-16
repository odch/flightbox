import {appApiRequest, AppApiError} from './appApi';

const URL = 'https://europe-west1-test-project.cloudfunctions.net/api/messages';

const response = (status: number, body?: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  json: body === undefined
    ? () => Promise.reject(new SyntaxError('Unexpected end of JSON input'))
    : () => Promise.resolve(body),
});

describe('util', () => {
  describe('appApi', () => {
    beforeEach(() => {
      (global as any).__FIREBASE_PROJECT_ID__ = 'test-project';
      (global as any).fetch = jest.fn();
    });

    it('gets with the token and answers the body', async () => {
      (global.fetch as jest.Mock).mockResolvedValue(response(200, {messages: []}));

      expect(await appApiRequest('GET', 'messages', 'id-token')).toEqual({messages: []});
      expect(global.fetch).toHaveBeenCalledWith(URL, {headers: {Authorization: 'Bearer id-token'}});
    });

    it('sends a body as JSON', async () => {
      (global.fetch as jest.Mock).mockResolvedValue(response(201, {key: 'k1'}));

      expect(await appApiRequest('POST', 'messages', 'id-token', {name: 'Max'})).toEqual({key: 'k1'});
      expect(global.fetch).toHaveBeenCalledWith(URL, {
        method: 'POST',
        headers: {Authorization: 'Bearer id-token', 'Content-Type': 'application/json'},
        body: JSON.stringify({name: 'Max'}),
      });
    });

    it('answers {} for no content and for an answer that is no object', async () => {
      (global.fetch as jest.Mock).mockResolvedValueOnce(response(204));
      expect(await appApiRequest('DELETE', 'messages/k1', 'id-token')).toEqual({});
      expect(global.fetch).toHaveBeenCalledWith(`${URL}/k1`, {
        method: 'DELETE',
        headers: {Authorization: 'Bearer id-token'},
      });

      for (const body of [null, [1], 'text']) {
        (global.fetch as jest.Mock).mockResolvedValueOnce(response(200, body));
        expect(await appApiRequest('GET', 'messages', 'id-token')).toEqual({});
      }
    });

    it('rejects a refusal with its status and reason', async () => {
      (global.fetch as jest.Mock).mockResolvedValue(response(403, {
        error: {code: 'permission-denied', message: 'Admins only', details: {reason: 'admin-required'}},
      }));

      const error = await appApiRequest('GET', 'messages', 'id-token').catch(e => e);

      expect(error).toBeInstanceOf(AppApiError);
      expect(error.message).toBe('Failed to GET messages: 403');
      expect(error.status).toBe(403);
      expect(error.reason).toBe('admin-required');
    });

    it('rejects a failure without an envelope with no reason', async () => {
      for (const body of [undefined, {error: 'x'}, {error: {details: {reason: 5}}}]) {
        (global.fetch as jest.Mock).mockResolvedValueOnce(response(500, body));
        const error = await appApiRequest('GET', 'messages', 'id-token').catch(e => e);
        expect(error).toBeInstanceOf(AppApiError);
        expect(error.status).toBe(500);
        expect(error.reason).toBeNull();
      }
    });
  });
});
