'use strict';

// The data of the admin area's reports through the API instead of the
// database. functions/reports/airstat is the engine of the airstat CSV, for
// the admins' export and the API-key report alike.
// Hexagonal, as functions/account:
//   domain/       access, query, field whitelists per report
//   application/  use cases
//   adapters/     the month's movements and the airstat engine on the Admin
//                 SDK database
//   http/         Express routes of the app API
//
// domain/, application/ and adapters/ require only each other and the
// engine (dependencyFree.spec.js): the app's parity specs load them without
// the function's packages.

const { registerReportDataRoutes } = require('./http/reportDataRoutes');

module.exports = { registerReportDataRoutes };
