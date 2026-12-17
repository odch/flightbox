import {getIdToken} from './firebase';
import {loadAirstatCsv} from '../modules/reports/remote';
import Download from './Download';
import moment from 'moment';

// The airstat (BAZL) CSV of a month. The server builds it (functions/
// reports/airstat, GET /api/reports/airstat); the report asks for it with
// the admin's ID token and starts its download.
class MovementReport {

  year: number;
  month: number;
  startDate: string;
  options: any;

  // `options`: internal (the internal columns, only for true) and delimiter
  // (',' or ';', the comma by default)
  constructor(year, month, options = {}) {
    this.year = year;
    this.month = month;
    this.startDate = year + '-' + (month < 10 ? '0' + month : month) + '-01';
    this.options = options;
  }

  async generate() {
    const token = await getIdToken();
    const csv = await loadAirstatCsv(this.year, this.month, {
      internal: this.options.internal === true,
      delimiter: this.options.delimiter || ',',
    }, token);
    return new Download(this.getFileName(), 'text/csv;charset=utf-8;', 'data:text/csv;charset=utf-8,' + csv);
  }

  getFileName() {
    let fileName = 'ARP_' + __CONF__.aerodrome.ICAO + '_' + moment(this.startDate).format('MMYYYY');
    if (this.options.internal === true) {
      fileName += '_internal';
    }
    fileName += '.csv';
    return fileName;
  }
}

export default MovementReport;
