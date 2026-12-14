'use strict';

// The API of the pilot app (odch/flightbox-app, app.flightbox.aero): what
// it needs to know about this instance, the pilot's profile here to take
// over, and the app's profile of the pilot to keep the one here the same.
// Hexagonal, as functions/movements:
//   domain/       pure views
//   application/  use cases
//   adapters/     Realtime Database store (Admin SDK)
//   http/         Express routes of the app API

const { registerPilotAppRoutes } = require('./http/pilotAppRoutes');

module.exports = { registerPilotAppRoutes };
