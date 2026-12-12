'use strict';

// The API of the pilot app (odch/flightbox-app, app.flightbox.aero): what
// it needs to know about this instance, and the pilot's profile here to take
// over. Hexagonal, as functions/movements:
//   domain/       pure views
//   application/  use cases
//   adapters/     Realtime Database store (Admin SDK)
//   http/         Express routes of the app API

const { registerPilotAppRoutes } = require('./http/pilotAppRoutes');

module.exports = { registerPilotAppRoutes };
