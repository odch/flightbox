// Parity: the payloads the client's saveMovement saga writes must pass the
// server-side movement domain (functions/movements/domain) unchanged, so
// saving through the API on every project does not reject anything the
// database rules accept. The server derives createdBy, negativeTimestamp and
// createdBy_orderKey itself; they must come out as the client computes them.
import {select} from 'redux-saga/effects';
import * as sagas from './sagas';
import * as remote from './remote';
import {toOrderKey} from './pagination';
import {firebaseToLocal} from '../../util/movements';

const {prepareWrite, validateMovement, checkAppRules, checkWriteAccess} = require('../../../functions/movements/domain');
const {buildMovementPolicy} = require('../../../functions/movements/domain/policy');
const {DEPLOYED_PROJECTS} = require('../../../functions/movements/domain/testing/deployedProjects');
const {buildServerConfigFor} = require('../../../tasks/generateServerConfig');
const projects = require('../../../projects');
const {toOrderKey: serverToOrderKey} = require('../../../functions/movements/domain/orderKey');
const {loadVariant} = require('../../../functions/movements/domain/testing/projectPolicies');

jest.mock('./remote');
jest.mock('firebase/database', () => ({
  onChildAdded: jest.fn(() => jest.fn()),
  onChildChanged: jest.fn(() => jest.fn()),
  onChildRemoved: jest.fn(() => jest.fn()),
}));

const {policy} = loadVariant('lsze');

// Pilots sign in with an e-mail code, which verifies the address (an owner
// needs a verified one where logins are personal).
const PILOT = {uid: 'pilot-uid', email: 'pilot@example.com', emailVerified: true, isAdmin: false};
const ADMIN = {uid: 'admin-uid', email: 'admin@example.com', emailVerified: true, isAdmin: true};
const KIOSK = {uid: 'kiosk', email: null, isAdmin: false};

// state.auth.data as the client holds it for these actors.
const clientAuth = actor => ({
  uid: actor.uid,
  email: actor.email || undefined,
  admin: actor.isAdmin,
  kiosk: actor.uid === 'kiosk' || undefined,
});

// Runs the saveMovement saga with the wizard values and returns the
// arguments of its remote.saveMovement call.
function clientSave(values, actor) {
  const generator = sagas.saveMovement();
  generator.next();
  generator.next(values);
  // The save reads the session of its wizard; one fixed session here.
  expect(generator.next(clientAuth(actor)).value).toEqual(select(sagas.wizardSessionSelector));
  const effect = generator.next(1).value;
  expect(effect.type).toBe('CALL');
  expect(effect.payload.fn).toBe(remote.saveMovement);
  const [path, key, movement] = effect.payload.args;
  return {path, key, movement};
}

const TYPES = {'/departures': 'departure', '/arrivals': 'arrival'};

function serverDecision({path, movement: input}, actor, existing = null, projectPolicy = policy) {
  const type = TYPES[path];
  const prepared = prepareWrite({type, actor, existing, input});
  return {
    prepared,
    errors: validateMovement(type, prepared.movement, projectPolicy, {writtenFields: prepared.writtenFields, existing}),
    // What the app's wizard requires beyond the rules; the API checks it too.
    appErrors: checkAppRules(prepared.movement, projectPolicy, {writtenFields: prepared.writtenFields, isCreate: !existing}),
    access: checkWriteAccess({actor, existing, next: prepared.movement, policy: projectPolicy, settings: {}}),
  };
}

const departureValues = overrides => ({
  type: 'departure',
  date: '2026-06-16',
  time: '12:15',
  immatriculation: 'HBKOF',
  aircraftType: 'C172',
  mtow: 1090,
  aircraftCategory: 'Flugzeug',
  memberNr: '1234',
  lastname: 'Muster',
  firstname: 'Max',
  email: 'pilot@example.com',
  phone: '+41 79 000 00 00',
  passengerCount: 2,
  carriageVoucher: 'yes',
  location: 'LSZH',
  duration: '01:30',
  runway: '30',
  departureRoute: 'W',
  route: 'via Sargans',
  flightType: 'private',
  remarks: 'Testflug',
  ...overrides,
});

const arrivalValues = overrides => ({
  type: 'arrival',
  date: '2026-06-16',
  time: '15:45',
  immatriculation: 'HBKOF',
  aircraftType: 'C172',
  mtow: 1090,
  aircraftCategory: 'Flugzeug',
  lastname: 'Muster',
  firstname: 'Max',
  email: 'pilot@example.com',
  phone: '+41 79 000 00 00',
  passengerCount: 0,
  location: 'LSZE',
  landingCount: 2,
  landingFeeSingle: 20,
  landingFeeCode: 'prod_123',
  landingFeeTotal: 40,
  goAroundCount: 1,
  goAroundFeeSingle: 10,
  goAroundFeeCode: 'prod_456',
  goAroundFeeTotal: 10,
  feeTotalNet: 46.27,
  feeVat: 3.73,
  feeRoundingDifference: 0,
  feeTotalGross: 50,
  runway: '12',
  arrivalRoute: 'circuits',
  flightType: 'instruction',
  ...overrides,
});

// The wizard values for editing a stored movement (initWizard).
const editValues = (stored, key, type) => ({...firebaseToLocal(stored), key, type});

describe('modules', () => {
  describe('movements', () => {
    describe('client payloads through the server movement domain', () => {
      it('accepts a new departure of a pilot and derives the same server-owned fields', () => {
        const saved = clientSave(departureValues(), PILOT);
        expect(saved.key).toBeUndefined();
        expect(saved.movement.createdBy).toBe(PILOT.email);
        expect(saved.movement.privacyPolicyAcceptedAt).toBeUndefined();

        const {prepared, errors, appErrors, access} = serverDecision(saved, PILOT);
        expect(errors).toEqual([]);
        expect(appErrors).toEqual([]);
        expect(access).toEqual({ok: true});
        expect(prepared.movement).toEqual(saved.movement);
      });

      it('accepts a new arrival with fees and circuits recorded at the kiosk (ownerless)', () => {
        const saved = clientSave(arrivalValues(), KIOSK);
        expect(saved.movement).not.toHaveProperty('createdBy');

        const {prepared, errors, appErrors, access} = serverDecision(saved, KIOSK);
        expect(errors).toEqual([]);
        expect(appErrors).toEqual([]);
        expect(access).toEqual({ok: true});
        expect(prepared.movement).toEqual(saved.movement);
      });

      it('accepts a new departure without passengers and without optional fields', () => {
        const values = departureValues({passengerCount: 0, carriageVoucher: undefined});
        // The runway is not optional: the wizard requires it (validate.tsx).
        ['memberNr', 'phone', 'route', 'remarks', 'carriageVoucher'].forEach(field => delete values[field]);
        const saved = clientSave(values, PILOT);

        const {prepared, errors, appErrors, access} = serverDecision(saved, PILOT);
        expect(errors).toEqual([]);
        expect(appErrors).toEqual([]);
        expect(access).toEqual({ok: true});
        expect(prepared.movement).toEqual(saved.movement);
      });

      it('accepts a pilot editing their departure and derives the same fields', () => {
        const created = clientSave(departureValues(), PILOT).movement;
        const values = {...editValues(created, 'dep-1', 'departure'), time: '13:00', remarks: 'verschoben'};
        values.associatedMovement = {type: 'arrival', key: 'arr-1'};
        const saved = clientSave(values, PILOT);
        expect(saved.key).toBe('dep-1');

        const {prepared, errors, appErrors, access} = serverDecision(saved, PILOT, created);
        expect(errors).toEqual([]);
        expect(appErrors).toEqual([]);
        expect(access).toEqual({ok: true});
        expect(prepared.movement).toEqual({...created, ...saved.movement});
        expect(prepared.patch.negativeTimestamp).toBe(saved.movement.negativeTimestamp);
        expect(prepared.patch.createdBy_orderKey).toBe(saved.movement.createdBy_orderKey);
      });

      it('accepts an admin editing a pilot arrival without taking it over', () => {
        const created = clientSave(arrivalValues({arrivalRoute: 'N', location: 'LSZR'}), PILOT).movement;
        const saved = clientSave({...editValues(created, 'arr-1', 'arrival'), landingCount: 3}, ADMIN);

        const {prepared, errors, appErrors, access} = serverDecision(saved, ADMIN, created);
        expect(errors).toEqual([]);
        expect(appErrors).toEqual([]);
        expect(access).toEqual({ok: true});
        expect(prepared.movement.createdBy).toBe(PILOT.email);
        expect(prepared.movement).toEqual({...created, ...saved.movement});
      });

      // The payment method is the server's: the wizard leaves it out of an
      // edit, and the stored one stays as it is.
      it.each([
        ['a completed checkout', {method: 'checkout', status: 'completed'}, PILOT],
        ['an invoice', {method: 'invoice', invoiceRecipientName: 'Flugschule Bad Ragaz'}, ADMIN],
      ])('accepts an edit of an arrival with %s and keeps the stored payment method', (label, paymentMethod, actor) => {
        const stored = {...clientSave(arrivalValues(), PILOT).movement, paymentMethod};
        const saved = clientSave({...editValues(stored, 'arr-1', 'arrival'), remarks: 'korrigiert'}, actor);
        expect(saved.key).toBe('arr-1');
        expect(saved.movement).not.toHaveProperty('paymentMethod');

        const {prepared, errors, appErrors, access} = serverDecision(saved, actor, stored);
        expect(errors).toEqual([]);
        expect(appErrors).toEqual([]);
        expect(access).toEqual({ok: true});
        expect(prepared.movement.paymentMethod).toEqual(paymentMethod);
        expect(prepared.movement.remarks).toBe('korrigiert');
      });

      it('computes the same order key as the client', () => {
        ['pilot@example.com', 'a+b@example.co', 'x'.repeat(254)].forEach(createdBy => {
          [-1, -1476021600000, -Date.parse('2026-06-16T10:00:00.000Z'), -9999999999999].forEach(negativeTimestamp => {
            expect(serverToOrderKey(createdBy, negativeTimestamp)).toBe(toOrderKey(createdBy, negativeTimestamp));
          });
        });
      });
    });

    // The fields the pages of each wizard pass to validate(): AircraftPage
    // and PilotPage (src/components/wizards/pages), DepartureArrivalPage,
    // FlightPage and PassengerPage of DepartureWizard/pages and
    // ArrivalWizard/pages. Each field's check does not depend on the page,
    // so checking their union once is the same as checking page by page.
    const AIRCRAFT_FIELDS = ['immatriculation', 'aircraftType', 'mtow', 'aircraftCategory'];
    const PILOT_FIELDS = ['memberNr', 'lastname', 'firstname', 'email', 'phone'];
    const FIELDS = {
      departure: [...AIRCRAFT_FIELDS, ...PILOT_FIELDS, 'date', 'time', 'location', 'duration',
        'flightType', 'runway', 'departureRoute', 'route', 'remarks', 'passengerCount', 'carriageVoucher'],
      arrival: [...AIRCRAFT_FIELDS, ...PILOT_FIELDS, 'location', 'date', 'time', 'landingCount',
        'flightType', 'arrivalRoute', 'remarks', 'runway', 'passengerCount'],
    };

    // A static login of a shared project ('admin', 'foo'): no e-mail.
    const SHARED_LOGIN = {uid: 'foo', email: null, isAdmin: false};

    // The app's __CONF__ as webpack.config.js builds it: the environment
    // merged over the top level (packinize only quotes strings for the
    // DefinePlugin; the app sees the plain object).
    const clientConf = (project, env) => {
      const {environments, ...topLevel} = projects.load(project);
      return {...topLevel, ...environments[env]};
    };

    describe.each(DEPLOYED_PROJECTS)('what the wizard lets through on %s (%s) passes the API', (project, env) => {
      const projectPolicy = buildMovementPolicy(buildServerConfigFor(project, env));
      const writer = projectPolicy.personalAccess ? PILOT : SHARED_LOGIN;
      const otherIcao = projectPolicy.icao === 'LSZH' ? 'LSGG' : 'LSZH';
      let previousConf;
      let wizard;

      beforeAll(() => {
        previousConf = global.__CONF__;
        global.__CONF__ = clientConf(project, env);
        // These modules read __CONF__ when they are loaded.
        jest.isolateModules(() => {
          wizard = {
            validate: require('../../components/wizards/validate').default,
            categories: require('../../util/aircraftCategories').categories,
            flightTypes: require('../../util/flightTypes').flightTypes,
            departureOptions: require('../../containers/DepartureFlightPageContainer').mapStateToProps,
            arrivalOptions: require('../../containers/ArrivalFlightPageContainer').mapStateToProps,
          };
        });
      });

      afterAll(() => {
        global.__CONF__ = previousConf;
      });

      const baseValues = (type, aircraftCategory, location) => ({
        type,
        date: '2026-06-16',
        time: type === 'departure' ? '12:15' : '15:45',
        immatriculation: 'HBKOF',
        aircraftType: 'C172',
        mtow: 1090,
        aircraftCategory,
        memberNr: '1234',
        lastname: 'Muster',
        firstname: 'Max',
        email: 'pilot@example.com',
        phone: '+41 79 000 00 00',
        location,
        ...(type === 'departure'
          ? {duration: '01:30', passengerCount: 2, carriageVoucher: 'yes', route: 'via Sargans'}
          : {landingCount: 1, passengerCount: 0}),
        remarks: 'Testflug',
      });

      // What the flight page offers for these values.
      const optionsOf = (type, values) => {
        const options = (type === 'departure' ? wizard.departureOptions : wizard.arrivalOptions)(
          {ui: {wizard: {values}}}, {});
        return {
          flightTypes: options.flightTypes.map(option => option.value),
          runways: options.runways.map(option => option.value),
          routes: (type === 'departure' ? options.departureRoutes : options.arrivalRoutes).map(option => option.value),
          hiddenFields: options.hiddenFields,
        };
      };

      const complete = (type, values, hiddenFields, {flightType, runway, route}) => {
        const movement = {...values, flightType, [type === 'departure' ? 'departureRoute' : 'arrivalRoute']: route};
        if (!hiddenFields.includes('runway')) {
          movement.runway = runway;
        }
        return movement;
      };

      // Every flight type with the first runway and route, every runway and
      // route with the first flight type; circuits with the aerodrome as
      // the location.
      const wizardMovements = type => wizard.categories.flatMap(category => {
        const values = baseValues(type, category, otherIcao);
        const offered = optionsOf(type, values);
        if (offered.flightTypes.length === 0) {
          // The wizard offers no flight type for this category.
          return [];
        }
        const first = {flightType: offered.flightTypes[0], runway: offered.runways[0], route: offered.routes[0]};
        const local = baseValues(type, category, projectPolicy.icao);
        const localOffered = optionsOf(type, local);
        expect(localOffered.routes).toContain('circuits');
        expect(offered.routes).not.toContain('circuits');
        return [
          ...offered.flightTypes.map(flightType => complete(type, values, offered.hiddenFields, {...first, flightType})),
          ...offered.runways.map(runway => complete(type, values, offered.hiddenFields, {...first, runway})),
          ...offered.routes.map(route => complete(type, values, offered.hiddenFields, {...first, route})),
          complete(type, local, localOffered.hiddenFields, {...first, route: 'circuits'}),
        ];
      });

      const wizardErrors = (type, values, hiddenFields) => wizard.validate(type, FIELDS[type], hiddenFields)(values);

      it.each(['departure', 'arrival'])('accepts every %s the wizard lets through', type => {
        const movements = wizardMovements(type);
        expect(movements.length).toBeGreaterThan(0);

        movements.forEach(values => {
          const {hiddenFields} = optionsOf(type, values);
          const label = `${values.aircraftCategory} ${values.flightType} ${values.runway} ${values.departureRoute || values.arrivalRoute}`;
          expect([label, wizardErrors(type, values, hiddenFields)]).toEqual([label, {}]);

          const saved = clientSave(values, writer);
          const {errors, appErrors, access} = serverDecision(saved, writer, null, projectPolicy);
          expect([label, errors, appErrors, access]).toEqual([label, [], [], {ok: true}]);
        });
      });

      it('accepts the kiosk\'s ownerless arrival with circuits', () => {
        const category = wizard.categories.find(name => optionsOf('arrival', baseValues('arrival', name, projectPolicy.icao)).flightTypes.length > 0);
        const local = baseValues('arrival', category, projectPolicy.icao);
        const offered = optionsOf('arrival', local);
        const values = complete('arrival', local, offered.hiddenFields,
          {flightType: offered.flightTypes[0], runway: offered.runways[0], route: 'circuits'});
        expect(wizardErrors('arrival', values, offered.hiddenFields)).toEqual({});

        const saved = clientSave(values, KIOSK);
        expect(saved.movement).not.toHaveProperty('createdBy');
        const {errors, appErrors, access} = serverDecision(saved, KIOSK, null, projectPolicy);
        expect([errors, appErrors, access]).toEqual([[], [], {ok: true}]);
      });

      it('accepts an admin editing a pilot\'s movement', () => {
        const [values] = wizardMovements('departure');
        const created = clientSave(values, PILOT).movement;
        const edit = {...editValues(created, 'dep-1', 'departure'), remarks: 'geprüft'};
        expect(wizardErrors('departure', edit, optionsOf('departure', edit).hiddenFields)).toEqual({});

        const saved = clientSave(edit, ADMIN);
        const {prepared, errors, appErrors, access} = serverDecision(saved, ADMIN, created, projectPolicy);
        expect([errors, appErrors, access]).toEqual([[], [], {ok: true}]);
        expect(prepared.movement.createdBy).toBe(PILOT.email);
      });
    });
  });
});
