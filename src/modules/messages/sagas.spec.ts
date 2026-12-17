import { call, put, select } from 'redux-saga/effects';
import * as actions from './actions';
import * as sagas from './sagas';
import * as remote from './remote';
import { getIdToken } from '../../util/firebase';
import { error } from '../../util/log';

jest.mock('../../history', () => ({ history: { push: jest.fn() } }));
jest.mock('../../util/firebase');
jest.mock('../../util/log', () => ({ error: jest.fn() }));

import { history } from '../../history';

describe('modules', () => {
  describe('messages', () => {
    describe('sagas', () => {
      describe('loadMessages', () => {
        it('should return if currently loading', () => {
          const generator: any = sagas.loadMessages();

          expect(generator.next().value).toEqual(select(sagas.messagesSelector));
          expect(generator.next({ loading: true }).done).toEqual(true);
        });

        it('should load messages through the API', () => {
          const generator: any = sagas.loadMessages();

          expect(generator.next().value).toEqual(select(sagas.messagesSelector));
          expect(generator.next({ loading: false }).value).toEqual(put(actions.setMessagesLoading()));
          expect(generator.next().value).toEqual(call(getIdToken));
          expect(generator.next('id-token').value).toEqual(call(remote.loadAll, 'id-token'));

          const messages = [{ key: 'msg1', name: 'Max' }];
          expect(generator.next(messages).value).toEqual(put(actions.messagesLoaded(messages)));

          expect(generator.next().done).toEqual(true);
        });

        it('should log a failure and stop loading', () => {
          const generator: any = sagas.loadMessages();
          generator.next();
          generator.next({ loading: false });
          generator.next();

          expect(generator.throw(new Error('403')).value).toEqual(put(actions.loadMessagesFailed()));
          expect(error).toHaveBeenCalledWith('Failed to load messages', expect.any(Error));
          expect(generator.next().done).toEqual(true);
        });
      });

      describe('saveMessage', () => {
        it('should save message successfully', () => {
          const values: any = { text: 'Hello World' };
          const action = actions.saveMessage(values);
          const generator: any = sagas.saveMessage(action);

          expect(generator.next().value).toEqual(call(getIdToken));
          expect(generator.next('id-token').value).toEqual(call(remote.save, values, 'id-token'));
          expect(generator.next().value).toEqual(put(actions.saveMessageSuccess()));
          expect(generator.next().done).toEqual(true);
        });

        it('should put failure action when save throws', () => {
          const values: any = { text: 'Hello World' };
          const action = actions.saveMessage(values);
          const generator: any = sagas.saveMessage(action);

          expect(generator.next().value).toEqual(call(getIdToken));
          expect(generator.next('id-token').value).toEqual(call(remote.save, values, 'id-token'));

          expect(generator.throw(new Error('save failed')).value).toEqual(put(actions.saveMessageFailure()));
          expect(error).toHaveBeenCalledWith('Failed to save message', expect.any(Error));
          expect(generator.next().done).toEqual(true);
        });
      });

      describe('confirmSaveMessageSuccess', () => {
        it('should redirect to root and reset message form', () => {
          (history.push as jest.Mock).mockClear();

          const generator = sagas.confirmSaveMessageSuccess();

          expect(generator.next().value).toEqual(put(actions.resetMessageForm()));
          expect(generator.next().done).toEqual(true);

          expect(history.push).toHaveBeenCalledWith('/');
        });
      });
    });
  });
});
