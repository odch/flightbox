'use strict';

// Movement detection: the upload of the detection job, the matching with
// the recorded movements and the operator check ("Abgleich"). The flat
// modules (model, config, match, ingest, recompute, actions, cleanup,
// triggers) are the detection backend; the operator check's reads and the
// gate of its actions follow the hexagonal layout:
//   domain/       pure rules: who may use the check, input, the answered
//                 views of a day and a row, pilot hints, link candidates
//   application/  the use cases and their ports
//   adapters/     Admin SDK reads (operator flag, detection day, movements)
//   http/         Express routes of the app API and the action gate
// functions/api/index.js registers both only where movementDetectionEnabled
// is set.

const { registerOperatorCheckRoutes } = require('./http/operatorCheckRoutes');
const { requireOperatorCheckForActions } = require('./http/actionGate');

module.exports = { registerOperatorCheckRoutes, requireOperatorCheckForActions };
