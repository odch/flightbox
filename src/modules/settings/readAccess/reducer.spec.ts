import reducer from './reducer';
import * as actions from './actions';

const initial = () => reducer(undefined, { type: '@@INIT' } as any);

describe('modules', () => {
  describe('settings', () => {
    describe('readAccess', () => {
      describe('reducer', () => {
        it('starts without a list', () => {
          expect(initial()).toEqual({
            emails: [],
            loaded: false,
            loading: false,
            loadFailed: false,
            pending: 0,
            changeFailure: null,
          });
        });

        it('takes the loaded list', () => {
          const state = reducer(reducer(initial(), actions.loadReadAccess()), actions.readAccessLoaded(['a@x.ch']));

          expect(state).toEqual(expect.objectContaining({ emails: ['a@x.ch'], loaded: true, loading: false }));
        });

        it('keeps the list of an earlier load when a load fails', () => {
          const earlier = reducer(initial(), actions.readAccessLoaded(['a@x.ch']));
          const state = reducer(reducer(earlier, actions.loadReadAccess()), actions.readAccessLoadFailed());

          expect(state).toEqual(expect.objectContaining({ emails: ['a@x.ch'], loaded: true, loadFailed: true }));
        });

        it('counts the changes until their answers, and takes the list of each answer', () => {
          let state = reducer(initial(), actions.readAccessLoaded([]));
          state = reducer(state, actions.grantReadAccess('a@x.ch'));
          state = reducer(state, actions.revokeReadAccess('b@x.ch'));
          expect(state.pending).toBe(2);

          state = reducer(state, actions.readAccessChanged(['a@x.ch', 'b@x.ch']));
          expect(state).toEqual(expect.objectContaining({ emails: ['a@x.ch', 'b@x.ch'], pending: 1 }));

          state = reducer(state, actions.readAccessChanged(['a@x.ch']));
          expect(state).toEqual(expect.objectContaining({ emails: ['a@x.ch'], pending: 0 }));
        });

        it('keeps the reason of a failed change until the next change or load', () => {
          let state = reducer(initial(), actions.readAccessLoaded(['a@x.ch']));
          state = reducer(reducer(state, actions.grantReadAccess('b@x.ch')), actions.readAccessChangeFailed('too-many-entries'));
          expect(state).toEqual(expect.objectContaining({ emails: ['a@x.ch'], pending: 0, changeFailure: 'too-many-entries' }));

          expect(reducer(state, actions.revokeReadAccess('a@x.ch')).changeFailure).toBeNull();
          expect(reducer(state, actions.readAccessLoaded(['a@x.ch'])).changeFailure).toBeNull();
        });
      });
    });
  });
});
