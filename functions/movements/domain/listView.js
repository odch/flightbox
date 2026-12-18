'use strict';

const { toFullView } = require('./fullView');
const { maskEmail, maskPhone } = require('./masking');
const { hasOwn, isPlainObject, ownValue } = require('./normalize');

// The rows of the web app's movement list (GET /app/movements/list):
//   full view  admins (by /admins) and the caller's own movements
//              (createdBy === the caller's address, exact; where logins
//              are personal only a verified address owns, see
//              listScope.js): fullView.js
//   list view  everybody else who may see the row: exactly what the list
//              shows of a movement today (MovementHeader, MovementDetails,
//              Movement), nothing of what it hides (createdBy, fee details,
//              payment method and recipient, privacy acceptance, ...)
// Values as stored, but e-mail and phone masked where the project masks
// contact information (the app masks again, which changes nothing), and the
// payment method reduced to whether a payment is pending. Pure.

const BOTH = Object.freeze([
  'dateTime', 'immatriculation', 'aircraftType', 'aircraftCategory', 'mtow', 'lastname', 'firstname', 'email',
  'phone', 'passengerCount', 'location', 'locationName', 'locationCountry', 'flightType', 'runway', 'remarks',
  'anonymized',
]);

const LIST_VIEW_FIELDS = Object.freeze({
  departure: Object.freeze([...BOTH, 'carriageVoucher', 'duration', 'departureRoute', 'route']),
  arrival: Object.freeze([
    ...BOTH, 'landingCount', 'goAroundCount', 'arrivalRoute', 'landingFeeTotal', 'goAroundFeeTotal',
    'feeTotalGross', 'paymentMethod',
  ]),
});

// Shown only where the project manages members.
const MEMBER_FIELDS = Object.freeze(['memberNr']);
// Shown where access is shared: every login gets the customs action on
// every row, which reads both.
const CUSTOMS_FIELDS = Object.freeze(['customsFormId', 'customsFormUrl']);

// The list tells non-admins only "none / pending / settled".
const paymentStateOf = paymentMethod => (isPlainObject(paymentMethod) && ownValue(paymentMethod, 'status') === 'pending'
  ? { status: 'pending' }
  : {});

// Masked contact data; a value that is no string cannot be masked and is
// left out.
function maskedValue(field, value) {
  if (typeof value !== 'string') {
    return undefined;
  }
  return field === 'email' ? maskEmail(value) : maskPhone(value);
}

function listValueOf(field, value, viewPolicy) {
  if (field === 'paymentMethod') {
    return paymentStateOf(value);
  }
  if (viewPolicy.maskContactInformation && (field === 'email' || field === 'phone')) {
    return maskedValue(field, value);
  }
  return value;
}

/**
 * Pure. {type, key, ...the list view fields of the movement that are set}
 * for the view policy (listViewPolicy.js). Own properties only; null and
 * undefined are left out.
 */
function toListView(type, key, movement, viewPolicy) {
  const fields = [
    ...LIST_VIEW_FIELDS[type],
    ...(viewPolicy.memberManagement ? MEMBER_FIELDS : []),
    ...(viewPolicy.sharedAccess ? CUSTOMS_FIELDS : []),
  ];
  const view = { type, key };
  fields.forEach(field => {
    if (!hasOwn(movement, field) || movement[field] === null || movement[field] === undefined) {
      return;
    }
    const value = listValueOf(field, movement[field], viewPolicy);
    if (value !== undefined) {
      view[field] = value;
    }
  });
  return view;
}

const isOwnRow = (movement, email) => typeof email === 'string'
  && email !== ''
  && ownValue(movement, 'createdBy') === email;

// Where access is shared every login reads every movement in full, so
// there the address needs no proof to own a row.
const ownsRows = (viewer, viewPolicy) => viewer.emailVerified === true || viewPolicy.sharedAccess === true;

// The app shows its admin views by the login record's flag (loginAdmin,
// /logins/<uid>/admin), the server's checks take /admins/<uid> (admin).
// Where access is shared every login reads every movement in full anyway,
// so there the UI's admin gets the full rows its views need (contact data
// unmasked, the payment method as stored); where logins are personal only
// /admins counts.
const isListAdmin = (viewer, viewPolicy) => viewer.admin === true
  || (viewPolicy.sharedAccess === true && viewer.loginAdmin === true);

/**
 * Pure. The row of the list for a viewer ({admin, loginAdmin, email,
 * emailVerified}): the full view for admins and the viewer's own
 * movements, the list view otherwise, and always `associatedMovement` (the
 * association's view, also null).
 */
function toListRow(type, key, movement, { viewer, viewPolicy, association }) {
  const full = isListAdmin(viewer, viewPolicy) || (ownsRows(viewer, viewPolicy) && isOwnRow(movement, viewer.email));
  const view = full ? toFullView(type, key, movement) : toListView(type, key, movement, viewPolicy);
  return { ...view, associatedMovement: association };
}

module.exports = { LIST_VIEW_FIELDS, toListView, toListRow };
