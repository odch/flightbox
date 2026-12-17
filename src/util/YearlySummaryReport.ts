import Download from './Download';
import {getIdToken} from './firebase';
import {loadAirstatCsv} from '../modules/reports/remote';
import {
  isCommercialFlightAirstatType,
  isHelicopterAirstatType,
  isInstructionFlightAirstatType,
  isPrivateFlightAirstatType
} from './flightTypes';

class YearlySummaryReport {

  year: number;
  options: any;
  delimiter: string;
  static header: string[];

  constructor(year, options) {
    this.year = year;
    this.options = options;
    this.delimiter = this.options.delimiter || ',';
  }

  async generate() {
    const data = await this.readMovementData();
    return this.build(data);
  }

  // The airstat CSVs of the twelve months, in calendar order, from the
  // server; without the internal columns and with the comma, at which
  // getMonthSummary reads the columns
  async readMovementData() {
    const token = await getIdToken();
    const months: Promise<string>[] = [];
    for (let month = 1; month <= 12; month++) {
      months.push(loadAirstatCsv(this.year, month, {internal: false, delimiter: ','}, token));
    }
    return Promise.all(months);
  }

  build(movementData) {
    const content = 'data:text/csv;charset=utf-8,' + this.buildContent(movementData);
    const filename = 'summary_' + this.year + '.csv';
    const download = new Download(filename, 'text/csv;charset=utf-8;', content);
    return download;
  }

  buildContent(months) {
    const csvRecords = months.map((movements, index) => this.getMonthSummary(index + 1, movements), this);
    csvRecords.unshift(YearlySummaryReport.header.join(this.delimiter));
    return csvRecords.join('\n');
  }

  getMonthSummary(monthNr, movements) {
    const summary = {
      Month: monthNr,

      ['RWY' + __CONF__.aerodrome.runways[0].name]: 0,
      ['RWY' + __CONF__.aerodrome.runways[1].name]: 0,

      PrivatePax: 0,
      PrivateLocal: 0,
      PrivateAway: 0,
      PrivateCircuits: 0,

      InstructionPax: 0,
      InstructionLocal: 0,
      InstructionAway: 0,
      InstructionCircuits: 0,

      CommercialPax: 0,
      CommercialLocal: 0,

      Helicopter:  0,

      Total: 0,
      TotalCircuits: 0,
    };

    const lines = movements.split('\n');

    for (let i = 1; i < lines.length; i++) {
      const line = lines[i];

      const columns = line.split(',');

      const movTrafficType = columns[1];
      const movFlightType = parseInt(columns[3]);
      const movLocation = columns[5];
      const movPax = parseInt(columns[6]);
      const movRwy = columns[9];

      let movCount = parseInt(columns[4]);
      let circuitsCount = 0;

      if (isPrivateFlightAirstatType(movFlightType)) {
        summary.PrivatePax += movPax;

        if (movTrafficType === 'V') {
          circuitsCount = movCount;
          movCount = 0;
          summary.PrivateCircuits += circuitsCount;
        } else {
          if (movCount > 1) {
            if (movTrafficType !== 'A') {
              throw "Unexpected traffic type: " + movTrafficType;
            }
            if (movCount % 2 !== 1) {
              throw "Unexpected mov count: " + movCount;
            }

            circuitsCount = movCount - 1;
            summary.PrivateCircuits += circuitsCount;
            movCount = 1;
          }

          if (movLocation === __CONF__.aerodrome.ICAO) {
            summary.PrivateLocal += movCount;
          } else {
            summary.PrivateAway += movCount;
          }
        }
      } else if (isInstructionFlightAirstatType(movFlightType)) {
        summary.InstructionPax += movPax;

        if (movTrafficType === 'V') {
          summary.InstructionCircuits += movCount;
        } else {
          if (movCount > 1) {
            if (movTrafficType !== 'A') {
              throw "Unexpected traffic type: " + movTrafficType;
            }
            if (movCount % 2 !== 1) {
              throw "Unexpected mov count: " + movCount;
            }

            circuitsCount = movCount - 1;
            summary.InstructionCircuits += circuitsCount;
            movCount = 1;
          }

          if (movLocation === __CONF__.aerodrome.ICAO) {
            summary.InstructionLocal += movCount;
          } else {
            summary.InstructionAway += movCount;
          }
        }
      } else if ((movFlightType as any) === isCommercialFlightAirstatType(movFlightType)) {
        summary.CommercialPax += movPax;

        if (movLocation === __CONF__.aerodrome.ICAO) {
          summary.CommercialLocal += movCount;
        } else {
          // commercial flight, but not local
        }
      } else {
        // other flight type
      }

      summary['RWY' + movRwy] += (movCount + circuitsCount);

      if (isHelicopterAirstatType(movFlightType)) {
        summary.Helicopter += (movCount + circuitsCount)
      }
    }

    summary.Total = summary['RWY' + __CONF__.aerodrome.runways[0].name] +
      summary['RWY' + __CONF__.aerodrome.runways[1].name];
    summary.TotalCircuits = summary.PrivateCircuits + summary.InstructionCircuits;

    return YearlySummaryReport.header
      .map(header => summary[header])
      .join(this.delimiter);
  }
}

YearlySummaryReport.header = [
  'Month',

  'RWY' + __CONF__.aerodrome.runways[0].name,
  'RWY' + __CONF__.aerodrome.runways[1].name,

  'PrivatePax',
  'PrivateLocal',
  'PrivateAway',
  'PrivateCircuits',

  'InstructionPax',
  'InstructionLocal',
  'InstructionAway',
  'InstructionCircuits',

  'CommercialPax',
  'CommercialLocal',

  'Helicopter',

  'Total',
  'TotalCircuits',
];

export default YearlySummaryReport;
