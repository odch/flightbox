import MovementReport from './MovementReport';
import LandingsReport from './LandingsReport';
import YearlySummaryReport from './YearlySummaryReport';
import InvoicesReport from './InvoicesReport'
import InvoicesExcelReport from './InvoicesExcelReport'

// Each report resolves with its download (or the CSV content) and rejects
// when its data or its build fails, so the saga can end the loading state.
export function airstat(year, month, options) {
  return new MovementReport(year, month, options).generate();
}

export function landings(year, month, options) {
  return new LandingsReport(year, month, options).generate();
}

export function yearlySummary(year, options) {
  return new YearlySummaryReport(year, options).generate();
}

export function invoices(year, month, options) {
  return new InvoicesReport(year, month, options).generate();
}

export function invoicesExcel(year, month, options) {
  return new InvoicesExcelReport(year, month, options).generate();
}
