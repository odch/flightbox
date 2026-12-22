'use strict';

const logger = require('firebase-functions/logger');
const { requireAdmin } = require('../../api/http/appAuth');
const { asyncRoute } = require('../../api/http/asyncRoute');
const { ApiError, validationError } = require('../../api/http/errors');
const { selfDeclarationEmailOf } = require('../domain/selfDeclarationEmails');
const { recipientNameOf, recipientEmailOf } = require('../domain/invoiceRecipients');
const { registrationOf, storedRegistrationOf } = require('../domain/aircraftLists');
const lists = require('../application/changeSettingLists');
const { loggableUid } = require('../../api/sessionIdentity');

const withApi = path => [path, `/api${path}`];

const EMAILS_PATHS = withApi('/settings/customs-self-declaration-emails');
const EMAIL_PATHS = withApi('/settings/customs-self-declaration-emails/:email');
const RECIPIENTS_PATHS = withApi('/settings/invoice-recipients');
const RECIPIENT_PATHS = withApi('/settings/invoice-recipients/:name');
const RECIPIENT_EMAIL_PATHS = withApi('/settings/invoice-recipients/:name/emails/:email');

// The aircraft lists by their name in the path
const AIRCRAFT_LISTS = Object.freeze({
  'club-aircraft': 'club',
  'home-base-aircraft': 'homeBase',
});

const MESSAGES = Object.freeze({
  [lists.REASONS.TOO_MANY_ENTRIES]: 'The list is full',
  [lists.REASONS.RECIPIENT_NOT_FOUND]: 'No invoice recipient of that name',
});

// A path parameter (decoded by Express) checked by the domain
function paramOf(check, value, key) {
  const result = check(value);
  if (result.validationErrors) {
    throw validationError(result.validationErrors);
  }
  return result[key];
}

const emailParam = req => paramOf(selfDeclarationEmailOf, req.params.email, 'email');
const recipientNameParam = req => paramOf(recipientNameOf, req.params.name, 'name');
const recipientEmailParam = req => paramOf(recipientEmailOf, req.params.email, 'email');
const registrationParam = req => paramOf(registrationOf, req.params.registration, 'registration');
const storedRegistrationParam = req => paramOf(storedRegistrationOf, req.params.registration, 'registration');

// Runs the use case and answers the list ({emails}, {recipients} or
// {registrations}). Changes are logged without names and addresses;
// `logFields` adds what may be logged (the aircraft list and registration).
function listRoute(field, useCase, paramsOf = () => ({}), logMessage = null, logFields = () => ({})) {
  return store => asyncRoute(async (req, res) => {
    const params = paramsOf(req);
    const result = await useCase({ store, ...params });
    if (!result.ok) {
      throw new ApiError(result.code, MESSAGES[result.reason], { reason: result.reason });
    }
    if (logMessage) {
      logger.info(logMessage, { requestId: req.requestId, uid: loggableUid(req.actor.uid), ...logFields(params) });
    }
    res.set('Cache-Control', 'no-store');
    res.status(200).json({ [field]: result[field] });
  });
}

// Who may call a route: admins, or every signed-in user (guest and kiosk
// sessions included), as the database rules allowed before the lists
// moved to the API
const ACCESS = Object.freeze({ ADMINS: 'admins', SIGNED_IN: 'signed-in' });

const aircraftLogFields = ({ list, registration }) => ({ list, registration });

const aircraftListRoutes = ([name, list]) => [
  ['get', withApi(`/settings/${name}`), listRoute('registrations', lists.loadAircraftList,
    () => ({ list })), ACCESS.SIGNED_IN],
  ['put', withApi(`/settings/${name}/:registration`), listRoute('registrations', lists.addAircraft,
    req => ({ list, registration: registrationParam(req) }), 'Aircraft added to a list', aircraftLogFields)],
  ['delete', withApi(`/settings/${name}/:registration`), listRoute('registrations', lists.removeAircraft,
    req => ({ list, registration: storedRegistrationParam(req) }), 'Aircraft removed from a list', aircraftLogFields)],
];

const ROUTES = [
  ['get', EMAILS_PATHS, listRoute('emails', lists.loadSelfDeclarationEmails)],
  ['put', EMAIL_PATHS, listRoute('emails', lists.addSelfDeclarationEmail,
    req => ({ email: emailParam(req) }), 'Self-declaration e-mail added')],
  ['delete', EMAIL_PATHS, listRoute('emails', lists.removeSelfDeclarationEmail,
    req => ({ email: emailParam(req) }), 'Self-declaration e-mail removed')],
  ['get', RECIPIENTS_PATHS, listRoute('recipients', lists.loadInvoiceRecipients)],
  ['put', RECIPIENT_PATHS, listRoute('recipients', lists.addInvoiceRecipient,
    req => ({ name: recipientNameParam(req) }), 'Invoice recipient added')],
  ['delete', RECIPIENT_PATHS, listRoute('recipients', lists.removeInvoiceRecipient,
    req => ({ name: recipientNameParam(req) }), 'Invoice recipient removed')],
  ['put', RECIPIENT_EMAIL_PATHS, listRoute('recipients', lists.addInvoiceRecipientEmail,
    req => ({ name: recipientNameParam(req), email: recipientEmailParam(req) }), 'Invoice recipient e-mail added')],
  ['delete', RECIPIENT_EMAIL_PATHS, listRoute('recipients', lists.removeInvoiceRecipientEmail,
    req => ({ name: recipientNameParam(req), email: recipientEmailParam(req) }), 'Invoice recipient e-mail removed')],
  ...Object.entries(AIRCRAFT_LISTS).flatMap(aircraftListRoutes),
];

/**
 * The lists among the settings (after `authenticate`, appAuth of
 * api/http/appAuth.js), each change answering the list after it. For
 * admins only:
 * GET /settings/customs-self-declaration-emails (also under /api): {emails}
 * PUT|DELETE /settings/customs-self-declaration-emails/<address>
 * GET /settings/invoice-recipients: {recipients: [{name, emails}]}
 * PUT|DELETE /settings/invoice-recipients/<name>
 * PUT|DELETE /settings/invoice-recipients/<name>/emails/<address>
 * PUT|DELETE /settings/club-aircraft/<registration> (and home-base-aircraft)
 * For every signed-in user:
 * GET /settings/club-aircraft (and home-base-aircraft): {registrations}
 * Names and addresses are URL-encoded in the path. Changes may be
 * repeated. Errors in the envelope of functions/api/http/errors.js, e.g.
 * 404 recipient-not-found or 409 too-many-entries.
 */
function registerSettingListRoutes(app, { authenticate, requestId, store }) {
  for (const [method, paths, route, access = ACCESS.ADMINS] of ROUTES) {
    const callers = access === ACCESS.SIGNED_IN ? [authenticate] : [authenticate, requireAdmin];
    app[method](paths, requestId, ...callers, route(store));
  }
}

module.exports = { registerSettingListRoutes };
