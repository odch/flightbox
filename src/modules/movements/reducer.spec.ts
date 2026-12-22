import ImmutableItemsArray from '../../util/ImmutableItemsArray';
import * as actions from './actions';
import reducer, {FORBIDDEN_MOVEMENT} from './reducer';
import {finish} from '../ui/wizard/actions';
import {deleteMovementFailed, deleteMovementSucceeded} from '../ui/movements/actions';
import {firebaseAuthenticationEvent} from '../auth/actions';

const INITIAL_STATE = {
  data: new ImmutableItemsArray(),
  associatedMovements: {
    departures: {},
    arrivals: {}
  },
  loading: false,
  loadingFailed: false,
  byKey: {},
  lastSaved: null,
  filter: {
    date: { // "end" is the newer date bound ("start" must come before "end")
      start: null,
      end: null
    },
    immatriculation: '',
    onlyWithoutAssociatedMovement: false
  },
  previousFilter: null,
  deletedKeys: {},
  // The window of the list API: the cursor of the next older page, whether
  // a filtered span was cut, and the change marker the rows were read at.
  next: null,
  truncated: false,
  version: null
};

describe('modules', () => {
  describe('movements', () => {
    describe('reducers', () => {
      it('should handle initial state', () => {
        expect(
          reducer(undefined, {} as any)
        ).toEqual(INITIAL_STATE);
      });

      // The API confirmed the delete (or answered not-found). The list may
      // still hear of the movement afterwards (a late listener event, a list
      // read before the delete): every list write leaves it out until the
      // page reloads or the user signs out.
      describe('confirmed delete', () => {
        const movement = (key: string, time: string) => ({key, type: 'departure', date: '2026-12-17', time});
        const A = movement('a', '10:00');
        const B = movement('b', '09:00');
        const C = movement('c', '08:00');
        const keysOf = (state: any) => state.data.array.map((m: any) => m.key);
        const withList = (...movements: any[]) =>
          reducer(undefined, actions.setMovements(new ImmutableItemsArray(movements)));

        it('removes the movement from the list at once', () => {
          const state = reducer(withList(A, B), deleteMovementSucceeded('a'));

          expect(keysOf(state)).toEqual(['b']);
        });

        it('leaves it out of every later list', () => {
          const state = [
            deleteMovementSucceeded('a'),
            actions.setMovements(new ImmutableItemsArray([A, B, C])),
          ].reduce(reducer as any, withList(A, B));

          expect(keysOf(state)).toEqual(['b', 'c']);
        });

        it('shows it as not found below its paired movement', () => {
          const state = [
            actions.addMovementByKey(A),
            deleteMovementSucceeded('a'),
          ].reduce(reducer as any, withList(A, B));

          expect(state.byKey.a).toBeNull();
        });

        it('keeps it not found when a read by key answers after the delete', () => {
          const state = [
            deleteMovementSucceeded('a'),
            actions.addMovementByKey(A),
          ].reduce(reducer as any, withList(A, B));

          expect(state.byKey.a).toBeNull();
        });

        it('leaves other movements read by key as they are', () => {
          const state = [
            actions.addMovementByKey(B),
            deleteMovementSucceeded('a'),
            actions.addMovementByKey(C),
          ].reduce(reducer as any, withList(A, B));

          expect(state.byKey.b).toEqual(B);
          expect(state.byKey.c).toEqual(C);
        });

        it('hides nothing after a failed delete', () => {
          const state = [
            deleteMovementFailed('a', 'locked'),
            actions.setMovements(new ImmutableItemsArray([A, B])),
          ].reduce(reducer as any, withList(A, B));

          expect(keysOf(state)).toEqual(['a', 'b']);
        });

        it('still leaves it out after a token refresh of the same session', () => {
          const state = [
            deleteMovementSucceeded('a'),
            firebaseAuthenticationEvent({uid: 'admin-uid'}),
            actions.setMovements(new ImmutableItemsArray([A, B])),
          ].reduce(reducer as any, withList(A, B));

          expect(keysOf(state)).toEqual(['b']);
        });

        // A 404 not-found tells only that this user may not see it: another
        // user signing in on this page later may.
        it('forgets the deleted movements when the user signs out', () => {
          const state = [
            deleteMovementSucceeded('a'),
            firebaseAuthenticationEvent(null),
            actions.setMovements(new ImmutableItemsArray([A, B])),
          ].reduce(reducer as any, withList(A, B));

          expect(keysOf(state)).toEqual(['a', 'b']);
        });
      });

      describe('setMovements', () => {
        it('should set movements', () => {
          const state = {
            loading: true,
            data: new ImmutableItemsArray([{
              key: 'arr1',
              type: 'arrival',
              immatriculation: 'HBKOF',
              date: '2017-04-28',
              time: '15:00'
            }, {
              key: 'dep1',
              type: 'departure',
              immatriculation: 'HBKOF',
              date: '2017-04-28',
              time: '14:00'
            }])
          };

          const newMovements = new ImmutableItemsArray([{
            key: 'arr2',
            type: 'arrival',
            immatriculation: 'HBKFW',
            date: '2017-04-29',
            time: '15:00'
          }, {
            key: 'dep1',
            type: 'departure',
            immatriculation: 'HBKFW',
            date: '2017-04-29',
            time: '14:00'
          }, {
            key: 'arr1',
            type: 'arrival',
            immatriculation: 'HBKOF',
            date: '2017-04-28',
            time: '15:00'
          }, {
            key: 'dep1',
            type: 'departure',
            immatriculation: 'HBKOF',
            date: '2017-04-28',
            time: '14:00'
          }]);

          const action = actions.setMovements(newMovements);

          const newState = reducer(state as any, action);

          expect(newState.loading).toEqual(false);
          expect(newState.data).toEqual(newMovements);
        });

        it('clears an earlier loading failure: the rows on screen are current', () => {
          const state = {loading: false, loadingFailed: true, deletedKeys: {}, data: new ImmutableItemsArray([])};
          const rows = new ImmutableItemsArray([{
            key: 'dep1', type: 'departure', immatriculation: 'HBKOF', date: '2017-04-28', time: '14:00'
          }]);

          const newState = reducer(state as any, actions.setMovements(rows));

          expect(newState.loadingFailed).toEqual(false);
          expect(newState.data).toEqual(rows);
        });
      });

      describe('movementByKeyUnavailable', () => {
        it('should set the by-key entry to null so the view stops loading', () => {
          const state = { byKey: { existing: { key: 'existing' } } };

          const newState = reducer(state as any, actions.movementByKeyUnavailable('foreign-key'));

          expect(newState.byKey['foreign-key']).toBeNull();
          expect(newState.byKey['existing']).toEqual({ key: 'existing' });
        });
      });

      describe('movementByKeyForbidden', () => {
        it('should set the by-key entry to the forbidden sentinel', () => {
          const state = { byKey: {} };

          const newState = reducer(state as any, actions.movementByKeyForbidden('foreign-key'));

          expect(newState.byKey['foreign-key']).toBe(FORBIDDEN_MOVEMENT);
        });
      });

      describe('setLoading', () => {
        it('should set loading to true and loadingFailed to false', () => {
          const state = {
            loading: false,
            loadingFailed: true,
          };

          const newState = reducer(state as any, actions.setMovementsLoading());

          expect(newState.loading).toEqual(true);
          expect(newState.loadingFailed).toEqual(false);
        });
      });

      describe('setLoadingFailure', () => {
        it('should set loadingFailed to true and loading to false', () => {
          const state = {
            loading: true,
            loadingFailed: false,
          };

          const newState = reducer(state as any, actions.loadMovementsFailure());

          expect(newState.loadingFailed).toEqual(true);
          expect(newState.loading).toEqual(false);
        });
      });

      describe('saveMovementSuccess', () => {
        const values = {
          type: 'arrival',
          immatriculation: 'HBKOF',
          date: '2016-10-09',
          time: '16:00'
        };

        it('should keep the saved movement, stamped with its key', () => {
          const newState = reducer(
            {...INITIAL_STATE} as any,
            actions.saveMovementSuccess('arrival-key', values)
          );

          expect(newState.lastSaved).toEqual({...values, key: 'arrival-key'});
        });

        // The kiosk browser stays open indefinitely and records movements back
        // to back, so this must never accumulate: one slot, always replaced.
        it('should replace the previously saved movement rather than accumulate', () => {
          let state = reducer({...INITIAL_STATE} as any, actions.saveMovementSuccess('key-1', values));
          state = reducer(state, actions.saveMovementSuccess('key-2', values));
          state = reducer(state, actions.saveMovementSuccess('key-3', values));

          expect(state.lastSaved).toEqual({...values, key: 'key-3'});
        });
      });

      describe('setAssociatedMovements', () => {
        const before = {
          ...INITIAL_STATE,
          associatedMovements: {
            departures: {d1: {type: 'arrival', key: 'a1'}, d2: null},
            arrivals: {a9: {type: 'none'}},
          },
        };

        it('replaces both maps when asked to (a new window)', () => {
          const associatedMovements = {
            departures: {d3: {type: 'arrival'}},
            arrivals: {},
          };

          const state = reducer(before as any, actions.setAssociatedMovements(associatedMovements, true));

          expect(state.associatedMovements).toEqual(associatedMovements);
        });

        it('merges per type otherwise (an older page appended), the new entry winning', () => {
          const state = reducer(before as any, actions.setAssociatedMovements({
            departures: {d2: {type: 'arrival', key: 'a2'}, d4: null},
            arrivals: {a5: {type: 'departure'}},
          }, false));

          expect(state.associatedMovements).toEqual({
            departures: {d1: {type: 'arrival', key: 'a1'}, d2: {type: 'arrival', key: 'a2'}, d4: null},
            arrivals: {a9: {type: 'none'}, a5: {type: 'departure'}},
          });
        });

        it('keeps the rest of the state', () => {
          const state = reducer(before as any, actions.setAssociatedMovements({departures: {}, arrivals: {}}, true));

          expect({...state, associatedMovements: before.associatedMovements}).toEqual(before);
        });
      });

      describe('setMovementListWindow', () => {
        it('sets the cursor, the truncation and the version', () => {
          const state = reducer({...INITIAL_STATE} as any,
            actions.setMovementListWindow({next: 1491912000000, truncated: true, version: 7}));

          expect(state.next).toEqual(1491912000000);
          expect(state.truncated).toEqual(true);
          expect(state.version).toEqual(7);
        });

        it('keeps the version when none is given (an older page appended)', () => {
          const before = {...INITIAL_STATE, next: 1491912000000, truncated: true, version: 7};

          const state = reducer(before as any, actions.setMovementListWindow({next: null, truncated: false}));

          expect(state).toEqual({...before, next: null, truncated: false, version: 7});
        });

        it('takes a version of 0', () => {
          const state = reducer({...INITIAL_STATE, version: 3} as any,
            actions.setMovementListWindow({next: null, truncated: false, version: 0}));

          expect(state.version).toEqual(0);
        });
      });

      describe('removed live listener actions', () => {
        it('are no longer exported', () => {
          const exported = actions as Record<string, unknown>;
          ['MOVEMENT_ADDED', 'MOVEMENT_CHANGED', 'MOVEMENT_DELETED', 'movementAdded', 'movementChanged',
            'movementDeleted'].forEach(name => expect(exported[name]).toBeUndefined());
        });
      });

      describe('clearLastSaved', () => {
        it('should drop the saved movement when the wizard is finished', () => {
          const state = {
            ...INITIAL_STATE,
            lastSaved: {key: 'arrival-key', type: 'arrival', email: 'pilot@example.com'}
          };

          const newState = reducer(state as any, finish());

          expect(newState.lastSaved).toEqual(null);
        });
      });
    });
  });
});
