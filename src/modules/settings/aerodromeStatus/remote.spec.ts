jest.mock('../../../util/appApi', () => ({appApiRequest: jest.fn()}));

import {appApiRequest} from '../../../util/appApi';
import {loadHistory, save, fetchCurrentStatus} from './remote';

describe('modules', () => {
  describe('settings/aerodromeStatus/remote', () => {
    beforeEach(() => {
      jest.clearAllMocks();
    });

    describe('loadHistory', () => {
      it('loads the last changes through the API', async () => {
        const history = [
          {key: 'status2', status: 'closed', details: 'Schnee', timestamp: 2},
          {key: 'status1', status: 'open', details: '', timestamp: 1},
        ];
        (appApiRequest as jest.Mock).mockResolvedValue({history});

        expect(await loadHistory('id-token')).toEqual(history);
        expect(appApiRequest).toHaveBeenCalledWith('GET', 'aerodrome/status/history', 'id-token');
      });

      it('leaves out entries without a key or time', async () => {
        (appApiRequest as jest.Mock).mockResolvedValue({
          history: [null, {status: 'open', timestamp: 1}, {key: 'a', status: 'open'}, {key: 'b', status: 'open', timestamp: 3}],
        });
        expect(await loadHistory('id-token')).toEqual([{key: 'b', status: 'open', timestamp: 3}]);
      });

      it('answers no changes if the answer has none', async () => {
        (appApiRequest as jest.Mock).mockResolvedValue({});
        expect(await loadHistory('id-token')).toEqual([]);
      });
    });

    describe('save', () => {
      it('posts the status and its text', async () => {
        (appApiRequest as jest.Mock).mockResolvedValue({entry: {key: 'new-key'}});

        await expect(save({status: 'open', details: 'Alles offen', by: 'x'} as any, 'id-token')).resolves.toBeUndefined();
        expect(appApiRequest).toHaveBeenCalledWith('POST', 'aerodrome/status/history', 'id-token', {
          status: 'open',
          details: 'Alles offen',
        });
      });

      it('rejects when the request fails', async () => {
        (appApiRequest as jest.Mock).mockRejectedValue(new Error('403'));
        await expect(save({status: 'open', details: ''}, 'id-token')).rejects.toThrow('403');
      });
    });

    describe('fetchCurrentStatus', () => {
      beforeEach(() => {
        (global as any).__FIREBASE_PROJECT_ID__ = 'test-project';
        (global as any).fetch = jest.fn();
      });

      it('fetches the public status endpoint and resolves the parsed JSON', async () => {
        const body = {status: 'open', message: 'hi', last_update_date: '2020-03-17T11:15:00.000Z'};
        (global.fetch as jest.Mock).mockResolvedValue({json: () => Promise.resolve(body)});

        const result = await fetchCurrentStatus();

        expect(result).toEqual(body);
        expect(global.fetch).toHaveBeenCalledWith(
          'https://europe-west1-test-project.cloudfunctions.net/api/aerodrome/status'
        );
      });
    });
  });
});
