import reducer from './reducer';
import * as actions from './actions';

const INITIAL = {
  text: null,
  loaded: false,
  loading: false,
  loadFailed: false,
  saving: false,
  saved: false,
  saveFailed: false,
};

describe('modules', () => {
  describe('settings', () => {
    describe('helpText', () => {
      describe('reducer', () => {
        it('starts without a text, not loaded', () => {
          expect(reducer(undefined, { type: '@@INIT' } as any)).toEqual(INITIAL);
        });

        it('keeps the text of an earlier load while loading again', () => {
          const state = { ...INITIAL, text: 'Hallo', loaded: true, loadFailed: true };

          expect(reducer(state, actions.loadHelpText())).toEqual({ ...state, loading: true, loadFailed: false });
        });

        it('stores a loaded text, without the results of an earlier save', () => {
          const state = { ...INITIAL, loading: true, saved: true, saveFailed: true };

          expect(reducer(state, actions.helpTextLoaded('Hallo'))).toEqual({
            ...INITIAL, text: 'Hallo', loaded: true,
          });
        });

        it('stores that there is no text', () => {
          const state = { ...INITIAL, text: 'Hallo', loaded: true };

          expect(reducer(state, actions.helpTextLoaded(null))).toEqual({ ...state, text: null });
        });

        it('notes a failed load', () => {
          const state = { ...INITIAL, loading: true };

          expect(reducer(state, actions.helpTextLoadFailed())).toEqual({ ...INITIAL, loadFailed: true });
        });

        it('notes a save in progress', () => {
          const state = { ...INITIAL, text: 'Hallo', loaded: true, saved: true, saveFailed: true };

          expect(reducer(state, actions.saveHelpText('Neu'))).toEqual({
            ...state, saving: true, saved: false, saveFailed: false,
          });
        });

        it('stores the saved text', () => {
          const state = { ...INITIAL, text: 'Hallo', loaded: true, saving: true };

          expect(reducer(state, actions.saveHelpTextSuccess('Neu'))).toEqual({
            ...state, text: 'Neu', saving: false, saved: true,
          });
        });

        it('notes a failed save and keeps the stored text', () => {
          const state = { ...INITIAL, text: 'Hallo', loaded: true, saving: true };

          expect(reducer(state, actions.saveHelpTextFailure())).toEqual({
            ...state, saving: false, saveFailed: true,
          });
        });
      });
    });
  });
});
