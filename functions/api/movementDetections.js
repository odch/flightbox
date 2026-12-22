'use strict';

const { getDatabase } = require('firebase-admin/database');
const logger = require('firebase-functions/logger');
const { getDetectionConfig } = require('../movementDetections/config');
const { IngestValidationError, parseIngestRequest, ingestDay } = require('../movementDetections/ingest');
const { ActionError, parseActionRequest, applyAction } = require('../movementDetections/actions');
const { byOf } = require('../movementDetections/model');
const { noStore } = require('./http/noStore');
const { loggableUid } = require('./sessionIdentity');

// Movement detection API (registered only when the tenant enables
// movementDetectionEnabled, see api/index.js):
// - PUT  <path>/<date>/<adsb|ogn>: upload of the GitHub job (service token,
//   see api/serviceTokenAuth.js) or an admin;
// - POST <path>/<date>/actions: operator actions of the admins with the
//   operator check (movementDetectionVisible), checked by `actionGate`
//   (functions/movementDetections/http/actionGate.js) after `adminAuth`.
//   Every answer of it, the refusals of both included, is not cacheable.
const INGEST_PATHS = ['/v1/movement-detections/:date/:source', '/api/v1/movement-detections/:date/:source'];
const ACTION_PATHS = ['/v1/movement-detections/:date/actions', '/api/v1/movement-detections/:date/actions'];

const notFound = res => res.status(404).send({ error: 'not_found' });

function registerMovementDetectionRoutes(app, projectConfig, {
  ingestAuth, adminAuth, actionGate, db = getDatabase, now = Date.now,
}) {
  if (typeof actionGate !== 'function') {
    throw new TypeError('actionGate is required');
  }
  // The action path is registered first: /:date/actions must not be read as
  // a source named "actions" (PUT and POST differ anyway).
  app.post(ACTION_PATHS, noStore, adminAuth, actionGate, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!getDetectionConfig(projectConfig)) {
      return notFound(res);
    }
    let request;
    try {
      request = parseActionRequest(req.params, req.body);
    } catch (e) {
      return res.status(e.status || 400).send({ error: e.error || 'invalid_request', field: e.field, message: e.message });
    }
    try {
      const result = await applyAction(db(), {
        date: request.date,
        request,
        user: byOf(req),
        now: now(),
        projectConfig,
      });
      logger.info('Movement detection action', {
        uid: loggableUid(req.fbUserId), date: request.date, action: request.action, detections: result.detectionIds.length,
      });
      return res.status(200).send(result);
    } catch (e) {
      if (e instanceof ActionError) {
        return res.status(e.status).send(e.status === 400
          ? { error: e.error, field: e.field, message: e.message }
          : { error: e.error, message: e.message });
      }
      logger.error(`Movement detection action failed: ${e.message}`);
      return res.status(500).send({ error: 'internal_error' });
    }
  });

  app.put(INGEST_PATHS, ingestAuth, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const cfg = getDetectionConfig(projectConfig);
    if (!cfg) {
      return notFound(res);
    }
    const started = now();
    let movementRetentionDays;
    try {
      movementRetentionDays = (await db().ref('/settings/movementRetentionDays').once('value')).val();
    } catch (e) {
      logger.error(`Movement detection ingest failed: ${e.message}`);
      return res.status(500).send({ error: 'internal_error' });
    }
    let request;
    try {
      request = parseIngestRequest(req.params, req.body, projectConfig, started, { movementRetentionDays });
    } catch (e) {
      if (e instanceof IngestValidationError) {
        return res.status(400).send({ error: 'invalid_request', field: e.field, message: e.message });
      }
      logger.error(`Movement detection ingest validation failed: ${e.message}`);
      return res.status(500).send({ error: 'internal_error' });
    }
    const caller = req.serviceCaller ? { job: req.serviceCaller } : { uid: req.fbUserId };
    try {
      const result = await ingestDay(db(), { request, projectConfig, caller, now: started });
      const { summary, ...counts } = result;
      const loggedCaller = caller.uid === undefined ? caller : { uid: loggableUid(caller.uid) };
      logger.info('Movement detections ingested', { ...loggedCaller, ...counts, ms: now() - started });
      // The job (public logs) never gets Flightbox movement counts.
      return res.status(200).send(req.serviceCaller || summary === undefined ? counts : { ...counts, summary });
    } catch (e) {
      logger.error(`Movement detection ingest failed: ${e.message}`);
      return res.status(500).send({ error: 'internal_error' });
    }
  });
}

module.exports = { INGEST_PATHS, ACTION_PATHS, registerMovementDetectionRoutes };
