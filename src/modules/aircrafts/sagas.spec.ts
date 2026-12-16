import {all, call, put, select, takeEvery} from 'redux-saga/effects';
import * as actions from './actions';
import * as sagas from './sagas';
import {getIdToken} from '../../util/firebase';
import {loadAircraftRegister} from '../../util/referenceDataApi';
import {error} from '../../util/log';

jest.mock('../../util/firebase');
jest.mock('../../util/log', () => ({error: jest.fn()}));

describe('modules', () => {
  describe('aircrafts', () => {
    describe('sagas', () => {
      beforeEach(() => {
        jest.clearAllMocks();
      });

      it('should load on each request', () => {
        expect(sagas.default().next().value).toEqual(all([
          takeEvery(actions.LOAD_AIRCRAFTS, sagas.loadAircrafts),
        ]));
      });

      it('should key an aircraft by its registration', () => {
        expect(sagas.toItem({registration: 'HBKOF', type: 'DR40', category: 'Flugzeug', mtow: 1000}))
          .toEqual({key: 'HBKOF', type: 'DR40', category: 'Flugzeug', mtow: 1000});
        expect(sagas.toItem({registration: 'HBXYZ'})).toEqual({key: 'HBXYZ'});
      });

      describe('loadAircrafts', () => {
        it('should skip loading if already loading', () => {
          const generator: any = sagas.loadAircrafts();

          expect(generator.next().value).toEqual(select(sagas.aircraftsSelector));
          expect(generator.next({loading: true}).done).toEqual(true);
        });

        it('should load the register through the API if not loading', () => {
          const generator: any = sagas.loadAircrafts();

          expect(generator.next().value).toEqual(select(sagas.aircraftsSelector));
          expect(generator.next({loading: false}).value).toEqual(put(actions.setAircraftsLoading()));
          expect(generator.next().value).toEqual(call(getIdToken));
          expect(generator.next('id-token').value).toEqual(call(loadAircraftRegister, 'id-token'));
          expect(generator.next([{registration: 'HBKOF', type: 'DR40'}]).value)
            .toEqual(put(actions.aircraftsLoaded([{key: 'HBKOF', type: 'DR40'}])));
          expect(generator.next().done).toEqual(true);
        });

        it('should log a failure and stop loading', () => {
          const generator: any = sagas.loadAircrafts();
          generator.next();
          generator.next({loading: false});
          generator.next();

          expect(generator.throw(new Error('offline')).value).toEqual(put(actions.loadAircraftsFailed()));
          expect(error).toHaveBeenCalledWith('Failed to load the aircraft register', expect.any(Error));
          expect(generator.next().done).toEqual(true);
        });
      });
    });
  });
});
