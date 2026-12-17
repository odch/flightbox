import reducer from './reducer';
import * as actions from './actions';

describe('modules', () => {
  describe('reports', () => {
    describe('reducer', () => {
      it('should handle initial state', () => {
        expect(
          reducer(undefined, {} as any)
        ).toEqual({});
      });

      describe('INIT_REPORT', () => {
        it('should initialize a report entry with last month date and empty parameters', () => {
          const mockDate = {
            year: jest.fn(() => 2026),
            month: jest.fn(() => 1),
          };
          const mockMoment = jest.fn(() => ({
            subtract: jest.fn(() => mockDate),
          }));

          jest.mock('moment', () => mockMoment);

          const result = reducer({}, actions.initReport('monthly'));

          expect(result).toHaveProperty('monthly');
          expect(result.monthly).toHaveProperty('date');
          expect(result.monthly).toHaveProperty('parameters');
          expect(result.monthly.parameters).toEqual({});
          expect((result.monthly as any).done).toBeUndefined();
        });

        it('should add a new report without affecting existing ones', () => {
          const existingState = {
            monthly: {
              date: { year: 2026, month: 1 },
              parameters: { aerodrome: 'lszt' },
            },
          };
          const result = reducer(existingState, actions.initReport('yearly'));

          expect(result).toHaveProperty('monthly');
          expect(result.monthly).toEqual(existingState.monthly);
          expect(result).toHaveProperty('yearly');
        });
      });

      describe('INIT_REPORT while a report is being generated', () => {
        // The form dispatches INIT_REPORT whenever it is opened again, e.g.
        // after leaving the export tab while the data was still loading
        const requested = { year: 2024, month: 3 };
        const running = {
          date: requested,
          parameters: { internal: true },
          generationInProgress: true,
        };

        it('keeps the running report, so the form shows the period it is generated for', () => {
          const state = { airstat: running };

          const result = reducer(state, actions.initReport('airstat'));

          expect(result.airstat).toBe(running);
          expect(result.airstat).toStrictEqual({
            date: requested,
            parameters: { internal: true },
            generationInProgress: true,
          });
        });

        it('shows a failure of the running attempt next to the period it was about', () => {
          let state = reducer({}, actions.initReport('airstat'));
          state = reducer(state, actions.setReportDate('airstat', requested));
          state = reducer(state, actions.setReportGenerationInProgress('airstat', true));
          state = reducer(state, actions.initReport('airstat'));
          state = reducer(state, actions.setReportGenerationFailure('airstat', 'invalidDate'));
          state = reducer(state, actions.setReportGenerationInProgress('airstat', false));

          expect(state.airstat).toStrictEqual({
            date: requested,
            parameters: {},
            generationInProgress: false,
            generationFailure: 'invalidDate',
          });
        });

        it('keeps the form disabled until the running attempt ends', () => {
          let state = reducer({}, actions.initReport('airstat'));
          state = reducer(state, actions.setReportGenerationInProgress('airstat', true));
          state = reducer(state, actions.initReport('airstat'));

          expect(state.airstat.generationInProgress).toBe(true);
        });

        it('resets a report whose generation has ended, with its message', () => {
          const ended = {
            date: requested,
            parameters: { internal: true },
            generationInProgress: false,
            generationFailure: 'failed' as const,
          };

          const result = reducer({ airstat: ended }, actions.initReport('airstat'));

          expect(result.airstat.date).not.toEqual(requested);
          expect(result.airstat).toStrictEqual({ date: result.airstat.date, parameters: {} });
        });
      });

      describe('SET_REPORT_DATE', () => {
        it('should set the date for the given report', () => {
          const date = { year: 2025, month: 12 };
          expect(
            reducer({
              monthly: {
                date: { year: 2026, month: 1 },
                parameters: {},
              },
            }, actions.setReportDate('monthly', date))
          ).toEqual({
            monthly: {
              date,
              parameters: {},
            },
          });
        });
      });

      describe('SET_REPORT_DATE removes the message of the last attempt', () => {
        it('drops the failure, as it was about the old period', () => {
          const result = reducer({
            monthly: {
              date: { year: 2100, month: 1 },
              parameters: { internal: true },
              generationInProgress: false,
              generationFailure: 'invalidDate',
            },
          }, actions.setReportDate('monthly', { year: 2026, month: 1 }));

          expect(result).toStrictEqual({
            monthly: {
              date: { year: 2026, month: 1 },
              parameters: { internal: true },
              generationInProgress: false,
            },
          });
          expect(Object.prototype.hasOwnProperty.call(result.monthly, 'generationFailure')).toBe(false);
        });

        it('leaves the other reports and their failures alone', () => {
          const other = { date: { year: 2026, month: 2 }, parameters: {}, generationFailure: 'failed' as const };

          const result = reducer({
            monthly: { date: { year: 2026, month: 1 }, parameters: {}, generationFailure: 'failed' },
            other,
          }, actions.setReportDate('monthly', { year: 2026, month: 3 }));

          expect(result.other).toBe(other);
        });
      });

      describe('SET_REPORT_PARAMETER removes the message of the last attempt', () => {
        it('drops the failure, as it was about the old parameters', () => {
          const result = reducer({
            monthly: {
              date: { year: 2026, month: 1 },
              parameters: { internal: false },
              generationInProgress: false,
              generationFailure: 'forbidden',
            },
          }, actions.setReportParameter('monthly', 'internal', true));

          expect(result).toStrictEqual({
            monthly: {
              date: { year: 2026, month: 1 },
              parameters: { internal: true },
              generationInProgress: false,
            },
          });
          expect(Object.prototype.hasOwnProperty.call(result.monthly, 'generationFailure')).toBe(false);
        });

        it('leaves the other reports and their failures alone', () => {
          const other = { date: { year: 2026, month: 2 }, parameters: {}, generationFailure: 'failed' as const };

          const result = reducer({
            monthly: { date: { year: 2026, month: 1 }, parameters: {}, generationFailure: 'failed' },
            other,
          }, actions.setReportParameter('monthly', 'delimiter', ';'));

          expect(result.other).toBe(other);
        });
      });

      describe('SET_REPORT_PARAMETER', () => {
        it('should set a parameter for the given report', () => {
          expect(
            reducer({
              monthly: {
                date: { year: 2026, month: 1 },
                parameters: {},
              },
            }, actions.setReportParameter('monthly', 'aerodrome', 'lszt'))
          ).toEqual({
            monthly: {
              date: { year: 2026, month: 1 },
              parameters: {
                aerodrome: 'lszt',
              },
            },
          });
        });

        it('should add a parameter without affecting existing parameters', () => {
          expect(
            reducer({
              monthly: {
                date: { year: 2026, month: 1 },
                parameters: {
                  aerodrome: 'lszt',
                },
              },
            }, actions.setReportParameter('monthly', 'format', 'pdf'))
          ).toEqual({
            monthly: {
              date: { year: 2026, month: 1 },
              parameters: {
                aerodrome: 'lszt',
                format: 'pdf',
              },
            },
          });
        });

        it('should override an existing parameter', () => {
          expect(
            reducer({
              monthly: {
                date: { year: 2026, month: 1 },
                parameters: {
                  aerodrome: 'lszt',
                },
              },
            }, actions.setReportParameter('monthly', 'aerodrome', 'lspv'))
          ).toEqual({
            monthly: {
              date: { year: 2026, month: 1 },
              parameters: {
                aerodrome: 'lspv',
              },
            },
          });
        });
      });

      describe('SET_REPORT_GENERATION_IN_PROGRESS', () => {
        it('should set generationInProgress to true', () => {
          expect(
            reducer({
              monthly: {
                date: { year: 2026, month: 1 },
                parameters: {},
              },
            }, actions.setReportGenerationInProgress('monthly', true))
          ).toEqual({
            monthly: {
              date: { year: 2026, month: 1 },
              parameters: {},
              generationInProgress: true,
            },
          });
        });

        it('should set generationInProgress to false', () => {
          expect(
            reducer({
              monthly: {
                date: { year: 2026, month: 1 },
                parameters: {},
                generationInProgress: true,
              },
            }, actions.setReportGenerationInProgress('monthly', false))
          ).toEqual({
            monthly: {
              date: { year: 2026, month: 1 },
              parameters: {},
              generationInProgress: false,
            },
          });
        });

        it('clears the failure of the last attempt when a new one starts', () => {
          const result = reducer({
            monthly: {
              date: { year: 2026, month: 1 },
              parameters: { internal: true },
              generationInProgress: false,
              generationFailure: 'forbidden',
            },
          }, actions.setReportGenerationInProgress('monthly', true));

          expect(result).toStrictEqual({
            monthly: {
              date: { year: 2026, month: 1 },
              parameters: { internal: true },
              generationInProgress: true,
            },
          });
          expect(Object.prototype.hasOwnProperty.call(result.monthly, 'generationFailure')).toBe(false);
        });

        it('keeps the failure when an attempt ends', () => {
          expect(
            reducer({
              monthly: {
                date: { year: 2026, month: 1 },
                parameters: {},
                generationInProgress: true,
                generationFailure: 'failed',
              },
            }, actions.setReportGenerationInProgress('monthly', false))
          ).toStrictEqual({
            monthly: {
              date: { year: 2026, month: 1 },
              parameters: {},
              generationInProgress: false,
              generationFailure: 'failed',
            },
          });
        });

        it('leaves the other reports and their failures alone', () => {
          const other = {
            date: { year: 2026, month: 2 },
            parameters: {},
            generationFailure: 'invalidDate' as const,
          };

          const result = reducer({
            monthly: { date: { year: 2026, month: 1 }, parameters: {}, generationFailure: 'failed' },
            other,
          }, actions.setReportGenerationInProgress('monthly', true));

          expect(result.other).toBe(other);
        });
      });

      describe('SET_REPORT_GENERATION_FAILURE', () => {
        it.each(['forbidden', 'invalidDate', 'failed'] as const)('stores the failure %s on the report', failure => {
          expect(
            reducer({
              monthly: {
                date: { year: 2026, month: 1 },
                parameters: { internal: false },
                generationInProgress: true,
              },
            }, actions.setReportGenerationFailure('monthly', failure))
          ).toStrictEqual({
            monthly: {
              date: { year: 2026, month: 1 },
              parameters: { internal: false },
              generationInProgress: true,
              generationFailure: failure,
            },
          });
        });

        it('stores the failure on that report only', () => {
          const landings = { date: { year: 2026, month: 1 }, parameters: {} };

          const result = reducer({
            monthly: { date: { year: 2026, month: 1 }, parameters: {}, generationFailure: 'failed' },
            landings,
          }, actions.setReportGenerationFailure('monthly', 'forbidden'));

          expect(result.monthly.generationFailure).toBe('forbidden');
          expect(result.landings).toBe(landings);
          expect(result.landings).toStrictEqual({ date: { year: 2026, month: 1 }, parameters: {} });
        });

        // The message names the movements an admin has to correct
        it('stores movements that cannot be reported with their reference numbers', () => {
          const failure = { kind: 'invalidMovements' as const, references: ['DBAD', 'AODD'] };

          const result = reducer({
            airstat: { date: { year: 2026, month: 3 }, parameters: {}, generationInProgress: true },
          }, actions.setReportGenerationFailure('airstat', failure));

          expect(result.airstat).toStrictEqual({
            date: { year: 2026, month: 3 },
            parameters: {},
            generationInProgress: true,
            generationFailure: { kind: 'invalidMovements', references: ['DBAD', 'AODD'] },
          });
        });

        it('removes the movements that cannot be reported with a new period, parameter or attempt', () => {
          const failure = { kind: 'invalidMovements' as const, references: ['NA1'] };
          const failed = reducer({ airstat: { date: { year: 2026, month: 3 }, parameters: {} } },
            actions.setReportGenerationFailure('airstat', failure));

          expect(reducer(failed, actions.setReportDate('airstat', { year: 2026, month: 4 })).airstat)
            .not.toHaveProperty('generationFailure');
          expect(reducer(failed, actions.setReportParameter('airstat', 'internal', true)).airstat)
            .not.toHaveProperty('generationFailure');
          expect(reducer(failed, actions.setReportGenerationInProgress('airstat', true)).airstat)
            .not.toHaveProperty('generationFailure');
        });

        it('does not change the state it was given', () => {
          const state = { monthly: { date: { year: 2026, month: 1 }, parameters: {} } };

          reducer(state, actions.setReportGenerationFailure('monthly', 'failed'));

          expect(state).toStrictEqual({ monthly: { date: { year: 2026, month: 1 }, parameters: {} } });
        });
      });
    });
  });
});
