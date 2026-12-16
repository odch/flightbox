import {all, call, put, select, takeEvery, takeLatest} from 'redux-saga/effects';
import * as actions from './actions';
import * as sagas from './sagas';
import {getIdToken, isSignedIn} from '../../../util/firebase';
import {loadSettingValue} from '../settingsApi';
import {saveSetting} from '../saveSetting';
import {error} from '../../../util/log';

jest.mock('../../../util/firebase');
jest.mock('../../../util/log', () => ({error: jest.fn()}));

const LOCK_DATE: any = 1767225600000;

describe('modules', () => {
  describe('settings', () => {
    describe('lockDate', () => {
      describe('sagas', () => {
        beforeEach(() => {
          jest.clearAllMocks();
        });

        it('should select the loaded lock date', () => {
          expect(sagas.lockDateSelector({settings: {lockDate: {date: 1765843200000}}})).toBe(1765843200000);
        });

        it('should load on each request and save changes', () => {
          expect(sagas.default().next().value).toEqual(all([
            takeLatest(actions.LOAD_LOCK_DATE, sagas.loadLockDate),
            takeEvery(actions.SET_LOCK_DATE, sagas.setLockDate),
          ]));
        });

        describe('loadLockDate', () => {
          it('should load the lock date through the API', () => {
            const generator: any = sagas.loadLockDate();

            expect(generator.next().value).toEqual(call(isSignedIn));
            expect(generator.next(true).value).toEqual(put(actions.lockDateLoading()));
            expect(generator.next().value).toEqual(call(getIdToken));
            expect(generator.next('id-token').value).toEqual(call(loadSettingValue, 'lock-date', 'id-token'));
            expect(generator.next(LOCK_DATE).value).toEqual(put(actions.lockDateLoaded(LOCK_DATE)));
            expect(generator.next().done).toEqual(true);
          });

          it('should do nothing while nobody is signed in', () => {
            const generator: any = sagas.loadLockDate();

            expect(generator.next().value).toEqual(call(isSignedIn));
            expect(generator.next(false).done).toEqual(true);
          });

          it('should keep the value loaded before when loading fails', () => {
            const generator: any = sagas.loadLockDate();
            generator.next();
            generator.next(true);
            generator.next();
            generator.next('id-token');

            expect(generator.throw(new Error('offline')).value).toEqual(select(sagas.lockDateSelector));
            expect(error).toHaveBeenCalledWith('Failed to load the lock date', expect.any(Error));
            expect(generator.next(LOCK_DATE).value).toEqual(put(actions.lockDateLoaded(LOCK_DATE)));
            expect(generator.next().done).toEqual(true);
          });
        });

        describe('setLockDate', () => {
          it.each([[LOCK_DATE], [null]])('should save %p through the API', lockDate => {
            const generator: any = sagas.setLockDate(actions.setLockDate(lockDate));

            expect(generator.next().value).toEqual(call(saveSetting, 'lock-date', lockDate, {
              saving: actions.setLockDateSaving,
              loaded: actions.lockDateLoaded,
              saved: actions.setLockDateSuccess,
            }));
            expect(generator.next().done).toEqual(true);
          });
        });
      });
    });
  });
});
