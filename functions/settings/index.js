'use strict';

// Settings the web app reads and admins change through the API instead of
// the database, whose rules lock their nodes for clients: the help text,
// the logins with read access, the settings with one value (lock date,
// privacy policy, retention periods, status banner, customs sync status,
// guest and kiosk links) and the lists of invoice recipients and customs
// self-declaration addresses. Hexagonal, as functions/movements:
//   domain/       pure checks and changes
//   application/  use cases of the lists
//   adapters/     Realtime Database stores (Admin SDK)
//   http/         Express routes of the app API

const { registerSettingsRoutes } = require('./http/settingsRoutes');

module.exports = { registerSettingsRoutes };
