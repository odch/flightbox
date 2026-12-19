import wizard from './reducer';
import * as actions from './actions';

const INITIAL_STATE = {
  initialized: false,
  page: 1,
  committed: false,
  values: {},
  commitError: null,
  dialogs: {},
  saving: false,
  session: 0,
};

describe('modules', () => {
  describe('ui', () => {
    describe('wizard', () => {
      describe('reducer', () => {
        it('should handle initial state', () => {
          expect(
            wizard(undefined, {} as any)
          ).toEqual(INITIAL_STATE);
        });

        describe('WIZARD_NEXT_PAGE', () => {
          it('should set next page', () => {
            expect(
              wizard({
                page: 2,
              } as any, actions.nextPage())
            ).toEqual({
              page: 3,
            });
          });
        });

        describe('WIZARD_PREVIOUS_PAGE', () => {
          it('should set previous page', () => {
            expect(
              wizard({
                page: 3,
              } as any, actions.previousPage())
            ).toEqual({
              page: 2,
            });
          });

          it('should stop at first page', () => {
            expect(
              wizard({
                page: 1,
              } as any, actions.previousPage())
            ).toEqual({
              page: 1,
            });
          });
        });

        describe('WIZARD_RESET', () => {
          it('should reset wizard', () => {
            expect(
              wizard({
                page: 3,
                session: 4,
              } as any, actions.reset())
            ).toEqual({...INITIAL_STATE, session: 5});
          });
        });

        describe('WIZARD_SHOW_DIALOG', () => {
          it('should show requirements dialog', () => {
            expect(
              wizard({
                dialogs: {
                  'DIALOG1': true
                },
              } as any, actions.showDialog('DIALOG2'))
            ).toEqual({
              dialogs: {
                'DIALOG1': true,
                'DIALOG2': true
              }
            });
          });
        });

        describe('WIZARD_HIDE_DIALOG', () => {
          it('should hide requirements dialog', () => {
            expect(
              wizard({
                dialogs: {
                  'DIALOG1': true,
                  'DIALOG2': true
                }
              } as any, actions.hideDialog('DIALOG2'))
            ).toEqual({
              dialogs: {
                'DIALOG1': true,
                'DIALOG2': false
              }
            });
          });
        });

        describe('WIZARD_SET_COMMITTED', () => {
          it('should reset wizard', () => {
            const key = 'mykey';
            const values = {
              foo: 'bar',
            };

            expect(
              wizard({
                committed: false,
                saving: true,
              } as any, actions.setCommitted(key, values))
            ).toEqual({
              committed: true,
              itemKey: key,
              values,
              saving: false,
            });
          });
        });

        describe('WIZARD_SET_COMMIT_ERROR', () => {
          it('should set commit error', () => {
            const error = new Error('testerror');
            expect(
              wizard({
                commitError: null,
                showCommitRequirementsDialog: true,
                saving: true,
              } as any, actions.setCommitError(error))
            ).toEqual({
              commitError: error,
              showCommitRequirementsDialog: false,
              saving: false,
            });
          });
        });

        describe('WIZARD_UNSET_COMMIT_ERROR', () => {
          it('should unset commit error', () => {
            expect(
              wizard({
                commitError: new Error('testerror'),
              } as any, actions.unsetCommitError())
            ).toEqual({
              commitError: null,
            });
          });
        });

        describe('WIZARD_SET_INITIALIZED', () => {
          it('should set values and initialized flag', () => {
            const values = { immatriculation: 'HBABC', type: 'departure' };

            expect(
              wizard({
                initialized: false,
                values: {},
              } as any, actions.setInitialized(values))
            ).toEqual({
              initialized: true,
              values,
            });
          });
        });

        describe('WIZARD_UPDATE_VALUES', () => {
          it('should update values', () => {
            const values = { immatriculation: 'HBABC', type: 'arrival' };

            expect(
              wizard({
                values: { immatriculation: 'HBKOF' },
              } as any, actions.updateValues(values))
            ).toEqual({
              values,
            });
          });
        });

        describe('saving', () => {
          const filled = (props = {}) => ({
            ...INITIAL_STATE,
            initialized: true,
            page: 5,
            session: 3,
            values: {type: 'departure', immatriculation: 'HBKOF', remarks: 'Testflug'},
            ...props,
          });

          it('sets saving when a save starts and clears it on success, failure and reset', () => {
            const saving = wizard(filled(), actions.setSaving());
            expect(saving).toEqual({...filled(), saving: true});

            expect(wizard(saving, actions.setCommitted('key', saving.values)).saving).toBe(false);
            expect(wizard(saving, actions.setCommitError(new Error('x'))).saving).toBe(false);
            expect(wizard(saving, actions.reset()).saving).toBe(false);
          });

          it('keeps the values when a save fails', () => {
            const before = wizard(filled(), actions.setSaving());
            const error = {status: 0, reason: 'network-error'};

            const after = wizard(before, actions.setCommitError(error));

            expect(after.values).toBe(before.values);
            expect(after.values).toEqual({type: 'departure', immatriculation: 'HBKOF', remarks: 'Testflug'});
            expect(after.committed).toBe(false);
            expect(after.page).toBe(5);
            expect(after.commitError).toBe(error);
          });

          it('has an action that starts the saving state', () => {
            expect(actions.setSaving()).toEqual({type: actions.WIZARD_SET_SAVING});
            expect(actions.WIZARD_SET_SAVING).toBe('WIZARD_SET_SAVING');
          });
        });

        describe('session', () => {
          it('starts every wizard with a new session', () => {
            const first = wizard(undefined, {} as any);
            expect(first.session).toBe(0);

            const filled = {...INITIAL_STATE, initialized: true, page: 5, values: {type: 'departure'}};
            const second = wizard({...filled, session: first.session}, actions.reset());
            const third = wizard({...second, page: 4, values: {type: 'arrival'}} as any, actions.reset());

            expect(second).toEqual({...INITIAL_STATE, session: 1});
            expect(third).toEqual({...INITIAL_STATE, session: 2});
          });
        });
      });
    });
  });
});
