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
