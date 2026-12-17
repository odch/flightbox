'use strict';

const { generateAirstatReport } = require('../airstat');

// The airstat CSV of the engine (../airstat) on the Admin SDK database. `db`
// returns the database (getDatabase in production) and is called for each
// report, never at creation; required, so this file loads no package.
// `config` is the project config the engine reads (aerodrome,
// memberManagement); the engine checks it and the request before reading.
function createEngineAirstatReports({ db, config } = {}) {
  if (typeof db !== 'function') {
    throw new TypeError('db must be a function that returns the database');
  }
  return {
    // {csv, fileName, rowCount} of the month; rejects with the engine's
    // errors (an AirstatDataError lists the movements it cannot render).
    async generate({ year, month, internal, delimiter }) {
      const { csv, fileName, rowCount } = await generateAirstatReport(db(), config, {
        year, month, internal, delimiter,
      });
      return { csv, fileName, rowCount };
    },
  };
}

module.exports = { createEngineAirstatReports };
