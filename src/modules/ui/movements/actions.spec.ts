import * as actions from './actions';

describe('modules', () => {
  describe('ui', () => {
    describe('movements', () => {
      describe('actions', () => {
        describe('selectMovement', () => {
          it('should create the action with a key', () => {
            expect(
              actions.selectMovement('key1')
            ).toEqual({
              type: actions.SELECT_MOVEMENT,
              payload: {
                key: 'key1',
              }
            });
          });

          it('should create the action without a key', () => {
            expect(
              actions.selectMovement(null as any)
            ).toEqual({
              type: actions.SELECT_MOVEMENT,
              payload: {
                key: null,
              }
            });
          });
        });

        // The outcome of a delete belongs to its movement: the dialog may
        // show another one by the time it arrives.
        describe('deleteMovementFailed', () => {
          it('should create the action for a locked movement', () => {
            expect(actions.DELETE_MOVEMENT_FAILED).toBe('DELETE_MOVEMENT_FAILED');
            expect(actions.deleteMovementFailed('dep1', 'locked')).toEqual({
              type: actions.DELETE_MOVEMENT_FAILED,
              payload: {
                key: 'dep1',
                failure: 'locked',
              }
            });
          });

          it('should create the action for any other failure', () => {
            expect(actions.deleteMovementFailed('dep1', 'failed')).toEqual({
              type: 'DELETE_MOVEMENT_FAILED',
              payload: {
                key: 'dep1',
                failure: 'failed',
              }
            });
          });
        });

        describe('deleteMovementSucceeded', () => {
          it('should create the action with the key', () => {
            expect(actions.DELETE_MOVEMENT_SUCCEEDED).toBe('DELETE_MOVEMENT_SUCCEEDED');
            expect(actions.deleteMovementSucceeded('dep1')).toEqual({
              type: 'DELETE_MOVEMENT_SUCCEEDED',
              payload: {
                key: 'dep1',
              }
            });
          });
        });
      });
    });
  });
});
