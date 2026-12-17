'use strict';

// The messages of the contact form, sent and read through the API instead
// of the database, whose rules lock /messages for clients. Hexagonal, as
// functions/settings:
//   domain/       the message, its checks and the stored list
//   application/  use cases
//   adapters/     Realtime Database store (Admin SDK)
//   http/         Express routes of the app API

const { registerMessageRoutes } = require('./http/messageRoutes');

module.exports = { registerMessageRoutes };
