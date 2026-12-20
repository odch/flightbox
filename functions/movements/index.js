'use strict';

// The web app's movement writes, the movements of a period, one
// movement and its delete, the web app's movement list with its change
// marker and the frequent aerodromes, and, where centralLogin is set, the
// pilot app's counterpart check. Hexagonal:
//   domain/       pure rules (validation, ownership, lock, merge, match,
//                 full view, delete)
//   application/  the use cases and their ports
//   adapters/     Realtime Database repository (movement writes as the
//                 caller, every read and the deletes with the Admin
//                 SDK; the use cases decide what reaches the caller), the
//                 list's queries and change marker (Admin SDK) and the
//                 counterpart check's rate limiter
//   http/         Express routes of the app API
//   triggers/     bump the list's change marker on every movement write
//                 (exported by functions/index.js)
// functions/api/index.js registers all of them on every project
// (registerMovementRoutes); the counterpart check only where centralLogin
// is set. The payment routes keep /card-payments with the Admin
// SDK (adapters/rtdbCardPaymentStore.js); clients cannot reach the node.

const { registerMovementRoutes, registerMovementItemRoutes } = require('./http/movementRoutes');
const { registerMovementListRoutes } = require('./http/movementListRoutes');

const { registerArrivalPaymentRoutes } = require('./http/arrivalPaymentRoutes');

module.exports = { registerMovementRoutes, registerMovementItemRoutes, registerMovementListRoutes, registerArrivalPaymentRoutes };
