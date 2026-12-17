import {put, select} from 'redux-saga/effects';
import * as actions from './actions';
import * as sagas from './sagas';
import {saveMovementSuccess} from '../../movements/actions';
import {history} from '../../../history';
import {reset as arrivalPaymentReset} from '../arrivalPayment';
import {finishPathSelector} from '../../movementDetections/selectors';
import {clearReturnTo} from '../../movementDetections/actions';

jest.mock('../../../history', () => ({
  history: {
    push: jest.fn(),
  },
}));

describe('modules', () => {
  describe('ui', () => {
    describe('wizard', () => {
      describe('sagas', () => {
        describe('setCommitted', () => {
          it('should set committed', () => {
            const key = 'testkey';
            const values = {
              immatriculation: 'HBKOF',
            };
            const saveMovementSuccessAction = saveMovementSuccess(key, values);

            const generator = sagas.setCommitted(saveMovementSuccessAction);

            expect(generator.next().value).toEqual(put(actions.setCommitted(key, values)));
            expect(generator.next().done).toEqual(true);
          });
        });

        describe('finish', () => {
          beforeEach(() => {
            (history.push as jest.Mock).mockClear();
          });

          it('should redirect and reset wizard', () => {
            const generator = sagas.finish();

            expect(generator.next().value).toEqual(select(finishPathSelector));
            expect(generator.next(null).value).toEqual(put(actions.reset()));
            expect(generator.next().done).toEqual(true);

            expect(history.push).toHaveBeenCalledWith('/');
          });

          it('returns to the operator check and clears the return target', () => {
            const generator = sagas.finish();

            expect(generator.next().value).toEqual(select(finishPathSelector));
            expect(generator.next('/admin?tab=operator-check').value).toEqual(put(clearReturnTo()));
            expect(history.push).toHaveBeenCalledWith('/admin?tab=operator-check');
            expect(generator.next().value).toEqual(put(actions.reset()));
            expect(generator.next().done).toEqual(true);
          });

          const stateWith = (itemKey: string | undefined, returnTo: any) => ({
            ui: {wizard: {itemKey}},
            movementDetections: {returnTo},
          });
          const returnTo = {path: '/admin?tab=operator-check', movementType: 'arrival', key: 'arr-1'};

          it('pushes the selector path for the wizard of the movement started there', () => {
            const generator = sagas.finish();
            const path = finishPathSelector(stateWith('arr-1', returnTo));
            generator.next();
            generator.next(path);

            expect(history.push).toHaveBeenCalledWith('/admin?tab=operator-check');
          });

          it('pushes / for another wizard (different itemKey)', () => {
            const generator = sagas.finish();
            const path = finishPathSelector(stateWith('dep-9', returnTo));
            generator.next();
            expect(generator.next(path).value).toEqual(put(actions.reset()));

            expect(history.push).toHaveBeenCalledWith('/');
          });
        });

        describe('init', () => {
          it('should reset wizard and arrival payment', () => {
            const generator = sagas.init();

            expect(generator.next().value).toEqual(put(actions.reset()));
            expect(generator.next().value).toEqual(put(arrivalPaymentReset()));
            expect(generator.next().done).toEqual(true);
          });
        });

        describe('setInitialized', () => {
          it('should set initialized values', () => {
            const values = { immatriculation: 'HBABC' };
            const action = { payload: { values } };

            const generator = sagas.setInitialized(action);

            expect(generator.next().value).toEqual(put(actions.setInitialized(values)));
            expect(generator.next().done).toEqual(true);
          });
        });

        describe('setCommitError', () => {
          it('should set commit error', () => {
            const error = new Error('test error');
            const action = { payload: { error } };

            const generator = sagas.setCommitError(action);

            expect(generator.next().value).toEqual(put(actions.setCommitError(error)));
            expect(generator.next().done).toEqual(true);
          });
        });
      });
    });
  });
});
