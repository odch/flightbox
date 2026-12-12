'use strict';

// The API of the pilot app (odch/flightbox-app, app.flightbox.aero): what
// it needs to know about this instance. Hexagonal, as functions/movements:
//   domain/    pure views
//   http/      Express routes of the app API

const { registerPilotAppRoutes } = require('./http/pilotAppRoutes');

module.exports = { registerPilotAppRoutes };
