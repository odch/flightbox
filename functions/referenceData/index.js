'use strict';

// The registers the web app reads through the API instead of the database,
// whose rules lock their nodes for clients: the aircraft register
// (/aircrafts) and the aerodromes (/aerodromes). Hexagonal, as
// functions/settings:
//   domain/       the registers as the app sees them
//   application/  use cases
//   adapters/     Realtime Database store (Admin SDK) and its cache
//   http/         Express routes of the app API

const { registerReferenceDataRoutes } = require('./http/referenceDataRoutes');

module.exports = { registerReferenceDataRoutes };
