// The data of the admin area's reports through the app API (functions/
// reports), admins only. The airstat CSV comes ready from the server. For
// the other reports the API answers per report only the fields it prints;
// the report builders read records with a key and val(), as they read the
// children of the database before; an answer that is not a list of entries
// with a key is an error, never an empty report.
import {appApiRequest, appApiText} from '../../util/appApi';

export interface ReportRecord { key: string; val: () => Record<string, any>; }
export interface AirstatOptions { internal: boolean; delimiter?: string; }

// The delimiters of the airstat CSV by their names in the query
const DELIMITER_NAMES: Record<string, string> = Object.freeze({',': 'comma', ';': 'semicolon'});

// Throws before any request unless year and month are integers
function monthQuery(year: number, month: number, extra: Record<string, string> = {}) {
  if (!Number.isInteger(year) || !Number.isInteger(month)) {
    throw new TypeError('The report needs a year and a month');
  }
  return new URLSearchParams({year: String(year), month: String(month), ...extra}).toString();
}

const isPlainObject = (v: unknown): v is Record<string, any> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

// val() answers a fresh deep copy at every call, as the database snapshots
// did (a shallow copy would share the nested paymentMethod between calls);
// the fields came from JSON, so the round trip loses nothing.
function recordsOf(entries: unknown, list: string): ReportRecord[] {
  if (!Array.isArray(entries)
    || !entries.every(e => isPlainObject(e) && typeof e.key === 'string' && e.key !== '')) {
    throw new Error(`Unexpected answer for the report: ${list}`);
  }
  return entries.map(({key, ...fields}) => {
    const json = JSON.stringify(fields);
    return {key, val: () => JSON.parse(json)};
  });
}

// The name of a delimiter of the form; throws before any request for any
// other character. None is the comma.
function delimiterName(delimiter: string | undefined): string {
  if (delimiter === undefined) {
    return DELIMITER_NAMES[','];
  }
  if (typeof delimiter !== 'string' || !Object.prototype.hasOwnProperty.call(DELIMITER_NAMES, delimiter)) {
    throw new TypeError('The airstat CSV needs the comma or the semicolon');
  }
  return DELIMITER_NAMES[delimiter];
}

// The airstat CSV of the month as the server built it; the internal columns
// only for internal === true.
export async function loadAirstatCsv(
  year: number, month: number, {internal, delimiter}: AirstatOptions, token: string
): Promise<string> {
  const query = monthQuery(year, month, {
    internal: String(internal === true),
    delimiter: delimiterName(delimiter),
  });
  return appApiText('GET', `reports/airstat?${query}`, token);
}

export async function loadLandingArrivals(year: number, month: number, token: string): Promise<ReportRecord[]> {
  const query = monthQuery(year, month);
  const answer = await appApiRequest('GET', `reports/landings/arrivals?${query}`, token);
  return recordsOf(answer.arrivals, 'arrivals');
}

export async function loadInvoiceArrivals(year: number, month: number, token: string): Promise<ReportRecord[]> {
  const query = monthQuery(year, month);
  const answer = await appApiRequest('GET', `reports/invoices/arrivals?${query}`, token);
  return recordsOf(answer.arrivals, 'arrivals');
}
