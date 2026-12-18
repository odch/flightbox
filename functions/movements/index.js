'use strict';

// Movement writes through the API (flag movementWritesViaApi), the
// movements of a period, one movement and its delete, the web app's
// movement list with its change marker and the frequent aerodromes, and,
// where centralLogin is set, the pilot app's counterpart check. Hexagonal:
//   domain/       pure rules (validation, ownership, lock, merge, match,
//                 full view, delete)
//   application/  the use cases and their ports
//   adapters/     Realtime Database repository (writes as the caller, the
//                 server's reads and deletes with the Admin SDK), the
//                 list's queries and change marker (Admin SDK) and the
//                 counterpart check's rate limiter
//   http/         Express routes of the app API
//   triggers/     bump the list's change marker on every movement write
//                 (exported by functions/index.js)
// functions/api/index.js registers the item routes (with the list) and the
// landing fee payment routes on every project and the rest only when one
// of the two is set. The payment routes keep /card-payments with the Admin
// SDK (adapters/rtdbCardPaymentStore.js); clients cannot reach the node.

const { registerMovementRoutes, registerMovementItemRoutes } = require('./http/movementRoutes');
const { registerMovementListRoutes } = require('./http/movementListRoutes');

const { registerArrivalPaymentRoutes } = require('./http/arrivalPaymentRoutes');

module.exports = { registerMovementRoutes, registerMovementItemRoutes, registerMovementListRoutes, registerArrivalPaymentRoutes };
