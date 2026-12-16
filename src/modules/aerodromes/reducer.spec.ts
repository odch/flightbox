import reducer from './reducer';
import * as actions from './actions';
import ImmutableItemsArray from '../../util/ImmutableItemsArray';

const INITIAL_STATE = {
  data: new ImmutableItemsArray(),
  loading: false,
  selected: null,
};

const LSZT = {key: 'LSZT', name: 'LOMMIS', country: 'CH', timezone: 'Europe/Zurich'};
const EDNY = {key: 'EDNY', name: 'FRIEDRICHSHAFEN', country: 'DE'};

describe('modules', () => {
  describe('aerodromes', () => {
    describe('reducer', () => {
      it('should handle initial state', () => {
        expect(reducer(undefined, {} as any)).toEqual(INITIAL_STATE);
      });

      describe('SET_AERODROMES_LOADING', () => {
        it('should set loading flag', () => {
          expect(reducer({
            data: new ImmutableItemsArray([LSZT]),
            loading: false,
            selected: null,
          }, actions.setAerodromesLoading())).toEqual({
            data: new ImmutableItemsArray([LSZT]),
            loading: true,
            selected: null,
          });
        });
      });

      describe('AERODROMES_LOADED', () => {
        it('should load aerodromes by code', () => {
          const state = reducer({...INITIAL_STATE, loading: true}, actions.aerodromesLoaded([EDNY, LSZT]));

          expect(state).toEqual({
            data: new ImmutableItemsArray([EDNY, LSZT]),
            loading: false,
            selected: null,
          });
          expect(state.data.getByKey('LSZT').country).toBe('CH');
        });

        it('should override existing data', () => {
          expect(reducer({
            data: new ImmutableItemsArray([LSZT]),
            loading: true,
            selected: null,
          }, actions.aerodromesLoaded([EDNY]))).toEqual({
            data: new ImmutableItemsArray([EDNY]),
            loading: false,
            selected: null,
          });
        });

        it('should handle no aerodromes', () => {
          expect(reducer({...INITIAL_STATE, loading: true}, actions.aerodromesLoaded([]))).toEqual(INITIAL_STATE);
        });
      });

      describe('LOAD_AERODROMES_FAILED', () => {
        it('should keep the aerodromes loaded before', () => {
          expect(reducer({
            data: new ImmutableItemsArray([LSZT]),
            loading: true,
            selected: null,
          }, actions.loadAerodromesFailed())).toEqual({
            data: new ImmutableItemsArray([LSZT]),
            loading: false,
            selected: null,
          });
        });
      });
    });
  });
});
