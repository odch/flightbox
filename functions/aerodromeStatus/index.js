'use strict';

// The admin page of the aerodrome status reads the last changes and makes
// a new one through the API instead of the database, whose rules lock
// /status for clients. Hexagonal, as functions/settings:
//   domain/       the change, its checks and the stored history
//   application/  use cases
//   adapters/     Realtime Database stores (Admin SDK)
//   http/         Express routes of the app API

const { registerAerodromeStatusRoutes } = require('./http/aerodromeStatusRoutes');

module.exports = { registerAerodromeStatusRoutes };
