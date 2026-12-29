'use strict';

const { privacyPolicyUrlOf } = require('../../pilotApp/domain/appConfig');

// The privacy policy the web app builds for the aerodrome: admins enter
// what Flightbox cannot know (who runs the aerodrome, whom to write to),
// check the preview and publish. The page itself is #/privacy of the web
// app (src/components/PrivacyPolicy), whose text follows the project's
// configuration and the retention periods of the settings.
//
// Stored at /settings/privacyPolicy: {operator, address, email, customs,
// additions, textVersion, publishedAt}. Publishing also makes the page the
// aerodrome's link (/settings/privacyPolicyUrl), the one link the login
// page, the footer and the pilot app show. An own link set there later
// replaces the page, which is then no longer answered to visitors; the
// entries are kept.
// Pure.

const PRIVACY_POLICY_NODE = 'privacyPolicy';
const PRIVACY_POLICY_URL_NODE = 'privacyPolicyUrl';

// The app's router keeps its paths in the fragment (src/history.ts)
const PRIVACY_POLICY_PATH = '/#/privacy';

// The admin form has the same limits
// (src/components/PrivacyPolicyForm/validatePrivacyPolicy.ts)
const MAX_LENGTHS = Object.freeze({
  operator: 200,
  address: 300,
  email: 254,
  additions: 3000,
});

// Stable, machine-readable reasons ({field, reason}). API clients may branch
// on them, so existing values must not change.
const REASONS = Object.freeze({
  REQUIRED: 'required',
  INVALID: 'invalid',
  TOO_LONG: 'too-long',
});

// Good enough for a contact address that an admin checks in the preview
const EMAIL = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>".]+$/;

const normalized = value => value.replace(/\r\n?/g, '\n').trim();

function textOf(body, field, { required }) {
  const value = body[field];
  if (value === undefined || value === null || (typeof value === 'string' && normalized(value) === '')) {
    return required ? { reason: REASONS.REQUIRED } : { value: null };
  }
  if (typeof value !== 'string') {
    return { reason: REASONS.INVALID };
  }
  const text = normalized(value);
  return text.length > MAX_LENGTHS[field] ? { reason: REASONS.TOO_LONG } : { value: text };
}

function emailOf(body) {
  const result = textOf(body, 'email', { required: true });
  return result.reason || EMAIL.test(result.value) ? result : { reason: REASONS.INVALID };
}

const customsOf = body => (typeof body.customs === 'boolean' ? { value: body.customs } : { reason: REASONS.INVALID });

const isTextVersion = value => Number.isInteger(value) && value >= 1;
const textVersionOf = body => (isTextVersion(body.textVersion)
  ? { value: body.textVersion }
  : { reason: REASONS.INVALID });

/**
 * The entries of a PUT body, trimmed: {details} or
 * {validationErrors: [{field, reason}]} with every invalid field.
 * `textVersion` is the version of the standard text the admin checked in
 * the preview: visitors get that one until an admin publishes a newer one.
 */
function policyDetailsOf(body) {
  const results = {
    operator: textOf(body, 'operator', { required: true }),
    address: textOf(body, 'address', { required: true }),
    email: emailOf(body),
    customs: customsOf(body),
    additions: textOf(body, 'additions', { required: false }),
    textVersion: textVersionOf(body),
  };
  const validationErrors = Object.keys(results)
    .filter(field => results[field].reason)
    .map(field => ({ field, reason: results[field].reason }));
  if (validationErrors.length > 0) {
    return { validationErrors };
  }
  return {
    details: Object.fromEntries(Object.keys(results).map(field => [field, results[field].value])),
  };
}

/**
 * The published policy as stored, null if there is none or an entry it
 * needs is missing (e.g. after a change in the console).
 */
function policyFromStore(stored) {
  if (stored === null || typeof stored !== 'object' || Array.isArray(stored)) {
    return null;
  }
  const { details } = policyDetailsOf({ ...stored, customs: stored.customs === true });
  if (!details || typeof stored.publishedAt !== 'string' || Number.isNaN(Date.parse(stored.publishedAt))) {
    return null;
  }
  return { ...details, publishedAt: stored.publishedAt };
}

/** The address of the page, for the app served from `appUrl` (an origin) */
const policyPageUrl = appUrl => `${appUrl}${PRIVACY_POLICY_PATH}`;

/** Whether the aerodrome's link leads to the page, not to its own policy */
const isPolicyPageLinked = (storedUrl, appUrl) => privacyPolicyUrlOf(storedUrl) === policyPageUrl(appUrl);

/** The retention periods without which nothing is ever deleted */
function missingRetentionPeriods({ movements, messages, ppr }, { pprEnabled }) {
  return [
    ...(movements === null ? ['movements'] : []),
    ...(messages === null ? ['messages'] : []),
    ...(pprEnabled && ppr === null ? ['ppr'] : []),
  ];
}

module.exports = {
  PRIVACY_POLICY_NODE,
  PRIVACY_POLICY_URL_NODE,
  MAX_LENGTHS,
  REASONS,
  policyDetailsOf,
  policyFromStore,
  policyPageUrl,
  isPolicyPageLinked,
  missingRetentionPeriods,
};
