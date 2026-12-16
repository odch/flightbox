'use strict';

const logger = require('firebase-functions/logger');
const { requireAdmin } = require('../../api/http/appAuth');
const { asyncRoute } = require('../../api/http/asyncRoute');
const { ApiError, validationError } = require('../../api/http/errors');
const { selfDeclarationEmailOf } = require('../domain/selfDeclarationEmails');
const { recipientNameOf, recipientEmailOf } = require('../domain/invoiceRecipients');
const lists = require('../application/changeSettingLists');

const withApi = path => [path, `/api${path}`];

const EMAILS_PATHS = withApi('/settings/customs-self-declaration-emails');
const EMAIL_PATHS = withApi('/settings/customs-self-declaration-emails/:email');
const RECIPIENTS_PATHS = withApi('/settings/invoice-recipients');
const RECIPIENT_PATHS = withApi('/settings/invoice-recipients/:name');
const RECIPIENT_EMAIL_PATHS = withApi('/settings/invoice-recipients/:name/emails/:email');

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

// Runs the use case and answers the list ({emails} or {recipients}).
// Changes are logged without names and addresses.
function listRoute(field, useCase, paramsOf = () => ({}), logMessage = null) {
  return store => asyncRoute(async (req, res) => {
    const result = await useCase({ store, ...paramsOf(req) });
    if (!result.ok) {
      throw new ApiError(result.code, MESSAGES[result.reason], { reason: result.reason });
    }
    if (logMessage) {
      logger.info(logMessage, { requestId: req.requestId, uid: req.actor.uid });
    }
    res.set('Cache-Control', 'no-store');
    res.status(200).json({ [field]: result[field] });
  });
}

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
];

/**
 * For admins only (after `authenticate`, appAuth of api/http/appAuth.js):
 * the lists among the settings, each change answering the list after it.
 * GET /settings/customs-self-declaration-emails (also under /api): {emails}
 * PUT|DELETE /settings/customs-self-declaration-emails/<address>
 * GET /settings/invoice-recipients: {recipients: [{name, emails}]}
 * PUT|DELETE /settings/invoice-recipients/<name>
 * PUT|DELETE /settings/invoice-recipients/<name>/emails/<address>
 * Names and addresses are URL-encoded in the path. Changes may be
 * repeated. Errors in the envelope of functions/api/http/errors.js, e.g.
 * 404 recipient-not-found or 409 too-many-entries.
 */
function registerSettingListRoutes(app, { authenticate, requestId, store }) {
  for (const [method, paths, route] of ROUTES) {
    app[method](paths, requestId, authenticate, requireAdmin, route(store));
  }
}

module.exports = { registerSettingListRoutes };
