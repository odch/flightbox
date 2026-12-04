import {all, call, put, takeLatest, takeLeading} from 'redux-saga/effects';
import * as actions from './actions';
import * as sagas from './sagas';
import * as remote from './remote';
import {getIdToken} from '../../../util/firebase';

jest.mock('../../../util/firebase');

describe('modules', () => {
  describe('settings', () => {
    describe('helpText', () => {
      describe('sagas', () => {
        let consoleError: jest.SpyInstance;

        beforeEach(() => {
          consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
        });

        afterEach(() => {
          consoleError.mockRestore();
        });

        describe('loadHelpText', () => {
          it('loads the text with the ID token of the session', () => {
            const generator = sagas.loadHelpText();

            expect(generator.next().value).toEqual(call(getIdToken));
            expect(generator.next('token-123').value).toEqual(call(remote.loadHelpText, 'token-123'));
            expect(generator.next('Hallo').value).toEqual(put(actions.helpTextLoaded('Hallo')));
            expect(generator.next().done).toEqual(true);
          });

          it('reports a failed load', () => {
            const generator = sagas.loadHelpText();
            generator.next(); // getIdToken

            expect(generator.throw(new Error('network error')).value).toEqual(put(actions.helpTextLoadFailed()));
            expect(generator.next().done).toEqual(true);
          });
        });

        describe('saveHelpText', () => {
          it('saves the text and stores it as the server did', () => {
            const generator = sagas.saveHelpText(actions.saveHelpText(' Hallo '));

            expect(generator.next().value).toEqual(call(getIdToken));
            expect(generator.next('token-123').value).toEqual(call(remote.saveHelpText, ' Hallo ', 'token-123'));
            expect(generator.next('Hallo').value).toEqual(put(actions.saveHelpTextSuccess('Hallo')));
            expect(generator.next().done).toEqual(true);
          });

          it('reports a failed save', () => {
            const generator = sagas.saveHelpText(actions.saveHelpText(null));
            generator.next(); // getIdToken

            expect(generator.throw(new Error('403')).value).toEqual(put(actions.saveHelpTextFailure()));
            expect(generator.next().done).toEqual(true);
          });
        });

        it('loads the latest and saves one at a time', () => {
          const generator = sagas.default();

          expect(generator.next().value).toEqual(all([
            takeLatest(actions.LOAD_HELP_TEXT, sagas.loadHelpText),
            takeLeading(actions.SAVE_HELP_TEXT, sagas.saveHelpText),
          ]));
        });
      });
    });
  });
});
