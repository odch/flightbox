import validateUtil from '../../util/validate';
import objectToArray from '../../util/objectToArray';
import {categories as aircraftCategories} from '../../util/aircraftCategories';
import {SENDABLE_EMAIL_PATTERN} from '../../util/emails';
import {flightTypes, getEnabledFlightTypes} from '../../util/flightTypes';
import i18n from '../../i18n';

const getConfig = () => ({
  immatriculation: {
    types: {
      required: true,
      match: /^[A-Z0-9]+$/,
    },
    message: i18n.t('validate.immatriculation'),
  },
  aircraftType: {
    types: {
      required: true,
    },
    message: i18n.t('validate.aircraftType'),
  },
  mtow: {
    types: {
      required: true,
      integer: true,
    },
    message: i18n.t('validate.mtow'),
  },
  aircraftCategory: {
    types: {
      required: true,
      values: aircraftCategories
    },
    message: i18n.t('validate.aircraftCategory'),
  },
  lastname: {
    types: {
      required: true,
    },
    message: i18n.t('validate.lastname'),
  },
  firstname: {
    types: {
      required: true,
    },
    message: i18n.t('validate.firstname'),
  },
  email: {
    types: {
      required: true,
      // Every address a pilot can sign in with, and no other, as the API
      match: SENDABLE_EMAIL_PATTERN
    },
    message: i18n.t('validate.email'),
  },
  phone: {
    types: {
      match: /^\+?[\d\s\-().\/]{7,20}$/,
    },
    message: i18n.t('validate.phone'),
  },
  date: {
    types: {
      required: true,
      match: /^\d{4}-\d{2}-\d{2}$/,
    },
    message: i18n.t('validate.date'),
  },
  time: {
    types: {
      required: true,
      match: /^\d{2}:\d{2}$/,
    },
    message: {
      departure: i18n.t('validate.timeDeparture'),
      arrival: i18n.t('validate.timeArrival'),
    },
  },
  location: {
    types: {
      required: true,
    },
    message: {
      departure: i18n.t('validate.locationDeparture'),
      arrival: i18n.t('validate.locationArrival'),
    },
  },
  duration: {
    types: {
      required: true,
      match: /^\d{2}:\d{2}$/,
    },
    message: i18n.t('validate.duration'),
  },
  flightType: {
    types: {
      required: true,
      values: objectToArray(__CONF__.enabledFlightTypes),
    },
    message: i18n.t('validate.flightType'),
  },
  runway: {
    types: {
      required: true,
      values: (objectToArray(__CONF__.aerodrome.runways) as any[]).map(runway => runway.name),
    },
    message: {
      departure: i18n.t('validate.runwayDeparture'),
      arrival: i18n.t('validate.runwayArrival'),
    },
  },
  departureRoute: {
    types: {
      required: true,
      values: (objectToArray(__CONF__.aerodrome.departureRoutes) as any[]).map(route => route.name).concat('circuits'),
    },
    message: i18n.t('validate.departureRoute'),
  },
  arrivalRoute: {
    types: {
      required: true,
      values: (objectToArray(__CONF__.aerodrome.arrivalRoutes) as any[]).map(route => route.name).concat('circuits'),
    },
    message: i18n.t('validate.arrivalRoute'),
  },
  landingCount: {
    types: {
      required: true,
      integer: true,
    },
    message: i18n.t('validate.landingCount'),
  },
});

const getFilteredConfig = (fields: string[] = []) => {
  const config = getConfig();
  return Object.keys(config)
    .filter(key => fields.includes(key))
    .reduce((obj, key) => {
      obj[key] = config[key];
      return obj;
    }, {});
};

const getRelevantFields = (fields: string[], hiddenFields: string[] = []) => {
  if (hiddenFields.length === 0) {
    return fields
  }
  return fields.filter(field => !hiddenFields.includes(field))
}

// The flight page only offers the flight types of the chosen aircraft
// category, and the API refuses another one. A type picked before the
// category changed, or stored with old data, must be chosen again. An empty
// or unknown category or flight type is left to their own checks, as on
// the server (functions/movements/domain/checkAppRules.js).
function offersNoFlightTypeFor(values, relevantFields: string[], errors: Record<string, unknown>): boolean {
  if (!relevantFields.includes('flightType') || errors['flightType']) {
    return false;
  }
  const {flightType, aircraftCategory} = values || {};
  if (!flightTypes.some(type => type.value === flightType) || !aircraftCategories.includes(aircraftCategory)) {
    return false;
  }
  return !getEnabledFlightTypes(aircraftCategory).some(type => type.value === flightType);
}

const validate = (type, fields, hiddenFields) => (values) => {
  const relevantFields = getRelevantFields(fields, hiddenFields)
  const errorArr = validateUtil(values, getFilteredConfig(relevantFields), type);

  const errors = {};

  errorArr.forEach(error => {
    errors[error.key] = error.message;
  });

  if (offersNoFlightTypeFor(values, relevantFields, errors)) {
    errors['flightType'] = i18n.t('validate.flightType');
  }

  return errors;
};

export default validate;
