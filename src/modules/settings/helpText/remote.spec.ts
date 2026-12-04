import { loadHelpText, saveHelpText } from './remote';

const URL = 'https://europe-west1-test-project.cloudfunctions.net/api/settings/help-text';

// The parts of a fetch Response the remote reads (jsdom has no Response)
const response = (status: number, body: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  json: () => Promise.resolve(body),
});

describe('modules', () => {
  describe('settings', () => {
    describe('helpText', () => {
      describe('remote', () => {
        let fetchMock: jest.Mock;

        beforeEach(() => {
          (global as any).__FIREBASE_PROJECT_ID__ = 'test-project';
          fetchMock = jest.fn();
          (global as any).fetch = fetchMock;
        });

        describe('loadHelpText', () => {
          it('loads the text with the ID token of the session', async () => {
            fetchMock.mockResolvedValue(response(200, { text: 'Hallo\nWelt' }));

            await expect(loadHelpText('id-token-1')).resolves.toBe('Hallo\nWelt');

            expect(fetchMock).toHaveBeenCalledWith(URL, { headers: { Authorization: 'Bearer id-token-1' } });
          });

          it('is null without a text', async () => {
            for (const body of [{ text: null }, { text: '' }, {}, null, { text: 42 }]) {
              fetchMock.mockResolvedValue(response(200, body));
              await expect(loadHelpText('id-token-1')).resolves.toBeNull();
            }
          });

          it('fails with the status of a refusal', async () => {
            fetchMock.mockResolvedValue(response(401, { error: { code: 'unauthenticated' } }));

            await expect(loadHelpText('id-token-1')).rejects.toThrow('Failed to load the help text: 401');
          });
        });

        describe('saveHelpText', () => {
          it('sends the text as JSON and returns the text as stored', async () => {
            fetchMock.mockResolvedValue(response(200, { text: 'Hallo' }));

            await expect(saveHelpText(' Hallo ', 'id-token-1')).resolves.toBe('Hallo');

            const [url, init] = fetchMock.mock.calls[0];
            expect(url).toBe(URL);
            expect(init.method).toBe('PUT');
            expect(init.headers).toEqual({ 'Content-Type': 'application/json', Authorization: 'Bearer id-token-1' });
            expect(JSON.parse(init.body)).toEqual({ text: ' Hallo ' });
          });

          it('sends null to remove the text', async () => {
            fetchMock.mockResolvedValue(response(200, { text: null }));

            await expect(saveHelpText(null, 'id-token-1')).resolves.toBeNull();

            expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ text: null });
          });

          it('fails with the status of a refusal', async () => {
            fetchMock.mockResolvedValue(response(403, { error: { code: 'permission-denied' } }));

            await expect(saveHelpText('Hallo', 'id-token-1')).rejects.toThrow('Failed to save the help text: 403');
          });
        });
      });
    });
  });
});
