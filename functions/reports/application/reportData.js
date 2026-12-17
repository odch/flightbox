'use strict';

const { mayReadReports, ADMIN_REQUIRED } = require('../domain/reportAccess');
const { reportMonthRange } = require('../domain/reportQuery');
const { landingArrivalView, invoiceArrivalView } = require('../domain/reportViews');

// Use cases: the data of the admin area's reports, one month at a time. The
// server builds the airstat CSV; for the other reports the app builds the
// files (CSV, PDF, Excel) and each use case answers only the fields its
// report prints (domain/reportViews.js).
//
// Ports:
//   airstatReports (adapters/engineAirstatReports.js)
//     generate({year, month, internal, delimiter}) -> {csv, fileName, rowCount}
//       The airstat CSV of the Zurich month. Rejects with an
//       AirstatDataError listing the movements the CSV cannot render.
//   store (adapters/rtdbReportMovementStore.js)
//     loadMovementsOfMonth(type, range) -> [{key, value}]
//       type: 'departures' | 'arrivals'; range: {startAt, endAt}, inclusive
//       ISO bounds of the stored dateTime. Every movement of the node in the
//       range, in query order (dateTime, then key), the stored value as is.
//       Reads with the Admin SDK, so it keeps working once clients can no
//       longer read /departures and /arrivals.
//
// Year and month are validated by the caller (domain/reportQuery.js); the
// month range throws a RangeError otherwise. The access check runs before
// any read. A failure of a port rejects.

const REFUSAL = Object.freeze({ ok: false, code: 'permission-denied', reason: ADMIN_REQUIRED });

// The views of the entries, in their order, without the ones left out.
const viewsOf = (entries, view) => entries.map(view).filter(entry => entry !== null);

/**
 * The airstat (BAZL) CSV of the Zurich month for the admins' download and
 * the yearly summary: {ok: true, csv, fileName, rowCount} or the refusal.
 * `internal`: with the internal columns (only the value true);
 * `delimiter`: ',' or ';', the comma when absent.
 */
async function generateAirstatCsv({ airstatReports, actor, year, month, internal, delimiter }) {
  if (!mayReadReports(actor)) {
    return REFUSAL;
  }
  const { csv, fileName, rowCount } = await airstatReports.generate({
    year,
    month,
    internal: internal === true,
    delimiter: delimiter === undefined ? ',' : delimiter,
  });
  return { ok: true, csv, fileName, rowCount };
}

/**
 * The arrivals of the Zurich month with a registration for the landings
 * CSV: {ok: true, arrivals} or the refusal.
 */
async function loadLandingArrivals({ store, actor, year, month }) {
  if (!mayReadReports(actor)) {
    return REFUSAL;
  }
  const arrivals = await store.loadMovementsOfMonth('arrivals', reportMonthRange(year, month));
  return { ok: true, arrivals: viewsOf(arrivals, landingArrivalView) };
}

/**
 * The paid arrivals of the Zurich month the invoice recipients report
 * prints: {ok: true, arrivals} or the refusal.
 */
async function loadInvoiceArrivals({ store, actor, year, month }) {
  if (!mayReadReports(actor)) {
    return REFUSAL;
  }
  const arrivals = await store.loadMovementsOfMonth('arrivals', reportMonthRange(year, month));
  return { ok: true, arrivals: viewsOf(arrivals, invoiceArrivalView) };
}

module.exports = { generateAirstatCsv, loadLandingArrivals, loadInvoiceArrivals };
