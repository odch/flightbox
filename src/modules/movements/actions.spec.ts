import * as actions from './actions';
import * as movements from './index';

describe('modules', () => {
  describe('movements', () => {
    describe('actions', () => {
      it('sets the associated movements of a window, replacing or merging them', () => {
        const associatedMovements = {
          departures: {d1: {type: 'arrival', key: 'a1'}},
          arrivals: {a1: null},
        };

        expect(actions.setAssociatedMovements(associatedMovements, true)).toEqual({
          type: actions.SET_ASSOCIATED_MOVEMENTS,
          payload: {associatedMovements, replace: true},
        });
        expect(actions.setAssociatedMovements(associatedMovements, false)).toEqual({
          type: actions.SET_ASSOCIATED_MOVEMENTS,
          payload: {associatedMovements, replace: false},
        });
      });

      it('sets the window of the list, the version only when given', () => {
        expect(actions.setMovementListWindow({next: 1491912000000, truncated: false, version: 4})).toEqual({
          type: actions.SET_MOVEMENT_LIST_WINDOW,
          payload: {next: 1491912000000, truncated: false, version: 4},
        });
        expect(actions.setMovementListWindow({next: null, truncated: true})).toEqual({
          type: actions.SET_MOVEMENT_LIST_WINDOW,
          payload: {next: null, truncated: true},
        });
      });

      it('starts, stops and nudges the polling of the list', () => {
        expect(actions.startMovementPolling()).toEqual({type: actions.START_MOVEMENT_POLLING});
        expect(actions.stopMovementPolling()).toEqual({type: actions.STOP_MOVEMENT_POLLING});
        expect(actions.refreshMovements()).toEqual({type: actions.REFRESH_MOVEMENTS});
      });

      it('has distinct action types', () => {
        const types = [
          actions.SET_ASSOCIATED_MOVEMENTS,
          actions.SET_MOVEMENT_LIST_WINDOW,
          actions.START_MOVEMENT_POLLING,
          actions.STOP_MOVEMENT_POLLING,
          actions.REFRESH_MOVEMENTS,
        ];
        types.forEach(type => expect(typeof type).toEqual('string'));
        expect(new Set(types).size).toEqual(types.length);
      });

      it('exports the new creators from the module', () => {
        expect(movements.setAssociatedMovements).toBe(actions.setAssociatedMovements);
        expect(movements.setMovementListWindow).toBe(actions.setMovementListWindow);
        expect(movements.startMovementPolling).toBe(actions.startMovementPolling);
        expect(movements.stopMovementPolling).toBe(actions.stopMovementPolling);
        expect(movements.refreshMovements).toBe(actions.refreshMovements);
      });
    });
  });
});
