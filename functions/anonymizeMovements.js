'use strict';

const { onSchedule } = require('firebase-functions/v2/scheduler');
const { getDatabase } = require('firebase-admin/database');

const SCHEDULE = '0 2 * * *'; // Every day at 2 AM
const TIMEZONE = 'Europe/Zurich';

const PII_FIELDS = [
  'firstname',
  'lastname',
  'email',
  'phone',
  'memberNr',
  'immatriculation',
  'remarks',
  'createdBy',
  'createdBy_orderKey',
  'customsFormId',
  'customsFormUrl',
  'privacyPolicyAcceptedAt',
];

// Of a /card-payments entry (movements/domain/paymentOptions.js): with its
// arrivalReference they would tell whose the anonymized arrival was. Amount,
// references, method and status stay for the accounts.
const CARD_PAYMENT_PII_FIELDS = [
  'email',
  'immatriculation',
  'owner',
];

function getAnonymizationUpdates(snapshot, cutoffIso) {
  const updates = {};

  snapshot.forEach(child => {
    const val = child.val();

    if (val.dateTime <= cutoffIso && !val.anonymized) {
      PII_FIELDS.forEach(field => {
        if (val[field] !== undefined) {
          updates[`${child.key}/${field}`] = null;
        }
      });
      if (val.paymentMethod && val.paymentMethod.invoiceRecipientName !== undefined) {
        updates[`${child.key}/paymentMethod/invoiceRecipientName`] = null;
      }
      updates[`${child.key}/anonymized`] = true;
    }
  });

  return updates;
}

// By the time of the payment, in milliseconds. Entries without one come first
// in the query; their age is unknown, so they stay as they are.
function getCardPaymentUpdates(snapshot, cutoffMs) {
  const updates = {};

  snapshot.forEach(child => {
    const val = child.val();

    if (typeof val.timestamp === 'number' && val.timestamp <= cutoffMs && !val.anonymized) {
      CARD_PAYMENT_PII_FIELDS.forEach(field => {
        if (val[field] !== undefined) {
          updates[`${child.key}/${field}`] = null;
        }
      });
      updates[`${child.key}/anonymized`] = true;
    }
  });

  return updates;
}

exports.scheduledAnonymizeMovements = onSchedule(
  { region: 'europe-west1', schedule: SCHEDULE, timeZone: TIMEZONE },
  async () => {
    const db = getDatabase();

    const retentionSnap = await db.ref('/settings/movementRetentionDays').once('value');
    const retentionDays = retentionSnap.val();

    if (!retentionDays) {
      console.log('No movementRetentionDays configured, skipping');
      return;
    }

    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - retentionDays);
    const cutoffIso = cutoff.toISOString();

    console.log(`Anonymizing movements older than ${cutoffIso} (retention: ${retentionDays} days)`);

    // Note: endAt fetches all records up to cutoffIso, including already-anonymized ones.
    // These are filtered out client-side via the !val.anonymized check below.
    // Over time this may transfer growing amounts of anonymized data on each run,
    // but is acceptable given bounded aerodrome data volumes.
    const departuresSnap = await db.ref('/departures')
      .orderByChild('dateTime')
      .endAt(cutoffIso)
      .once('value');

    const departureUpdates = getAnonymizationUpdates(departuresSnap, cutoffIso);

    if (Object.keys(departureUpdates).length > 0) {
      await db.ref('/departures').update(departureUpdates);
      console.log(`Anonymized ${Object.keys(departureUpdates).filter(k => k.endsWith('/anonymized')).length} departures`);
    }

    const arrivalsSnap = await db.ref('/arrivals')
      .orderByChild('dateTime')
      .endAt(cutoffIso)
      .once('value');

    const arrivalUpdates = getAnonymizationUpdates(arrivalsSnap, cutoffIso);

    if (Object.keys(arrivalUpdates).length > 0) {
      await db.ref('/arrivals').update(arrivalUpdates);
      console.log(`Anonymized ${Object.keys(arrivalUpdates).filter(k => k.endsWith('/anonymized')).length} arrivals`);
    }

    if (Object.keys(departureUpdates).length === 0 && Object.keys(arrivalUpdates).length === 0) {
      console.log('No movements to anonymize');
    }

    const cardPaymentsSnap = await db.ref('/card-payments')
      .orderByChild('timestamp')
      .endAt(cutoff.getTime())
      .once('value');

    const cardPaymentUpdates = getCardPaymentUpdates(cardPaymentsSnap, cutoff.getTime());

    if (Object.keys(cardPaymentUpdates).length > 0) {
      await db.ref('/card-payments').update(cardPaymentUpdates);
      console.log(`Anonymized ${Object.keys(cardPaymentUpdates).filter(k => k.endsWith('/anonymized')).length} card payments`);
    }
  }
);
