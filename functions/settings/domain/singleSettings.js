'use strict';

const { privacyPolicyUrlOf } = require('../../pilotApp/domain/appConfig');

// The settings with one value each that the web app reads and admins
// change through the API (GET and PUT /settings/<name>, {value}), stored
// at /settings/<node>. The database rules lock these nodes for clients;
// functions and triggers keep reading them where they are.
//
// `read`: who may read the value. Public ones show before the sign-in
// (the footer's privacy link, the status banner of the start page); the
// lock date is needed by every signed-in session, guest and kiosk
// included; the rest only in the admin area.
// `fromStore`: the stored value as the app gets it (null when unset or
// not of the expected shape, e.g. after a change in the console).
// `inputOf`: the value of a PUT, {value} or {validationErrors}; settings
// without it are read only (written by the functions).

const READERS = Object.freeze({
  PUBLIC: 'public',
  SIGNED_IN: 'signed-in',
  ADMIN: 'admin',
});

// Stable, machine-readable reasons ({field, reason}). API clients may branch
// on them, so existing values must not change.
const REASONS = Object.freeze({
  REQUIRED: 'required',
  INVALID: 'invalid',
});

// Retention periods in days: at least one, at most a century
const MAX_RETENTION_DAYS = 36500;

// A lock date is a time in ms since the epoch (the day the admin picked,
// see src/components/LockMovementsForm), up to the year 9999
const MAX_TIMESTAMP = 253402300799999;

const invalid = (reason = REASONS.INVALID) => ({ validationErrors: [{ field: 'value', reason }] });

const isTimestamp = value => Number.isInteger(value) && value >= 0 && value <= MAX_TIMESTAMP;
const isRetentionDays = value => Number.isInteger(value) && value >= 1 && value <= MAX_RETENTION_DAYS;

function lockDateOf(value) {
  if (value === null) {
    return { value: null };
  }
  return isTimestamp(value) ? { value } : invalid();
}

// An empty address removes the link
function privacyPolicyUrlInputOf(value) {
  if (value === null || (typeof value === 'string' && value.trim() === '')) {
    return { value: null };
  }
  const url = privacyPolicyUrlOf(value);
  return url === null ? invalid() : { value: url };
}

function booleanOf(value) {
  return typeof value === 'boolean' ? { value } : invalid();
}

function retentionDaysOf(value) {
  if (value === null) {
    return { value: null };
  }
  return isRetentionDays(value) ? { value } : invalid();
}

const timestampFromStore = stored => (isTimestamp(stored) ? stored : null);
// Values above the limit were allowed by the rules before; they still count
const retentionDaysFromStore = stored => (Number.isInteger(stored) && stored >= 1 ? stored : null);
const stringFromStore = stored => (typeof stored === 'string' && stored !== '' ? stored : null);
const objectFromStore = stored => (stored !== null && typeof stored === 'object' && !Array.isArray(stored) ? stored : null);

const SINGLE_SETTINGS = Object.freeze([
  {
    name: 'lock-date',
    node: 'lockDate',
    read: READERS.SIGNED_IN,
    fromStore: timestampFromStore,
    inputOf: lockDateOf,
  },
  {
    name: 'privacy-policy-url',
    node: 'privacyPolicyUrl',
    read: READERS.PUBLIC,
    fromStore: privacyPolicyUrlOf,
    inputOf: privacyPolicyUrlInputOf,
  },
  {
    name: 'aerodrome-status-banner',
    node: 'aerodromeStatusBannerEnabled',
    read: READERS.PUBLIC,
    fromStore: stored => stored === true,
    inputOf: booleanOf,
  },
  {
    name: 'movement-retention-days',
    node: 'movementRetentionDays',
    read: READERS.ADMIN,
    fromStore: retentionDaysFromStore,
    inputOf: retentionDaysOf,
  },
  {
    name: 'message-retention-days',
    node: 'messageRetentionDays',
    read: READERS.ADMIN,
    fromStore: retentionDaysFromStore,
    inputOf: retentionDaysOf,
  },
  // Written by functions/customs/syncToCustoms.js
  {
    name: 'customs-sync-status',
    node: 'customsSyncStatus',
    read: READERS.ADMIN,
    fromStore: objectFromStore,
  },
  // The secrets of the guest and kiosk links, written by the functions
  // that rotate them (functions/auth)
  {
    name: 'guest-access-token',
    node: 'guestAccessToken',
    read: READERS.ADMIN,
    fromStore: stringFromStore,
  },
  {
    name: 'kiosk-access-token',
    node: 'kioskAccessToken',
    read: READERS.ADMIN,
    fromStore: stringFromStore,
  },
].map(Object.freeze));

/**
 * The value of a PUT body {value} for the setting: {value} or
 * {validationErrors: [{field, reason}]}.
 */
function settingValueOf(setting, body) {
  if (!Object.prototype.hasOwnProperty.call(body, 'value')) {
    return invalid(REASONS.REQUIRED);
  }
  return setting.inputOf(body.value);
}

module.exports = {
  READERS,
  REASONS,
  MAX_RETENTION_DAYS,
  SINGLE_SETTINGS,
  settingValueOf,
  retentionDaysFromStore,
};
