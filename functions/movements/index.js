'use strict';

// Movement writes through the API (flag movementWritesViaApi), the
// movements of a period, one movement and its delete, and, where
// centralLogin is set, the pilot app's counterpart check. Hexagonal:
//   domain/       pure rules (validation, ownership, lock, merge, match,
//                 full view, delete)
//   application/  the use cases and their ports
//   adapters/     Realtime Database repository (writes as the caller, the
//                 server's reads and deletes with the Admin SDK) and the
//                 counterpart check's rate limiter
//   http/         Express routes of the app API
// functions/api/index.js registers the item routes on every project and
// the rest only when one of the two is set.

const { registerMovementRoutes, registerMovementItemRoutes } = require('./http/movementRoutes');

module.exports = { registerMovementRoutes, registerMovementItemRoutes };
