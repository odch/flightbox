import {
  changeSettingList,
  entryPath,
  loadSettingList,
  loadSettingValue,
  saveSettingValue,
  SettingsApiError,
} from './settingsApi';

const BASE = 'https://europe-west1-test-project.cloudfunctions.net/api/settings';

// The parts of a fetch Response the remote reads (jsdom has no Response)
const response = (status: number, body: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  json: () => (body instanceof Error ? Promise.reject(body) : Promise.resolve(body)),
});

describe('modules', () => {
  describe('settings', () => {
    describe('settingsApi', () => {
      let fetchMock: jest.Mock;

      beforeEach(() => {
        (global as any).__FIREBASE_PROJECT_ID__ = 'test-project';
        fetchMock = jest.fn();
        (global as any).fetch = fetchMock;
      });

      describe('loadSettingValue', () => {
        it('loads a value with the ID token of the session', async () => {
          fetchMock.mockResolvedValue(response(200, {value: 1767225600000}));

          await expect(loadSettingValue('lock-date', 'id-token')).resolves.toBe(1767225600000);
          expect(fetchMock).toHaveBeenCalledWith(`${BASE}/lock-date`, {headers: {Authorization: 'Bearer id-token'}});
        });

        it('loads a public value without a token', async () => {
          fetchMock.mockResolvedValue(response(200, {value: 'https://example.ch'}));

          await expect(loadSettingValue('privacy-policy-url', null)).resolves.toBe('https://example.ch');
          expect(fetchMock).toHaveBeenCalledWith(`${BASE}/privacy-policy-url`, {headers: {}});
        });

        it('is null without a value', async () => {
          for (const body of [{value: null}, {}, null]) {
            fetchMock.mockResolvedValue(response(200, body));
            await expect(loadSettingValue('lock-date', 'id-token')).resolves.toBeNull();
          }
        });

        it('fails with the status and reason of a refusal', async () => {
          fetchMock.mockResolvedValue(response(403, {error: {code: 'permission-denied', details: {reason: 'admin-required'}}}));

          const failure: any = await loadSettingValue('guest-access-token', 'id-token').catch(e => e);
          expect(failure).toBeInstanceOf(SettingsApiError);
          expect(failure.status).toBe(403);
          expect(failure.reason).toBe('admin-required');
        });

        it('fails without a reason when the answer has no envelope', async () => {
          fetchMock.mockResolvedValue(response(502, new Error('not JSON')));

          const failure: any = await loadSettingValue('lock-date', 'id-token').catch(e => e);
          expect(failure.status).toBe(502);
          expect(failure.reason).toBeNull();
        });

        it('fails without a reason when the envelope has none', async () => {
          fetchMock.mockResolvedValue(response(500, {error: {code: 'internal', message: 'Internal error'}}));

          const failure: any = await loadSettingValue('lock-date', 'id-token').catch(e => e);
          expect(failure.status).toBe(500);
          expect(failure.reason).toBeNull();
        });
      });

      describe('saveSettingValue', () => {
        it('puts the value and answers the stored one', async () => {
          fetchMock.mockResolvedValue(response(200, {value: 365}));

          await expect(saveSettingValue('movement-retention-days', 365, 'id-token')).resolves.toBe(365);
          expect(fetchMock).toHaveBeenCalledWith(`${BASE}/movement-retention-days`, {
            method: 'PUT',
            headers: {Authorization: 'Bearer id-token', 'Content-Type': 'application/json'},
            body: JSON.stringify({value: 365}),
          });
        });

        it('puts null to remove a value', async () => {
          fetchMock.mockResolvedValue(response(200, {value: null}));

          await expect(saveSettingValue('lock-date', null, 'id-token')).resolves.toBeNull();
          expect(fetchMock.mock.calls[0][1].body).toBe('{"value":null}');
        });

        it('answers null when the answer has no value', async () => {
          fetchMock.mockResolvedValue(response(200, {}));

          await expect(saveSettingValue('lock-date', null, 'id-token')).resolves.toBeNull();
        });
      });

      describe('lists', () => {
        it('encodes each segment of an entry path', () => {
          expect(entryPath('invoice-recipients', 'Gruppe / Kasse', 'emails', 'a+b@x.ch'))
            .toBe('invoice-recipients/Gruppe%20%2F%20Kasse/emails/a%2Bb%40x.ch');
        });

        it('loads a list', async () => {
          fetchMock.mockResolvedValue(response(200, {emails: ['a@x.ch']}));

          await expect(loadSettingList('customs-self-declaration-emails', 'emails', 'id-token')).resolves.toEqual(['a@x.ch']);
          expect(fetchMock).toHaveBeenCalledWith(`${BASE}/customs-self-declaration-emails`, {
            headers: {Authorization: 'Bearer id-token'},
          });
        });

        it('changes an entry and answers the list', async () => {
          fetchMock.mockResolvedValue(response(200, {recipients: [{name: 'A', emails: []}]}));

          await expect(changeSettingList('PUT', 'invoice-recipients/A', 'recipients', 'id-token'))
            .resolves.toEqual([{name: 'A', emails: []}]);
          expect(fetchMock).toHaveBeenCalledWith(`${BASE}/invoice-recipients/A`, {
            method: 'PUT',
            headers: {Authorization: 'Bearer id-token'},
          });
        });

        it('answers an empty list for an answer without one', async () => {
          fetchMock.mockResolvedValue(response(200, {}));

          await expect(changeSettingList('DELETE', 'invoice-recipients/A', 'recipients', 'id-token')).resolves.toEqual([]);
        });

        it('loads an empty list for an answer without one', async () => {
          fetchMock.mockResolvedValue(response(200, {emails: 'not a list'}));

          await expect(loadSettingList('customs-self-declaration-emails', 'emails', 'id-token')).resolves.toEqual([]);
        });
      });
    });
  });
});
