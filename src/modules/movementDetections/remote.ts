// The operator check's reads through the app API (functions/
// movementDetections, admins with the operator check only): the day with
// its version, the version alone (what the check polls), the prefill of a
// row, pilot hints and link candidates. The movement detection node is
// closed for clients. Every request carries the user's Firebase ID token;
// a malformed answer rejects with an Error, a refusal of the API with its
// AppApiError.
import {appApiRequest, AppApiError} from '../../util/appApi';
import {getIdToken} from '../../util/firebase';
import {DayData, LinkCandidate, PilotHint, RowPrefill} from './types';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
// The row ids of the server (functions/movementDetections/domain/params.js)
const ROW_ID_RE = /^[A-Za-z0-9_-]{1,200}$/;

export const DAY_TIMEOUT_MS = 30000; // the day, the link candidates
export const VERSION_TIMEOUT_MS = 10000;
export const LOOKUP_TIMEOUT_MS = 15000; // a row, the pilot hints

export interface DayAnswer {
  version: number | null;
  day: DayData | null;
}

const isPlainObject = (value: unknown): value is Record<string, any> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const isVersion = (value: unknown) => value === null || Number.isSafeInteger(value);

const malformed = (what: string) => new Error(`Malformed movement detection ${what} answer`);

// A date the client does not send to the API (not YYYY-MM-DD).
export class InvalidDateError extends Error {
  constructor() {
    super('Invalid date');
    this.name = 'InvalidDateError';
  }
}

function checkedDate(date: string): string {
  if (typeof date !== 'string' || !DATE_RE.test(date)) {
    throw new InvalidDateError();
  }
  return date;
}

async function get(path: string, timeoutMs: number) {
  return appApiRequest('GET', path, await getIdToken(), undefined, {timeoutMs});
}

// A stored match always comes with its rows ({} for none).
const isDay = (day: unknown) => day === null || (isPlainObject(day)
  && (day.match === undefined || (isPlainObject(day.match) && isPlainObject(day.match.rows))));

// The day as the check shows it (null: nothing stored yet) and its version.
export async function loadDay(date: string): Promise<DayAnswer> {
  const path = `app/movement-detections/days/${checkedDate(date)}`;
  const answer = await get(path, DAY_TIMEOUT_MS);
  if (answer.date !== date || !isVersion(answer.version) || !isDay(answer.day)) {
    throw malformed('day');
  }
  return {version: answer.version, day: answer.day};
}

// The version of the day alone (null: no match stored yet).
export async function loadDayVersion(date: string): Promise<number | null> {
  const path = `app/movement-detections/days/${checkedDate(date)}/version`;
  const answer = await get(path, VERSION_TIMEOUT_MS);
  if (answer.date !== date || !isVersion(answer.version)) {
    throw malformed('version');
  }
  return answer.version;
}

// The detection ids and the prefill of a row, or null when there is no
// such row. The date and the row id come from the wizard's URL: ids the
// server would refuse give null without a request.
export async function loadRow(date: string, rowId: string): Promise<RowPrefill | null> {
  if (typeof date !== 'string' || !DATE_RE.test(date) || typeof rowId !== 'string' || !ROW_ID_RE.test(rowId)) {
    return null;
  }
  let answer;
  try {
    answer = await get(`app/movement-detections/days/${date}/rows/${rowId}`, LOOKUP_TIMEOUT_MS);
  } catch (e) {
    if (e instanceof AppApiError && e.status === 404 && e.reason === 'not-found') {
      return null;
    }
    throw e;
  }
  if (!isPlainObject(answer.row) || !isPlainObject(answer.row.detectionIds)) {
    throw malformed('row');
  }
  return answer.row as RowPrefill;
}

// Who flew the aircraft recently: names, e-mail and last date only.
export async function loadPilotHints(registration: string): Promise<PilotHint[]> {
  const path = `app/movement-detections/pilot-hints?registration=${encodeURIComponent(registration)}`;
  const answer = await get(path, LOOKUP_TIMEOUT_MS);
  if (!Array.isArray(answer.hints)) {
    throw malformed('pilot hints');
  }
  return answer.hints;
}

// The recorded movements of the day a row can be linked to.
export async function loadLinkCandidates(date: string): Promise<LinkCandidate[]> {
  const path = `app/movement-detections/days/${checkedDate(date)}/link-candidates`;
  const answer = await get(path, DAY_TIMEOUT_MS);
  if (answer.date !== date || !Array.isArray(answer.candidates)) {
    throw malformed('link candidates');
  }
  return answer.candidates;
}

// The API will not answer this caller (signed out, not an admin with the
// operator check, no detection on this project): asking again does not help.
export const isRefusal = (e: unknown): boolean =>
  e instanceof AppApiError && [401, 403, 404].includes(e.status);

// Asking again with the same input cannot succeed: a refusal, a request
// the API finds invalid (400, e.g. a date outside 2000-2099) or a date the
// client does not send.
export const isFinal = (e: unknown): boolean => isRefusal(e)
  || (e instanceof AppApiError && e.status === 400)
  || e instanceof InvalidDateError;
