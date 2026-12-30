'use strict';

const logger = require('firebase-functions/logger');
const { requireAdmin } = require('../../api/http/appAuth');
const { asyncRoute } = require('../../api/http/asyncRoute');
const { ApiError, validationError } = require('../../api/http/errors');
const { jsonBody, isJsonObject, invalidBody } = require('../../api/http/jsonBody');
const { loggableUid } = require('../../api/sessionIdentity');
const { retentionDaysFromStore } = require('../domain/singleSettings');
const {
  PRIVACY_POLICY_NODE,
  PRIVACY_POLICY_URL_NODE,
  policyDetailsOf,
  policyFromStore,
  policyPageUrl,
  isPolicyPageLinked,
  missingRetentionPeriods,
} = require('../domain/privacyPolicy');

const POLICY_PATHS = ['/settings/privacy-policy', '/api/settings/privacy-policy'];
const POLICY_DETAILS_PATHS = POLICY_PATHS.map(path => `${path}/details`);

// The texts have at most a few thousand characters
const BODY_LIMIT_BYTES = 32 * 1024;

function sendJson(res, body) {
  res.set('Cache-Control', 'no-store');
  res.status(200).json(body);
}

async function loadRetention(store) {
  const [movements, messages, ppr] = await Promise.all([
    store.load('movementRetentionDays'),
    store.load('messageRetentionDays'),
    store.load('ppr/retentionDays'),
  ]);
  return {
    movements: retentionDaysFromStore(movements),
    messages: retentionDaysFromStore(messages),
    ppr: retentionDaysFromStore(ppr),
  };
}

async function loadPolicy(store, appUrl) {
  const [stored, url] = await Promise.all([
    store.load(PRIVACY_POLICY_NODE),
    store.load(PRIVACY_POLICY_URL_NODE),
  ]);
  const policy = policyFromStore(stored);
  return { policy, linked: policy !== null && isPolicyPageLinked(url, appUrl) };
}

function getPolicy(store, appUrl) {
  return asyncRoute(async (req, res) => {
    const { policy, linked } = await loadPolicy(store, appUrl);
    sendJson(res, { policy: linked ? { ...policy, retention: await loadRetention(store) } : null });
  });
}

function getPolicyDetails(store, appUrl) {
  return asyncRoute(async (req, res) => {
    const { policy, linked } = await loadPolicy(store, appUrl);
    sendJson(res, { policy, linked, url: policyPageUrl(appUrl) });
  });
}

function publishPolicy(store, { appUrl, pprEnabled, now }) {
  return asyncRoute(async (req, res) => {
    if (!isJsonObject(req.body)) {
      throw invalidBody('The body must be a JSON object');
    }
    const { details, validationErrors } = policyDetailsOf(req.body);
    if (validationErrors) {
      throw validationError(validationErrors);
    }
    // The page tells how long the data is kept: not without the periods
    const missing = missingRetentionPeriods(await loadRetention(store), { pprEnabled });
    if (missing.length > 0) {
      throw new ApiError('failed-precondition', 'Set the retention periods first', {
        reason: 'retention-required',
        missing,
      });
    }
    const policy = { ...details, publishedAt: new Date(now()).toISOString() };
    const url = policyPageUrl(appUrl);
    // Together: a link to a page without a policy would lead nowhere
    await store.saveAll({ [PRIVACY_POLICY_NODE]: policy, [PRIVACY_POLICY_URL_NODE]: url });
    logger.info('Privacy policy published', { requestId: req.requestId, uid: loggableUid(req.actor.uid) });
    sendJson(res, { policy, linked: true, url });
  });
}

/**
 * The privacy policy built by Flightbox (domain/privacyPolicy.js), also
 * under /api:
 * GET /settings/privacy-policy: {policy} for everybody, without a sign-in:
 * what the page #/privacy shows, with the current retention periods in days
 * ({movements, messages, ppr}); null unless it is published and the
 * aerodrome's link leads to it.
 * GET /settings/privacy-policy/details: {policy, linked, url} for admins:
 * the entries last published, also while an own link is set.
 * PUT /settings/privacy-policy with the entries: admins publish; the answer
 * is that of the details. Refused with `retention-required` (and the
 * `missing` ones) while a retention period is not set.
 * Only where the generated project config names the app's address.
 */
function registerPrivacyPolicyRoutes(app, { authenticate, requestId, store, appUrl, pprEnabled, now = Date.now }) {
  app.get(POLICY_PATHS, requestId, getPolicy(store, appUrl));
  app.get(POLICY_DETAILS_PATHS, requestId, authenticate, requireAdmin, getPolicyDetails(store, appUrl));
  app.put(POLICY_PATHS, requestId, authenticate, requireAdmin,
    jsonBody({ limit: BODY_LIMIT_BYTES }), publishPolicy(store, { appUrl, pprEnabled, now }));
}

module.exports = { registerPrivacyPolicyRoutes };
