import * as actions from './actions';

describe('modules', () => {
  describe('reports', () => {
    describe('actions', () => {
      it('names the failure action', () => {
        expect(actions.SET_REPORT_GENERATION_FAILURE).toBe('SET_REPORT_GENERATION_FAILURE');
      });

      it.each(['forbidden', 'invalidDate', 'failed'] as const)('creates the failure action for %s', failure => {
        expect(actions.setReportGenerationFailure('landings', failure)).toEqual({
          type: 'SET_REPORT_GENERATION_FAILURE',
          payload: {
            report: 'landings',
            failure,
          },
        });
      });

      it('creates the failure action for movements that cannot be reported, with their reference numbers', () => {
        expect(actions.setReportGenerationFailure('airstat', {kind: 'invalidMovements', references: ['NA1', 'ND2']}))
          .toEqual({
            type: 'SET_REPORT_GENERATION_FAILURE',
            payload: {
              report: 'airstat',
              failure: {kind: 'invalidMovements', references: ['NA1', 'ND2']},
            },
          });
      });

      it('keeps the in-progress action as it is', () => {
        expect(actions.setReportGenerationInProgress('airstat', true)).toEqual({
          type: 'SET_REPORT_GENERATION_IN_PROGRESS',
          payload: {
            report: 'airstat',
            inProgress: true,
          },
        });
      });
    });
  });
});
