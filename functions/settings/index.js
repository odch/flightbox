'use strict';

// Settings the web app reads and admins change through the API instead of
// the database, whose rules lock their nodes for clients: the help text and
// the logins with read access. Hexagonal, as functions/movements:
//   domain/    pure checks
//   adapters/  Realtime Database store (Admin SDK)
//   http/      Express routes of the app API

const { registerSettingsRoutes } = require('./http/settingsRoutes');

module.exports = { registerSettingsRoutes };
