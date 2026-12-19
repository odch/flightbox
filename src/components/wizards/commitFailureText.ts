// The names of the fields the API refused, for the commit failure dialog:
// the wizard's own help texts where it has one, else the field's name.

type Translate = (key: string) => string;

// Fields whose help text depends on the movement type.
const BY_MOVEMENT_TYPE: Record<string, {departure: string, arrival: string}> = {
  runway: {departure: 'validate.runwayDeparture', arrival: 'validate.runwayArrival'},
  location: {departure: 'validate.locationDeparture', arrival: 'validate.locationArrival'},
};

const OTHER_KEYS: Record<string, string> = {
  dateTime: 'validate.date',
};

// The fields with a text of their own under validate.<field>.
const VALIDATE_FIELDS = [
  'immatriculation', 'aircraftType', 'mtow', 'aircraftCategory', 'lastname', 'firstname',
  'email', 'phone', 'duration', 'flightType', 'departureRoute', 'arrivalRoute',
  'landingCount',
];

function labelOf(field: string, movementType: string, t: Translate): string {
  if (Object.prototype.hasOwnProperty.call(BY_MOVEMENT_TYPE, field)) {
    const keys = BY_MOVEMENT_TYPE[field];
    return t(movementType === 'arrival' ? keys.arrival : keys.departure);
  }
  if (Object.prototype.hasOwnProperty.call(OTHER_KEYS, field)) {
    return t(OTHER_KEYS[field]);
  }
  if (VALIDATE_FIELDS.includes(field)) {
    return t(`validate.${field}`);
  }
  // A nested field (paymentMethod.method) by its top-level name.
  return field.split('.')[0];
}

/**
 * The labels of the refused fields, each text once, in the order given.
 */
export function failureFieldLabels(fields: string[], movementType: string, t: Translate): string[] {
  return Array.from(new Set(fields.map(field => labelOf(field, movementType, t))));
}
