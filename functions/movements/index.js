'use strict';

// Movement writes through the API (flag movementWritesViaApi), the
// movements of a period, and, where centralLogin is set, the pilot app's
// counterpart check. Hexagonal:
//   domain/       pure rules (validation, ownership, lock, merge, match)
//   application/  the use cases and their ports
//   adapters/     Realtime Database repository (writes as the caller) and
//                 the counterpart check's rate limiter
//   http/         Express routes of the app API
// functions/api/index.js requires this module only when one of the two is
// set.

const { registerMovementRoutes } = require('./http/movementRoutes');

module.exports = { registerMovementRoutes };
