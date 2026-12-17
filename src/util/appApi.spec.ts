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

    it('sends a PATCH with its body as JSON', async () => {
      (global.fetch as jest.Mock).mockResolvedValue(response(200, {profile: {firstname: 'Max'}}));

      expect(await appApiRequest('PATCH', 'users/me/profile', 'id-token', {firstname: 'Max'}))
        .toEqual({profile: {firstname: 'Max'}});
      expect(global.fetch).toHaveBeenCalledWith(
        'https://europe-west1-test-project.cloudfunctions.net/api/users/me/profile',
        {
          method: 'PATCH',
          headers: {Authorization: 'Bearer id-token', 'Content-Type': 'application/json'},
          body: JSON.stringify({firstname: 'Max'}),
        }
      );
    });

    describe('with a timeout', () => {
      const SESSION_URL = 'https://europe-west1-test-project.cloudfunctions.net/api/users/me/session';
      const abortError = () => new DOMException('This operation was aborted', 'AbortError');

      // Lets the promise chains of the request run
      const flush = async () => {
        for (let i = 0; i < 20; i++) {
          await Promise.resolve();
        }
      };

      // A fetch that never answers; like the browser's, it rejects with an
      // AbortError once its signal aborts
      const hangingFetch = () => jest.fn((url: string, init: RequestInit) => new Promise((resolve, reject) => {
        if (init.signal) {
          init.signal.addEventListener('abort', () => reject(abortError()));
        }
      }));

      const settle = (promise: Promise<unknown>) => {
        const state: {done: boolean; value?: unknown; error?: any} = {done: false};
        promise.then(
          value => Object.assign(state, {done: true, value}),
          error => Object.assign(state, {done: true, error})
        );
        return state;
      };

      beforeEach(() => {
        jest.useFakeTimers();
      });

      afterEach(() => {
        jest.useRealTimers();
      });

      it('sets no signal and no timer without timeoutMs', async () => {
        (global.fetch as jest.Mock).mockResolvedValue(response(200, {session: {}}));

        const answer = appApiRequest('GET', 'users/me/session', 'id-token');
        expect(jest.getTimerCount()).toBe(0);
        await answer;

        const [, init] = (global.fetch as jest.Mock).mock.calls[0];
        expect(init).not.toHaveProperty('signal');
        expect(init).toEqual({headers: {Authorization: 'Bearer id-token'}});
      });

      it('rejects with the AbortError of the fetch once the time has passed, not before', async () => {
        (global as any).fetch = hangingFetch();

        const state = settle(appApiRequest('GET', 'users/me/session', 'id-token', undefined, {timeoutMs: 1000}));
        await flush();
        const [url, init] = (global.fetch as jest.Mock).mock.calls[0];
        expect(url).toBe(SESSION_URL);
        expect(init.signal).toBeDefined();
        expect(init.signal.aborted).toBe(false);

        jest.advanceTimersByTime(999);
        await flush();
        expect(state.done).toBe(false);

        jest.advanceTimersByTime(1);
        await flush();
        expect(state.done).toBe(true);
        expect(state.error).toBeDefined();
        expect(state.error.name).toBe('AbortError');
        expect(state.error).not.toBeInstanceOf(AppApiError);
        expect(init.signal.aborted).toBe(true);
      });

      it('keeps the timeout while the answer is read', async () => {
        (global as any).fetch = jest.fn((url: string, init: RequestInit) => Promise.resolve({
          ok: true,
          status: 200,
          json: () => new Promise((resolve, reject) => {
            init.signal!.addEventListener('abort', () => reject(abortError()));
          }),
        }));

        const state = settle(appApiRequest('GET', 'users/me/session', 'id-token', undefined, {timeoutMs: 1000}));
        await flush();
        expect(state.done).toBe(false);

        jest.advanceTimersByTime(1000);
        await flush();
        expect(state.done).toBe(true);
        expect(state.error.name).toBe('AbortError');
      });

      it('answers in time and clears the timer', async () => {
        (global.fetch as jest.Mock).mockResolvedValue(response(200, {session: {admin: false}}));

        expect(await appApiRequest('GET', 'users/me/session', 'id-token', undefined, {timeoutMs: 1000}))
          .toEqual({session: {admin: false}});

        const [, init] = (global.fetch as jest.Mock).mock.calls[0];
        expect(init.signal).toBeDefined();
        expect(init.headers).toEqual({Authorization: 'Bearer id-token'});
        expect(jest.getTimerCount()).toBe(0);
        jest.advanceTimersByTime(5000);
        expect(init.signal.aborted).toBe(false);
      });

      it('clears the timer also for an error status', async () => {
        (global.fetch as jest.Mock).mockResolvedValue(response(500, {
          error: {code: 'internal', message: 'Internal error'},
        }));

        const error = await appApiRequest('GET', 'users/me/session', 'id-token', undefined, {timeoutMs: 1000})
          .catch(e => e);

        expect(error).toBeInstanceOf(AppApiError);
        expect(error.status).toBe(500);
        const [, init] = (global.fetch as jest.Mock).mock.calls[0];
        expect(init.signal).toBeDefined();
        expect(jest.getTimerCount()).toBe(0);
        jest.advanceTimersByTime(5000);
        expect(init.signal.aborted).toBe(false);
      });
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
