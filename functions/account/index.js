'use strict';

// The own account of a web app session through the API instead of the
// database, so that the database rules can lock the nodes for clients:
// the session flags (/logins/<uid> and the read-access list), the own
// profile (/profiles/<uid>) and the list of the own passkeys
// (/webauthnCredentials/<uid>). Hexagonal, as functions/messages:
//   domain/       session flags, profile view, checks and changes, passkeys
//   application/  use cases
//   adapters/     Realtime Database stores (Admin SDK)
//   http/         Express routes of the app API

const { registerAccountRoutes } = require('./http/accountRoutes');

module.exports = { registerAccountRoutes };
