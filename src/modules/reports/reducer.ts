import moment from 'moment';
import * as actions from './actions';
import { ReportsAction, ReportDate, ReportFailure } from './actions';
import reducer from '../../util/reducer';

interface ReportItem {
  date: ReportDate;
  parameters: Record<string, unknown>;
  generationInProgress?: boolean;
  generationFailure?: ReportFailure;
}

interface ReportsState {
  [reportName: string]: ReportItem;
}

const INITIAL_STATE: ReportsState = {};

function initReport(state: ReportsState, action: ReportsAction & { type: typeof actions.INIT_REPORT }) {
  // The form initialises its report whenever it is opened again. A report
  // still being generated (the form was left while its data loaded) stays
  // as it is: its saga still ends it with the download or a message, which
  // must stand next to the period it was requested for, and the form stays
  // disabled meanwhile instead of starting a second, parallel attempt.
  if (state[action.payload.name]?.generationInProgress === true) {
    return state;
  }
  const date = moment().subtract(1, 'month');
  return Object.assign({}, state, {
    [action.payload.name]: {
      date: {
        year: date.year(),
        month: date.month() + 1,
      },
      parameters: {},
    },
  });
}

// The message of the last attempt was about the old period or parameters,
// so a change of either removes it
function withoutFailure(item: Partial<ReportItem> = {}): Partial<ReportItem> {
  const { generationFailure, ...rest } = item;
  return rest;
}

function setReportDate(state: ReportsState, action: ReportsAction & { type: typeof actions.SET_REPORT_DATE }) {
  const { report, date } = action.payload;

  const newReportObj = Object.assign({}, withoutFailure(state[report]), {
    date,
  });
  return Object.assign({}, state, {
    [report]: newReportObj,
  });
}

function setReportParameter(state: ReportsState, action: ReportsAction & { type: typeof actions.SET_REPORT_PARAMETER }) {
  const { report, parameterName, parameterValue } = action.payload;
  const reportObj = state[report];

  const newParamsObj = Object.assign({}, reportObj.parameters, {
    [parameterName]: parameterValue,
  });
  const newReportObj = Object.assign({}, withoutFailure(reportObj), {
    parameters: newParamsObj,
  });
  return Object.assign({}, state, {
    [report]: newReportObj,
  });
}

function setReportGenerationInProgress(state: ReportsState, action: ReportsAction & { type: typeof actions.SET_REPORT_GENERATION_IN_PROGRESS }) {
  const { report, inProgress } = action.payload;

  // A new attempt starts without the message of the last one
  const current: Partial<ReportItem> = inProgress === true ? withoutFailure(state[report]) : (state[report] || {});
  const newReportObj = Object.assign({}, current, {
    generationInProgress: inProgress,
  });
  return Object.assign({}, state, {
    [report]: newReportObj,
  });
}

function setReportGenerationFailure(state: ReportsState, action: ReportsAction & { type: typeof actions.SET_REPORT_GENERATION_FAILURE }) {
  const { report, failure } = action.payload;
  return Object.assign({}, state, {
    [report]: Object.assign({}, state[report], { generationFailure: failure }),
  });
}

const ACTION_HANDLERS = {
  [actions.INIT_REPORT]: initReport,
  [actions.SET_REPORT_DATE]: setReportDate,
  [actions.SET_REPORT_PARAMETER]: setReportParameter,
  [actions.SET_REPORT_GENERATION_IN_PROGRESS]: setReportGenerationInProgress,
  [actions.SET_REPORT_GENERATION_FAILURE]: setReportGenerationFailure,
};

export type { ReportsState };
export default reducer<ReportsState, ReportsAction>(INITIAL_STATE, ACTION_HANDLERS);
