jest.mock('../../util/appApi', () => ({appApiRequest: jest.fn()}));

import {appApiRequest} from '../../util/appApi';
import {loadAll, save} from './remote';

describe('modules', () => {
  describe('messages/remote', () => {
    beforeEach(() => {
      jest.clearAllMocks();
    });

    describe('loadAll', () => {
      it('loads the messages through the API', async () => {
        (appApiRequest as jest.Mock).mockResolvedValue({
          messages: [{key: 'msg2', name: 'Erika'}, {key: 'msg1', name: 'Max'}],
        });

        expect(await loadAll('id-token')).toEqual([{key: 'msg2', name: 'Erika'}, {key: 'msg1', name: 'Max'}]);
        expect(appApiRequest).toHaveBeenCalledWith('GET', 'messages', 'id-token');
      });

      it('leaves out entries without a key', async () => {
        (appApiRequest as jest.Mock).mockResolvedValue({messages: [null, {name: 'Max'}, {key: 'msg1'}]});
        expect(await loadAll('id-token')).toEqual([{key: 'msg1'}]);
      });

      it('answers no messages if the answer has none', async () => {
        (appApiRequest as jest.Mock).mockResolvedValue({});
        expect(await loadAll('id-token')).toEqual([]);
      });

      it('rejects when the request fails', async () => {
        (appApiRequest as jest.Mock).mockRejectedValue(new Error('403'));
        await expect(loadAll('id-token')).rejects.toThrow('403');
      });
    });

    describe('save', () => {
      it('posts the fields of the form', async () => {
        (appApiRequest as jest.Mock).mockResolvedValue({key: 'new-key'});

        await expect(save({
          name: 'Hans',
          email: 'hans@example.com',
          phone: '079',
          message: 'Hello',
          other: 'ignored',
        } as any, 'id-token')).resolves.toBeUndefined();

        expect(appApiRequest).toHaveBeenCalledWith('POST', 'messages', 'id-token', {
          name: 'Hans',
          email: 'hans@example.com',
          phone: '079',
          message: 'Hello',
        });
      });

      it('rejects when the request fails', async () => {
        (appApiRequest as jest.Mock).mockRejectedValue(new Error('400'));
        await expect(save({name: 'Hans'}, 'id-token')).rejects.toThrow('400');
      });
    });
  });
});
