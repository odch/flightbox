import reducer from './reducer';
import * as actions from './actions';
import {deleteMovement} from '../../movements/actions';

const INITIAL_STATE = {
  deleteConfirmation: null,
  deleteFailure: null,
  deleting: null,
  selected: null,
  filterExpanded: false
};

describe('modules', () => {
  describe('ui', () => {
    describe('movements', () => {
      describe('reducer', () => {
        it('should handle initial state', () => {
          expect(
            reducer(undefined, {} as any)
          ).toEqual(INITIAL_STATE);
        });

        describe('SELECT_MOVEMENT', () => {
          it('should select the movement if none selected before', () => {
            expect(
              reducer({
                selected: null
              } as any, actions.selectMovement('key1'))
            ).toEqual({
              selected: 'key1'
            });
          });

          it('should select the movement if different one selected before', () => {
            expect(
              reducer({
                selected: 'key1'
              } as any, actions.selectMovement('key2'))
            ).toEqual({
              selected: 'key2'
            });
          });

          it('should reset the selected movement', () => {
            expect(
              reducer({
                selected: 'key1'
              } as any, actions.selectMovement(null as any))
            ).toEqual({
              selected: null
            });
          });
        });

        describe('SET_MOVEMENTS_FILTER_EXPANDED', () => {
          it('should set the expanded flag', () => {
            expect(
              reducer({
                filterExpanded: false
              } as any, actions.setMovementsFilterExpanded(true))
            ).toEqual({
              filterExpanded: true
            });
          });
        });

        describe('SHOW_DELETE_CONFIRMATION_DIALOG', () => {
          it('should set deleteConfirmation to the item', () => {
            const item = { key: 'dep1', type: 'departure' };
            expect(
              reducer({
                deleteConfirmation: null
              } as any, actions.showDeleteConfirmationDialog(item))
            ).toEqual({
              deleteConfirmation: item,
              deleteFailure: null
            });
          });

          it('should reset the failure of an earlier delete', () => {
            const item = { key: 'dep2', type: 'departure' };
            expect(
              reducer({
                deleteConfirmation: null,
                deleteFailure: 'locked',
                selected: 'dep2'
              } as any, actions.showDeleteConfirmationDialog(item))
            ).toEqual({
              deleteConfirmation: item,
              deleteFailure: null,
              selected: 'dep2'
            });
          });
        });

        describe('HIDE_DELETE_CONFIRMATION_DIALOG', () => {
          it('should set deleteConfirmation to null', () => {
            const item = { key: 'dep1', type: 'departure' };
            expect(
              reducer({
                deleteConfirmation: item
              } as any, actions.hideDeleteConfirmationDialog())
            ).toEqual({
              deleteConfirmation: null,
              deleteFailure: null
            });
          });

          it('should reset the failure', () => {
            const item = { key: 'dep1', type: 'departure' };
            expect(
              reducer({
                deleteConfirmation: item,
                deleteFailure: 'failed'
              } as any, actions.hideDeleteConfirmationDialog())
            ).toEqual({
              deleteConfirmation: null,
              deleteFailure: null
            });
          });
        });

        describe('DELETE_MOVEMENT_FAILED', () => {
          it('should keep the dialog open and set the failure', () => {
            const item = { key: 'dep1', type: 'departure' };
            expect(
              reducer({
                deleteConfirmation: item,
                deleteFailure: null,
                deleting: 'dep1',
                selected: 'dep1',
                filterExpanded: false
              } as any, actions.deleteMovementFailed('dep1', 'locked'))
            ).toEqual({
              deleteConfirmation: item,
              deleteFailure: 'locked',
              deleting: null,
              selected: 'dep1',
              filterExpanded: false
            });
          });

          it('should replace an earlier failure', () => {
            const item = { key: 'dep1', type: 'departure' };
            expect(
              reducer({
                deleteConfirmation: item,
                deleteFailure: 'locked',
                deleting: null
              } as any, actions.deleteMovementFailed('dep1', 'failed'))
            ).toEqual({
              deleteConfirmation: item,
              deleteFailure: 'failed',
              deleting: null
            });
          });

          // A's request was slow; meanwhile the dialog of B was opened and B
          // is being deleted. A's failure is not B's.
          it('should leave the dialog of another movement and its delete alone', () => {
            const itemB = { key: 'depB', type: 'departure' };
            expect(
              reducer({
                deleteConfirmation: itemB,
                deleteFailure: null,
                deleting: 'depB'
              } as any, actions.deleteMovementFailed('depA', 'locked'))
            ).toEqual({
              deleteConfirmation: itemB,
              deleteFailure: null,
              deleting: 'depB'
            });
          });

          it('should not show the failure of a closed dialog', () => {
            expect(
              reducer({
                deleteConfirmation: null,
                deleteFailure: null,
                deleting: 'depA'
              } as any, actions.deleteMovementFailed('depA', 'failed'))
            ).toEqual({
              deleteConfirmation: null,
              deleteFailure: null,
              deleting: null
            });
          });
        });

        describe('DELETE_MOVEMENT', () => {
          it('should mark the movement as being deleted and clear an earlier failure', () => {
            const item = { key: 'dep1', type: 'departure' };
            const hide = actions.hideDeleteConfirmationDialog;
            expect(
              reducer({
                deleteConfirmation: item,
                deleteFailure: 'failed',
                deleting: null,
                selected: 'dep1'
              } as any, deleteMovement('departure', 'dep1', hide))
            ).toEqual({
              deleteConfirmation: item,
              deleteFailure: null,
              deleting: 'dep1',
              selected: 'dep1'
            });
          });
        });

        describe('DELETE_MOVEMENT_SUCCEEDED', () => {
          it('should end the delete of the movement', () => {
            const item = { key: 'dep1', type: 'departure' };
            expect(
              reducer({
                deleteConfirmation: item,
                deleteFailure: null,
                deleting: 'dep1'
              } as any, actions.deleteMovementSucceeded('dep1'))
            ).toEqual({
              deleteConfirmation: item,
              deleteFailure: null,
              deleting: null
            });
          });

          // The dialog is closed by the success action of the delete, and
          // only when it still shows the deleted movement (sagas).
          it('should leave the dialog of another movement and its delete alone', () => {
            const itemB = { key: 'depB', type: 'departure' };
            expect(
              reducer({
                deleteConfirmation: itemB,
                deleteFailure: 'locked',
                deleting: 'depB'
              } as any, actions.deleteMovementSucceeded('depA'))
            ).toEqual({
              deleteConfirmation: itemB,
              deleteFailure: 'locked',
              deleting: 'depB'
            });
          });
        });

        // Closing the dialog does not stop the request: reopened, the dialog
        // of that movement still shows the delete running.
        describe('HIDE_DELETE_CONFIRMATION_DIALOG while deleting', () => {
          it('should keep the movement marked as being deleted', () => {
            const item = { key: 'dep1', type: 'departure' };
            expect(
              reducer({
                deleteConfirmation: item,
                deleteFailure: null,
                deleting: 'dep1'
              } as any, actions.hideDeleteConfirmationDialog())
            ).toEqual({
              deleteConfirmation: null,
              deleteFailure: null,
              deleting: 'dep1'
            });
          });
        });
      });
    });
  });
});
