import {
  ActionErrorCode,
  ActionErrorOrigin,
  DayData,
  LinkCandidate,
  PendingRecord,
  PerformActionPayload,
  PilotHint,
  RowFilter,
} from './types';

export const WATCH_DAY_START = 'MOVEMENT_DETECTIONS_WATCH_DAY_START' as const;
export const WATCH_DAY_STOP = 'MOVEMENT_DETECTIONS_WATCH_DAY_STOP' as const;
export const SET_DATE = 'MOVEMENT_DETECTIONS_SET_DATE' as const;
export const SET_FILTER = 'MOVEMENT_DETECTIONS_SET_FILTER' as const;
export const DAY_LOADED = 'MOVEMENT_DETECTIONS_DAY_LOADED' as const;
export const PERFORM_ACTION = 'MOVEMENT_DETECTIONS_PERFORM_ACTION' as const;
export const ACTION_SUCCEEDED = 'MOVEMENT_DETECTIONS_ACTION_SUCCEEDED' as const;
export const ACTION_FAILED = 'MOVEMENT_DETECTIONS_ACTION_FAILED' as const;
export const CLEAR_ACTION_ERROR = 'MOVEMENT_DETECTIONS_CLEAR_ACTION_ERROR' as const;
export const LOAD_PILOTS = 'MOVEMENT_DETECTIONS_LOAD_PILOTS' as const;
export const PILOTS_LOADED = 'MOVEMENT_DETECTIONS_PILOTS_LOADED' as const;
export const LOAD_LINK_CANDIDATES = 'MOVEMENT_DETECTIONS_LOAD_LINK_CANDIDATES' as const;
export const LINK_CANDIDATES_LOADED = 'MOVEMENT_DETECTIONS_LINK_CANDIDATES_LOADED' as const;
export const RECORD_FROM_ROW = 'MOVEMENT_DETECTIONS_RECORD_FROM_ROW' as const;
export const EDIT_FROM_ROW = 'MOVEMENT_DETECTIONS_EDIT_FROM_ROW' as const;
export const SET_PENDING_RECORD = 'MOVEMENT_DETECTIONS_SET_PENDING_RECORD' as const;
export const CLEAR_RETURN_TO = 'MOVEMENT_DETECTIONS_CLEAR_RETURN_TO' as const;
export const REFRESH_DAY = 'MOVEMENT_DETECTIONS_REFRESH_DAY' as const;
export const DAY_REFRESHED = 'MOVEMENT_DETECTIONS_DAY_REFRESHED' as const;

// Pending actions and action errors are keyed by the detection ids of the
// row the action was started on.
export const actionKey = (detectionIds: string[]): string => detectionIds.join(',');

export function watchDayStart() {
  return {type: WATCH_DAY_START};
}

export function watchDayStop() {
  return {type: WATCH_DAY_STOP};
}

export function setDate(date: string) {
  return {type: SET_DATE, payload: {date}};
}

export function setFilter(filter: RowFilter) {
  return {type: SET_FILTER, payload: {filter}};
}

export function dayLoaded(data: DayData | null) {
  return {type: DAY_LOADED, payload: {data}};
}

export function performAction(payload: PerformActionPayload) {
  return {type: PERFORM_ACTION, payload};
}

export function actionSucceeded(key: string) {
  return {type: ACTION_SUCCEEDED, payload: {key}};
}

export function actionFailed(key: string, code: ActionErrorCode, origin?: ActionErrorOrigin) {
  return {type: ACTION_FAILED, payload: origin ? {key, code, origin} : {key, code}};
}

export function clearActionError() {
  return {type: CLEAR_ACTION_ERROR};
}

export function loadPilots(registration: string) {
  return {type: LOAD_PILOTS, payload: {registration}};
}

export function pilotsLoaded(registration: string, data: PilotHint[] | null) {
  return {type: PILOTS_LOADED, payload: {registration, data}};
}

export function loadLinkCandidates(date: string) {
  return {type: LOAD_LINK_CANDIDATES, payload: {date}};
}

export function linkCandidatesLoaded(date: string, data: LinkCandidate[]) {
  return {type: LINK_CANDIDATES_LOADED, payload: {date, data}};
}

export function recordFromRow(rowId: string) {
  return {type: RECORD_FROM_ROW, payload: {rowId}};
}

export function editFromRow(rowId: string) {
  return {type: EDIT_FROM_ROW, payload: {rowId}};
}

export function setPendingRecord(pending: PendingRecord | null) {
  return {type: SET_PENDING_RECORD, payload: {pending}};
}

export function clearReturnTo() {
  return {type: CLEAR_RETURN_TO};
}

// An own change asks the polling loop for the day at once; `id` numbers
// the request (sagas.requestRefreshId).
export function refreshDay(id: number) {
  return {type: REFRESH_DAY, payload: {id}};
}

// A day loaded after request `id` was issued is on screen: it answers every
// refresh request up to `id`.
export function dayRefreshed(id: number) {
  return {type: DAY_REFRESHED, payload: {id}};
}

export type MovementDetectionsAction =
  | ReturnType<typeof watchDayStart>
  | ReturnType<typeof watchDayStop>
  | ReturnType<typeof setDate>
  | ReturnType<typeof setFilter>
  | ReturnType<typeof dayLoaded>
  | ReturnType<typeof performAction>
  | ReturnType<typeof actionSucceeded>
  | ReturnType<typeof actionFailed>
  | ReturnType<typeof clearActionError>
  | ReturnType<typeof loadPilots>
  | ReturnType<typeof pilotsLoaded>
  | ReturnType<typeof loadLinkCandidates>
  | ReturnType<typeof linkCandidatesLoaded>
  | ReturnType<typeof recordFromRow>
  | ReturnType<typeof editFromRow>
  | ReturnType<typeof setPendingRecord>
  | ReturnType<typeof clearReturnTo>
  | ReturnType<typeof refreshDay>
  | ReturnType<typeof dayRefreshed>;
