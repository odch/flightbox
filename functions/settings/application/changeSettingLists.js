'use strict';

const {
  emailsFromStore,
  withEmail,
  withoutEmail,
} = require('../domain/selfDeclarationEmails');
const {
  recipientsFromStore,
  sameEmail,
  withRecipient,
  withoutRecipient,
  withRecipientEmail,
  withoutRecipientEmail,
} = require('../domain/invoiceRecipients');
const {
  registrationsFromStore,
  withRegistration,
  withoutRegistration,
} = require('../domain/aircraftLists');

// Use cases: the changes admins make to the lists among the settings, each
// applied to the stored list in a transaction, so two admins (or a stale
// page) never overwrite each other's changes. The changes of the domain
// are total; whether one took effect is checked on the list afterwards.
//
// Store port (adapters/rtdbSettingStore.js):
//   load(node)            -> stored value | null
//   change(node, change)  -> the value stored after change(current)
//
// Results: {ok: true, emails | recipients | registrations} or
// {ok: false, code, reason}.

const SELF_DECLARATION_EMAILS_NODE = 'customsSelfDeclarationEmails';
const INVOICE_RECIPIENTS_NODE = 'invoiceRecipients';

// The aircraft lists by their name in the use cases
const AIRCRAFT_LIST_NODES = Object.freeze({
  club: 'aircrafts/club',
  homeBase: 'aircrafts/homeBase',
});

function aircraftListNode(list) {
  if (!Object.prototype.hasOwnProperty.call(AIRCRAFT_LIST_NODES, list)) {
    throw new Error(`Not an aircraft list: ${list}`);
  }
  return AIRCRAFT_LIST_NODES[list];
}

const REASONS = Object.freeze({
  TOO_MANY_ENTRIES: 'too-many-entries',
  RECIPIENT_NOT_FOUND: 'recipient-not-found',
});

const tooMany = () => ({ ok: false, code: 'failed-precondition', reason: REASONS.TOO_MANY_ENTRIES });
const recipientNotFound = () => ({ ok: false, code: 'not-found', reason: REASONS.RECIPIENT_NOT_FOUND });

async function loadSelfDeclarationEmails({ store }) {
  return { ok: true, emails: emailsFromStore(await store.load(SELF_DECLARATION_EMAILS_NODE)) };
}

async function addSelfDeclarationEmail({ store, email }) {
  const emails = emailsFromStore(await store.change(SELF_DECLARATION_EMAILS_NODE, current => withEmail(current, email)));
  return emails.includes(email) ? { ok: true, emails } : tooMany();
}

async function removeSelfDeclarationEmail({ store, email }) {
  const emails = emailsFromStore(await store.change(SELF_DECLARATION_EMAILS_NODE, current => withoutEmail(current, email)));
  return { ok: true, emails };
}

async function loadInvoiceRecipients({ store }) {
  return { ok: true, recipients: recipientsFromStore(await store.load(INVOICE_RECIPIENTS_NODE)) };
}

async function changeInvoiceRecipients(store, change) {
  return recipientsFromStore(await store.change(INVOICE_RECIPIENTS_NODE, change));
}

const recipientNamed = (recipients, name) => recipients.find(recipient => recipient.name === name);

async function addInvoiceRecipient({ store, name }) {
  const recipients = await changeInvoiceRecipients(store, current => withRecipient(current, name));
  return recipientNamed(recipients, name) ? { ok: true, recipients } : tooMany();
}

async function removeInvoiceRecipient({ store, name }) {
  const recipients = await changeInvoiceRecipients(store, current => withoutRecipient(current, name));
  return { ok: true, recipients };
}

async function addInvoiceRecipientEmail({ store, name, email }) {
  const recipients = await changeInvoiceRecipients(store, current => withRecipientEmail(current, name, email));
  const recipient = recipientNamed(recipients, name);
  if (!recipient) {
    return recipientNotFound();
  }
  return recipient.emails.some(existing => sameEmail(existing, email)) ? { ok: true, recipients } : tooMany();
}

async function removeInvoiceRecipientEmail({ store, name, email }) {
  const recipients = await changeInvoiceRecipients(store, current => withoutRecipientEmail(current, name, email));
  return recipientNamed(recipients, name) ? { ok: true, recipients } : recipientNotFound();
}

async function loadAircraftList({ store, list }) {
  return { ok: true, registrations: registrationsFromStore(await store.load(aircraftListNode(list))) };
}

async function addAircraft({ store, list, registration }) {
  const registrations = registrationsFromStore(
    await store.change(aircraftListNode(list), current => withRegistration(current, registration)));
  return registrations.includes(registration) ? { ok: true, registrations } : tooMany();
}

async function removeAircraft({ store, list, registration }) {
  const registrations = registrationsFromStore(
    await store.change(aircraftListNode(list), current => withoutRegistration(current, registration)));
  return { ok: true, registrations };
}

module.exports = {
  REASONS,
  AIRCRAFT_LIST_NODES,
  SELF_DECLARATION_EMAILS_NODE,
  INVOICE_RECIPIENTS_NODE,
  loadSelfDeclarationEmails,
  addSelfDeclarationEmail,
  removeSelfDeclarationEmail,
  loadInvoiceRecipients,
  addInvoiceRecipient,
  removeInvoiceRecipient,
  addInvoiceRecipientEmail,
  removeInvoiceRecipientEmail,
  loadAircraftList,
  addAircraft,
  removeAircraft,
};
