import {all, call, put, select, takeLatest} from 'redux-saga/effects';
import * as actions from './actions';
import * as sagas from './sagas';
import {getIdToken} from '../../util/firebase';
import {loadAerodromes} from '../../util/referenceDataApi';
import {error} from '../../util/log';

jest.mock('../../util/firebase');
jest.mock('../../util/log', () => ({error: jest.fn()}));

describe('modules', () => {
  describe('aerodromes', () => {
    describe('sagas', () => {
      beforeEach(() => {
        jest.clearAllMocks();
      });

      it('should load on the latest request', () => {
        expect(sagas.default().next().value).toEqual(all([
          takeLatest(actions.LOAD_AERODROMES, sagas.loadAerodromes),
        ]));
      });

      it('should key an aerodrome by its code', () => {
        expect(sagas.toItem({icao: 'LSZT', name: 'LOMMIS', country: 'CH', timezone: 'Europe/Zurich'}))
          .toEqual({key: 'LSZT', name: 'LOMMIS', country: 'CH', timezone: 'Europe/Zurich'});
      });

      describe('loadAerodromes', () => {
        it('should skip loading if already loading', () => {
          const generator: any = sagas.loadAerodromes();

          expect(generator.next().value).toEqual(select(sagas.aerodromesSelector));
          expect(generator.next({loading: true}).done).toEqual(true);
        });

        it('should load the aerodromes through the API if not loading', () => {
          const generator: any = sagas.loadAerodromes();

          expect(generator.next().value).toEqual(select(sagas.aerodromesSelector));
          expect(generator.next({loading: false}).value).toEqual(put(actions.setAerodromesLoading()));
          expect(generator.next().value).toEqual(call(getIdToken));
          expect(generator.next('id-token').value).toEqual(call(loadAerodromes, 'id-token'));
          expect(generator.next([{icao: 'LSZT', name: 'LOMMIS'}]).value)
            .toEqual(put(actions.aerodromesLoaded([{key: 'LSZT', name: 'LOMMIS'}])));
          expect(generator.next().done).toEqual(true);
        });

        it('should log a failure and stop loading', () => {
          const generator: any = sagas.loadAerodromes();
          generator.next();
          generator.next({loading: false});
          generator.next();

          expect(generator.throw(new Error('offline')).value).toEqual(put(actions.loadAerodromesFailed()));
          expect(error).toHaveBeenCalledWith('Failed to load the aerodromes', expect.any(Error));
          expect(generator.next().done).toEqual(true);
        });
      });
    });
  });
});
