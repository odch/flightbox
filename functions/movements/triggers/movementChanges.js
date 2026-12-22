'use strict';

const { onValueWritten } = require('firebase-functions/v2/database');
const { defineString } = require('firebase-functions/params');
const { createRtdbMovementChangeMarker } = require('../adapters/rtdbMovementChangeMarker');

// Bump the change marker of the web app's movement list
// (/movementChanges/version, adapters/rtdbMovementChangeMarker.js) on every
// write of a departure, an arrival or an association. The app polls the
// marker (GET /app/movements/version) instead of listening to the
// database, and reads its list again when it moved. Every write counts,
// also the write-backs of the fee, enrichment and association triggers:
// more refetches, never a missed change.

const RTDB_INSTANCE = defineString('RTDB_INSTANCE');
const RTDB_REGION = defineString('RTDB_REGION', { default: 'europe-west1' });

const instance = `{{ params.${RTDB_INSTANCE.name} }}`;
const region = `{{ params.${RTDB_REGION.name} }}`;

const marker = createRtdbMovementChangeMarker();

const bumpOn = ref => onValueWritten({ region, instance, ref }, () => marker.bump());

exports.movementChangesOnDepartureWrite = bumpOn('/departures/{movementId}');
exports.movementChangesOnArrivalWrite = bumpOn('/arrivals/{movementId}');
exports.movementChangesOnAssociationWrite = bumpOn('/movementAssociations/{collection}/{movementKey}');
