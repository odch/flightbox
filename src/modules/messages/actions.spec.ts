import * as actions from './actions';

describe('modules', () => {
  describe('messages', () => {
    describe('actions', () => {
      it('loadMessages should create LOAD_MESSAGES action', () => {
        expect(actions.loadMessages()).toEqual({
          type: actions.LOAD_MESSAGES,
        });
      });

      it('setMessagesLoading should create SET_MESSAGES_LOADING action', () => {
        expect(actions.setMessagesLoading()).toEqual({
          type: actions.SET_MESSAGES_LOADING,
        });
      });

      it('messagesLoaded should create MESSAGES_LOADED action', () => {
        const messages = [{key: 'msg1', name: 'Max'}];
        expect(actions.messagesLoaded(messages)).toEqual({
          type: actions.MESSAGES_LOADED,
          payload: {
            messages,
          },
        });
      });

      it('loadMessagesFailed should create LOAD_MESSAGES_FAILED action', () => {
        expect(actions.loadMessagesFailed()).toEqual({
          type: actions.LOAD_MESSAGES_FAILED,
        });
      });

      it('selectMessage should create SELECT_MESSAGE action', () => {
        expect(actions.selectMessage('msgkey')).toEqual({
          type: actions.SELECT_MESSAGE,
          payload: {
            key: 'msgkey',
          },
        });
      });
    });
  });
});
