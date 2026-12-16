'use strict';

// The invoice recipients («Rechnungsempfänger») admins keep, stored as a
// list of {name, emails} at /settings/invoiceRecipients: a pilot whose
// address is on a recipient's list may have landing fees invoiced to it
// (functions/api/fetchUserInvoiceRecipients.js); the arrival then names
// the recipient (paymentMethod.invoiceRecipientName, at most 200
// characters, functions/movements/domain/validateMovement.js).

const MAX_NAME_LENGTH = 200;
const MAX_EMAIL_LENGTH = 254;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// Control characters have no place in a name shown in lists and exports
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

// Few enough to show on one page
const MAX_RECIPIENTS = 100;
const MAX_EMAILS_PER_RECIPIENT = 100;

// Stable, machine-readable reasons ({field, reason}). API clients may branch
// on them, so existing values must not change.
const REASONS = Object.freeze({
  INVALID: 'invalid',
});

const invalid = field => ({ validationErrors: [{ field, reason: REASONS.INVALID }] });

/** The trimmed name: {name} or {validationErrors}. */
function recipientNameOf(value) {
  const name = typeof value === 'string' ? value.trim() : '';
  return name !== '' && name.length <= MAX_NAME_LENGTH && !CONTROL_CHARACTERS.test(name)
    ? { name }
    : invalid('name');
}

/** The trimmed, lower-cased address: {email} or {validationErrors}. */
function recipientEmailOf(value) {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return email.length <= MAX_EMAIL_LENGTH && EMAIL_PATTERN.test(email)
    ? { email }
    : invalid('email');
}

// An array, or an object for a sparse one (as the database returns it)
const entriesOf = value => {
  if (Array.isArray(value)) {
    return value;
  }
  return value && typeof value === 'object' ? Object.values(value) : [];
};

/**
 * The stored list as [{name, emails}] in its order, without entries of
 * another shape; addresses as stored (strings only, unique).
 */
function recipientsFromStore(stored) {
  const seen = new Set();
  return entriesOf(stored)
    .filter(entry => entry && typeof entry === 'object' && typeof entry.name === 'string')
    .filter(entry => !seen.has(entry.name) && seen.add(entry.name))
    .map(entry => ({
      name: entry.name,
      emails: Array.from(new Set(entriesOf(entry.emails).filter(email => typeof email === 'string'))),
    }));
}

// The list as it is stored: without empty address lists, as the app wrote it
const toStore = recipients => recipients.map(({ name, emails }) => (emails.length > 0 ? { name, emails } : { name }));

// Changes, total on whatever is stored (they run in a transaction, which
// may first see a stale or empty value): a change that cannot apply, e.g.
// an address for a recipient that does not exist or beyond a limit, leaves
// the list as it is, and the caller then finds the outcome missing.
function withRecipient(stored, name) {
  const recipients = recipientsFromStore(stored);
  if (recipients.some(recipient => recipient.name === name) || recipients.length >= MAX_RECIPIENTS) {
    return toStore(recipients);
  }
  return toStore([...recipients, { name, emails: [] }]);
}

function withoutRecipient(stored, name) {
  return toStore(recipientsFromStore(stored).filter(recipient => recipient.name !== name));
}

// Addresses stored by earlier versions may not be lower-cased
const sameEmail = (stored, email) => stored.toLowerCase() === email;

function withRecipientEmail(stored, name, email) {
  return toStore(recipientsFromStore(stored).map(recipient => (
    recipient.name === name && !recipient.emails.some(existing => sameEmail(existing, email))
      && recipient.emails.length < MAX_EMAILS_PER_RECIPIENT
      ? { ...recipient, emails: [...recipient.emails, email] }
      : recipient
  )));
}

function withoutRecipientEmail(stored, name, email) {
  return toStore(recipientsFromStore(stored).map(recipient => (
    recipient.name === name
      ? { ...recipient, emails: recipient.emails.filter(existing => !sameEmail(existing, email)) }
      : recipient
  )));
}

module.exports = {
  sameEmail,
  MAX_RECIPIENTS,
  MAX_EMAILS_PER_RECIPIENT,
  REASONS,
  recipientNameOf,
  recipientEmailOf,
  recipientsFromStore,
  withRecipient,
  withoutRecipient,
  withRecipientEmail,
  withoutRecipientEmail,
};
