import messages from './reducer';
import * as actions from './actions';
import ImmutableItemsArray from '../../util/ImmutableItemsArray';

const INITIAL_STATE = {
  data: new ImmutableItemsArray(),
  loading: false,
  selected: null,
  form: {
    sent: false,
    commitFailed: false,
  },
};

describe('modules', () => {
  describe('messages', () => {
    describe('reducer', () => {
      it('should handle initial state', () => {
        expect(
          messages(undefined, {} as any)
        ).toEqual(INITIAL_STATE);
      });

      describe('SET_MESSAGES_LOADING', () => {
        it('should set loading flag', () => {
          expect(
            messages({
              data: new ImmutableItemsArray([{
                key: 'msg1',
                text: 'text 1',
              }]),
              loading: false,
              selected: null,
            } as any, actions.setMessagesLoading())
          ).toEqual({
            data: new ImmutableItemsArray([{
              key: 'msg1',
              text: 'text 1',
            }]),
            loading: true,
            selected: null,
          });
        });
      });

      describe('MESSAGES_LOADED', () => {
        it('should take the messages in their order (newest first)', () => {
          expect(
            messages({
              data: new ImmutableItemsArray(),
              loading: true,
              selected: null,
            } as any, actions.messagesLoaded([
              {key: 'msg2', message: 'text 2'},
              {key: 'msg1', message: 'text 1'},
            ]))
          ).toEqual({
            data: new ImmutableItemsArray([{
              key: 'msg2',
              message: 'text 2',
            }, {
              key: 'msg1',
              message: 'text 1',
            }]),
            loading: false,
            selected: null,
          });
        });

        it('should override existing data', () => {
          expect(
            messages({
              data: new ImmutableItemsArray([{
                key: 'anymsg',
                message: 'anything',
              }]),
              loading: true,
              selected: null,
            } as any, actions.messagesLoaded([{key: 'msg1', message: 'text 1'}]))
          ).toEqual({
            data: new ImmutableItemsArray([{
              key: 'msg1',
              message: 'text 1',
            }]),
            loading: false,
            selected: null,
          });
        });
      });

      describe('LOAD_MESSAGES_FAILED', () => {
        it('should stop loading and keep the data', () => {
          const data = new ImmutableItemsArray([{key: 'msg1', message: 'text 1'}]);
          expect(
            messages({data, loading: true, selected: null} as any, actions.loadMessagesFailed())
          ).toEqual({data, loading: false, selected: null});
        });
      });

      describe('SELECT_MESSAGE', () => {
        it('should set selected message', () => {
          expect(
            messages({
              data: new ImmutableItemsArray([{
                key: 'msg1',
                text: 'text 1',
              }]),
              loading: false,
              selected: null,
            } as any, actions.selectMessage('msg1'))
          ).toEqual({
            data: new ImmutableItemsArray([{
              key: 'msg1',
              text: 'text 1',
            }]),
            loading: false,
            selected: 'msg1',
          });
        });

        it('should unset selected message', () => {
          expect(
            messages({
              data: new ImmutableItemsArray([{
                key: 'msg1',
                text: 'text 1',
              }]),
              loading: false,
              selected: null,
            } as any, actions.selectMessage(null as any))
          ).toEqual({
            data: new ImmutableItemsArray([{
              key: 'msg1',
              text: 'text 1',
            }]),
            loading: false,
            selected: null,
          });
        });
      });

      describe('SAVE_MESSAGE_SUCCESS', () => {
        it('should set sent flag and clear commitFailed', () => {
          expect(
            messages({
              form: {
                sent: false,
                commitFailed: true,
              },
            } as any, actions.saveMessageSuccess())
          ).toEqual({
            form: {
              sent: true,
              commitFailed: false,
            },
          });
        });
      });

      describe('SAVE_MESSAGE_FAILURE', () => {
        it('should set commitFailed flag and clear sent', () => {
          expect(
            messages({
              form: {
                sent: false,
                commitFailed: false,
              },
            } as any, actions.saveMessageFailure())
          ).toEqual({
            form: {
              sent: false,
              commitFailed: true,
            },
          });
        });
      });

      describe('RESET_MESSAGE_FORM', () => {
        it('should reset form to initial state', () => {
          expect(
            messages({
              form: {
                sent: true,
                commitFailed: true,
              },
            } as any, actions.resetMessageForm())
          ).toEqual({
            form: {
              sent: false,
              commitFailed: false,
            },
          });
        });
      });
    });
  });
});
