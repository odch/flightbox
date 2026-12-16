import reducer from './reducer';
import * as actions from './actions';
import ImmutableItemsArray from '../../util/ImmutableItemsArray';

const INITIAL_STATE = {
  data: new ImmutableItemsArray(),
  loading: false,
  selected: null,
};

const KOF = {key: 'HBKOF', type: 'DR40', category: 'Flugzeug', mtow: 1000};
const PBY = {key: 'HBPBY', type: 'ASK21'};

describe('modules', () => {
  describe('aircrafts', () => {
    describe('reducer', () => {
      it('should handle initial state', () => {
        expect(reducer(undefined, {} as any)).toEqual(INITIAL_STATE);
      });

      describe('SET_AIRCRAFTS_LOADING', () => {
        it('should set loading flag', () => {
          expect(reducer({
            data: new ImmutableItemsArray([KOF]),
            loading: false,
            selected: null,
          }, actions.setAircraftsLoading())).toEqual({
            data: new ImmutableItemsArray([KOF]),
            loading: true,
            selected: null,
          });
        });
      });

      describe('AIRCRAFTS_LOADED', () => {
        it('should load aircrafts by registration', () => {
          const state = reducer({...INITIAL_STATE, loading: true}, actions.aircraftsLoaded([KOF, PBY]));

          expect(state).toEqual({
            data: new ImmutableItemsArray([KOF, PBY]),
            loading: false,
            selected: null,
          });
          expect(state.data.getByKey('HBPBY')).toEqual(PBY);
        });

        it('should override existing data', () => {
          expect(reducer({
            data: new ImmutableItemsArray([KOF]),
            loading: true,
            selected: null,
          }, actions.aircraftsLoaded([PBY]))).toEqual({
            data: new ImmutableItemsArray([PBY]),
            loading: false,
            selected: null,
          });
        });

        it('should handle an empty register', () => {
          expect(reducer({...INITIAL_STATE, loading: true}, actions.aircraftsLoaded([]))).toEqual(INITIAL_STATE);
        });
      });

      describe('LOAD_AIRCRAFTS_FAILED', () => {
        it('should keep the aircrafts loaded before', () => {
          expect(reducer({
            data: new ImmutableItemsArray([KOF]),
            loading: true,
            selected: null,
          }, actions.loadAircraftsFailed())).toEqual({
            data: new ImmutableItemsArray([KOF]),
            loading: false,
            selected: null,
          });
        });
      });
    });
  });
});
