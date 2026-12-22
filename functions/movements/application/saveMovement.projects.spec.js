'use strict';

// What the web app's wizard sends, saved through the use case with each
// deployed project's own generated config: the app now writes every
// movement through the API, so every combination the wizard offers on a
// project must pass the domain and the app rules there.

const { saveMovement } = require('./saveMovement');
const { buildMovementPolicy } = require('../domain/policy');
const { buildServerConfigFor } = require('../../../tasks/generateServerConfig');
const { getAirstatType, isHelicopter } = require('../../reports/airstat/tables');
const { DEPLOYED_PROJECTS } = require('../domain/testing/deployedProjects');
const {
  departureInput, arrivalInput, stored, CUSTOMS_BASE_URL, LOCK_DATE, LOCK_DATE_ISO, BEFORE_LOCK,
} = require('../domain/testing/movementCases');
const { movementWriteStore } = require('./testing/movementWriteStore');

const PILOT = Object.freeze({ uid: 'pilot-uid', email: 'pilot@example.com', emailVerified: true, isAdmin: false });
const ADMIN = Object.freeze({ uid: 'admin-uid', email: 'admin@example.com', emailVerified: true, isAdmin: true });
// A static login of a shared project ('admin', 'foo'): no e-mail address.
const SHARED_LOGIN = Object.freeze({ uid: 'foo', email: null, isAdmin: false, isGuest: false, isKiosk: false });

const HELICOPTER = 'Hubschrauber';
const LOCKED_SETTINGS = Object.freeze({ lockDate: LOCK_DATE, lockDateIso: LOCK_DATE_ISO });

// The reads of the repository port, and its writes as the Admin SDK
// adapter makes them (testing/movementWriteStore.js); `existing` is stored
// as departure/k1 and arrival/k1.
function repositoryWith({ existing = null, settings = {} } = {}) {
  const movements = existing ? { 'departure/k1': existing, 'arrival/k1': existing } : {};
  return {
    ...movementWriteStore({ movements }),
    findMovement: jest.fn(async () => existing),
    loadWriteSettings: jest.fn(async () => ({ lockDate: null, lockDateIso: null, customsBaseUrl: null, ...settings })),
  };
}

const CREATED = Object.freeze({ ok: true, key: '-Nnew', created: true });
const UPDATED = Object.freeze({ ok: true, key: 'k1', created: false });

describe('functions', () => {
  describe('movements/application/saveMovement on every deployed project', () => {
    describe.each(DEPLOYED_PROJECTS)('saving what the web app sends on %s (%s)', (project, env) => {
      const config = buildServerConfigFor(project, env);
      const policy = buildMovementPolicy(config);
      const writer = policy.personalAccess ? PILOT : SHARED_LOGIN;
      // The owner the stored movements of `writer` carry.
      const owner = policy.personalAccess ? { createdBy: PILOT.email } : {};

      // The flight types the wizard offers for a category (src/util/flightTypes.ts
      // getEnabledFlightTypes: those with an airstat code for it).
      const offeredFlightTypes = category =>
        config.enabledFlightTypes.filter(type => getAirstatType(type, category) !== undefined);
      const anyOfferedCategory = policy.aircraftCategories.find(category => offeredFlightTypes(category).length > 0);
      const wizardValues = (overrides = {}) => {
        const aircraftCategory = overrides.aircraftCategory || anyOfferedCategory;
        return {
          aircraftCategory,
          flightType: offeredFlightTypes(aircraftCategory)[0],
          ...overrides,
        };
      };
      const departure = overrides => departureInput(policy, wizardValues(overrides));
      const arrival = overrides => arrivalInput(policy, wizardValues(overrides));

      const create = (type, input, { actor = writer, settings } = {}) =>
        saveMovement({ repository: repositoryWith({ settings }), policy, actor, type, key: null, input });

      const update = (type, existing, input, { actor = writer, settings } = {}) => {
        const repository = repositoryWith({ existing, settings });
        return saveMovement({ repository, policy, actor, type, key: 'k1', input }).then(result => ({ result, repository }));
      };

      it('builds a policy that offers at least one category with a flight type', () => {
        expect(anyOfferedCategory).toEqual(expect.any(String));
      });

      it('accepts a departure and an arrival for every aircraft category and every flight type offered for it', async () => {
        const outcomes = [];
        for (const category of policy.aircraftCategories) {
          // The wizard offers no flight type for such a category.
          const types = offeredFlightTypes(category);
          for (const flightType of types) {
            const immatriculation = category === HELICOPTER ? 'HBZAB' : 'HBABC';
            const noRunway = policy.noRunwayIfHelicopter && isHelicopter(immatriculation, category);
            const values = { aircraftCategory: category, flightType, immatriculation, runway: noRunway ? undefined : policy.runways[0] };
            outcomes.push([category, flightType, 'departure', await create('departure', departure(values))]);
            outcomes.push([category, flightType, 'arrival', await create('arrival', arrival(values))]);
          }
        }

        expect(outcomes.length).toBeGreaterThan(0);
        outcomes.forEach(([category, flightType, type, result]) =>
          expect([category, flightType, type, result]).toEqual([category, flightType, type, CREATED]));
      });

      it('accepts every runway, every departure and arrival route and circuits', async () => {
        const outcomes = [];
        for (const runway of policy.runways) {
          outcomes.push([`departure runway ${runway}`, await create('departure', departure({ runway }))]);
          outcomes.push([`arrival runway ${runway}`, await create('arrival', arrival({ runway }))]);
        }
        for (const departureRoute of policy.departureRoutes) {
          outcomes.push([`departure route ${departureRoute}`, await create('departure', departure({ departureRoute }))]);
        }
        for (const arrivalRoute of policy.arrivalRoutes) {
          outcomes.push([`arrival route ${arrivalRoute}`, await create('arrival', arrival({ arrivalRoute }))]);
        }
        outcomes.push(['departure circuits',
          await create('departure', departure({ departureRoute: 'circuits', location: policy.icao }))]);
        outcomes.push(['arrival circuits',
          await create('arrival', arrival({ arrivalRoute: 'circuits', location: policy.icao }))]);

        outcomes.forEach(([label, result]) => expect([label, result]).toEqual([label, CREATED]));
      });

      it('accepts a helicopter without a runway where the aerodrome asks helicopters for none, and refuses it elsewhere', async () => {
        const values = { aircraftCategory: HELICOPTER, immatriculation: 'HBZAB', runway: undefined };
        expect(offeredFlightTypes(HELICOPTER).length).toBeGreaterThan(0);

        const results = [await create('departure', departure(values)), await create('arrival', arrival(values))];

        if (policy.noRunwayIfHelicopter) {
          expect(results).toEqual([CREATED, CREATED]);
        } else {
          // As the wizard, where the field is shown and required.
          const refused = {
            ok: false, code: 'invalid-argument', validationErrors: [{ field: 'runway', reason: 'required' }],
          };
          expect(results).toEqual([refused, refused]);
        }
      });

      it('accepts passengers, a carriage voucher and the optional fields, and their absence', async () => {
        const cases = [
          ['no passengers', departure({ passengerCount: 0 })],
          ['passengers absent', departure({ passengerCount: undefined })],
          ['three passengers with a voucher', departure({ passengerCount: 3, carriageVoucher: 'yes' })],
          ['three passengers without a voucher', departure({ passengerCount: 3, carriageVoucher: 'no' })],
          ['optional fields', departure({ remarks: 'Bemerkung', route: 'LSZH-LSZG', phone: '+41 79 000 00 00', memberNr: '42' })],
          ['optional fields absent', departure({ remarks: undefined, route: undefined, phone: undefined, memberNr: undefined })],
        ];
        const arrivalCases = [
          ['arrival with passengers', arrival({ passengerCount: 3 })],
          ['arrival without passengers', arrival({ passengerCount: 0 })],
          ['arrival with optional fields', arrival({ remarks: 'Bemerkung', phone: '+41 79 000 00 00', memberNr: '42' })],
          ['arrival without optional fields', arrival({ remarks: undefined, phone: undefined, memberNr: undefined })],
        ];
        const strip = input => Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined));

        for (const [label, input] of cases) {
          expect([label, await create('departure', strip(input))]).toEqual([label, CREATED]);
        }
        for (const [label, input] of arrivalCases) {
          expect([label, await create('arrival', strip(input))]).toEqual([label, CREATED]);
        }
      });

      it('accepts an edit that sends the whole movement again, without its payment method', async () => {
        const paymentMethod = { method: 'cash' };
        const existing = stored('arrival', policy, { ...owner, ...wizardValues(), paymentMethod });
        const input = arrival({ remarks: 'changed' });
        expect(input).not.toHaveProperty('paymentMethod');

        const { result, repository } = await update('arrival', existing, input);

        expect(result).toEqual(UPDATED);
        const [[, , patch]] = repository.updates;
        expect(patch).toEqual(expect.objectContaining({ remarks: 'changed' }));
        expect(patch).not.toHaveProperty('paymentMethod');
      });

      it('accepts the customs form link of the movement\'s owner', async () => {
        const settings = { customsBaseUrl: CUSTOMS_BASE_URL };
        const existing = stored('departure', policy, { ...owner, ...wizardValues() });

        const saved = await update('departure', existing,
          { customsFormId: 'form-1', customsFormUrl: CUSTOMS_BASE_URL + 'x' }, { settings });
        const outside = await update('departure', existing,
          { customsFormId: 'form-1', customsFormUrl: 'https://evil.example.com/x' }, { settings });

        expect(saved.result).toEqual(UPDATED);
        expect(saved.repository.updates).toEqual([['departure', 'k1',
          expect.objectContaining({ customsFormId: 'form-1', customsFormUrl: CUSTOMS_BASE_URL + 'x' })]]);
        expect(outside.result).toEqual({
          ok: false, code: 'invalid-argument', validationErrors: [{ field: 'customsFormUrl', reason: 'invalid-prefix' }],
        });
        expect(outside.repository.updates).toEqual([]);
      });

      // A stale flight type: picked before the category changed, or stored
      // with old data. The direct write accepted it; the API refuses it, and
      // the wizard now flags it at the field.
      const refusedPairs = policy.aircraftCategories.flatMap(category => config.enabledFlightTypes
        .filter(type => getAirstatType(type, category) === undefined)
        .map(type => [category, type]));
      const refusedPair = refusedPairs[0];
      (refusedPair ? it : it.skip)('refuses a flight type that is not offered for the aircraft category', async () => {
        const [aircraftCategory, flightType] = refusedPair;
        const helicopterWithoutRunway = policy.noRunwayIfHelicopter && isHelicopter('HBABC', aircraftCategory);

        const result = await create('departure', departure({
          aircraftCategory, flightType, runway: helicopterWithoutRunway ? undefined : policy.runways[0],
        }));

        expect(result).toEqual({
          ok: false,
          code: 'invalid-argument',
          validationErrors: [{ field: 'flightType', reason: 'not-for-aircraft-category' }],
        });
      });

      it('refuses every write in a locked period, also for admins', async () => {
        const locked = { ok: false, code: 'failed-precondition', reason: 'movement-locked' };
        const actors = policy.personalAccess ? [['admin', ADMIN], ['pilot', PILOT]] : [['admin', ADMIN], ['shared login', SHARED_LOGIN]];
        for (const [name, actor] of actors) {
          const created = await create('departure', departure({ dateTime: BEFORE_LOCK }), { actor, settings: LOCKED_SETTINGS });
          const existing = stored('arrival', policy, {
            ...owner, ...wizardValues(), dateTime: BEFORE_LOCK, negativeTimestamp: -Date.parse(BEFORE_LOCK),
          });
          const { result: updated, repository } = await update('arrival', existing,
            arrival({ dateTime: BEFORE_LOCK, remarks: 'late' }), { actor, settings: LOCKED_SETTINGS });

          expect([name, created, updated]).toEqual([name, locked, locked]);
          expect(repository.updates).toEqual([]);
        }
      });
    });
  });
});
